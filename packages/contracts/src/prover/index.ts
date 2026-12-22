/**
 * Proof Engine
 *
 * Attempts to prove contract conditions at compile time, eliminating
 * the need for runtime checks. Runs proof layers in order:
 *
 * 1. **Constant evaluation** — `ctx.evaluate()` and `comptime()` results
 * 2. **Type-based deduction** — Refined type facts (e.g., Positive implies > 0)
 * 3. **Algebraic rules** — Pattern matching (transitivity, arithmetic identities)
 * 4. **Linear arithmetic** — Fourier-Motzkin variable elimination
 *
 * If any layer proves the condition, no runtime check is emitted.
 * If all layers fail, a runtime check is generated.
 *
 * ## Integration with comptime()
 *
 * The `comptime()` macro from `@typesugar/macros` (or the umbrella `typesugar` package) evaluates expressions at build
 * time. Values produced by `comptime()` are treated as constants by the prover:
 *
 * ```typescript
 * const MAX = comptime(() => 1024 * 16);  // Becomes: 16384
 * requires(size <= MAX);  // Prover knows MAX = 16384
 * ```
 *
 * This enables complex compile-time computations (loops, recursion, array
 * methods) while still benefiting from proof elimination.
 *
 * ## Proof Certificates (Coq-inspired)
 *
 * The prover can return structured proof certificates that explain
 * how a proof was achieved or why it failed. Use `tryProveWithCertificate`
 * for detailed proof traces.
 */

import * as ts from "typescript";
import { isSyntheticNode, type MacroContext, type TrustedFact } from "@typesugar/core";
import type { ContractCondition } from "../parser/predicate.js";
import type { TypeFact } from "./type-facts.js";
import {
  extractTypeFacts,
  extractParameterRefinements,
  type ExtractTypeFactsOptions,
  type ParameterRefinement,
} from "./extract.js";
import { resolveRefinementNamed } from "./refinement-index.js";
import { parsePredicate, conjuncts, exprKey } from "./expr.js";
import { tryAlgebraicProof } from "./algebra.js";
import { tryLinearArithmetic, tryDirectFactMatch } from "./linear.js";
import { getContractConfig, decidabilityWarningFor } from "../config.js";
import {
  type ProofCertificate,
  type ProofStep,
  type ProofMethod,
  createCertificate,
  succeedCertificate,
  failCertificate,
  addStep,
  createStep,
  formatCertificate,
  certificateToResult,
} from "./certificate.js";

// ============================================================================
// Types
// ============================================================================

/**
 * Result of a proof attempt.
 */
export interface ProofResult {
  /** Whether the condition was proven */
  proven: boolean;
  /** Which method succeeded */
  method?: ProofMethod;
  /** Human-readable explanation */
  reason?: string;
  /**
   * What the proof relies on: the facts it needs, and the custom rule or
   * plugin that made it. Set for conditions proven in a program, where the
   * check is removed.
   */
  trusts?: readonly TrustedFact[];
}

/**
 * Plugin interface for external provers.
 * Plugins are registered via registerProverPlugin() in config.ts.
 */
export interface ProverPlugin {
  /** Plugin name (for diagnostics) */
  name: string;
  /**
   * Attempt to prove a goal given known facts.
   * Return proven: true if the goal is provably true.
   * Can return a Promise for async provers.
   */
  prove(goal: string, facts: TypeFact[], timeout?: number): ProofResult | Promise<ProofResult>;
}

// Re-export for convenience
export type { TypeFact } from "./type-facts.js";

// ============================================================================
// Main Entry Point
// ============================================================================

/**
 * Runtime-only tryProve — proves a goal string against known facts.
 *
 * This simplified version works without MacroContext, making it usable
 * in runtime scenarios (testing, showcase examples, etc.).
 *
 * Runs proof layers:
 * 1. Constant evaluation (literal "true"/"false")
 * 2. Type-based deduction (fact matching)
 * 3. Algebraic rules (registered patterns)
 * 4. Linear arithmetic (Fourier-Motzkin)
 *
 * @example
 * ```typescript
 * const facts = [{ variable: "x", predicate: "x > 0" }];
 * const result = tryProve("x > 0", facts);
 * assert(result.proven === true);
 * ```
 */
export function tryProve(goal: string, facts: TypeFact[]): ProofResult;

/**
 * Try to prove a contract condition at compile time (synchronous).
 *
 * Runs through proof layers in order, returning as soon as one succeeds.
 * For async plugins, only uses results if they resolve synchronously.
 *
 * When a proof fails for a predicate that was expected to be compile-time
 * decidable, emits a warning based on the decidability configuration.
 */
export function tryProve(
  ctx: MacroContext,
  condition: ContractCondition,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration,
  options?: ExtractTypeFactsOptions
): ProofResult;

export function tryProve(
  ctxOrGoal: MacroContext | string,
  conditionOrFacts: ContractCondition | TypeFact[],
  fn?: ts.FunctionDeclaration | ts.MethodDeclaration,
  options?: ExtractTypeFactsOptions
): ProofResult {
  // Runtime overload: tryProve(goal: string, facts: TypeFact[])
  if (typeof ctxOrGoal === "string") {
    const goal = ctxOrGoal;
    const facts = conditionOrFacts as TypeFact[];
    return tryProveRuntime(goal, facts);
  }

  // Compile-time overload: tryProve(ctx, condition, fn)
  const ctx = ctxOrGoal;
  const condition = conditionOrFacts as ContractCondition;
  return tryProveCompileTime(ctx, condition, fn!, options);
}

/**
 * Runtime-only proof attempt — no MacroContext required.
 */
function tryProveRuntime(goal: string, facts: TypeFact[]): ProofResult {
  // Layer 1: Constant evaluation (simple cases)
  const trimmed = goal.trim(); // `TRUE` is an identifier, not `true`
  if (trimmed === "true") {
    return { proven: true, method: "constant", reason: "statically true" };
  }
  if (trimmed === "false") {
    return { proven: false, reason: "statically false" };
  }

  // Layers 2-4
  const proof = proveFromFacts(goal, facts);
  if (proof.proven) return proof;

  // Layer 5: Prover plugins (sync only)
  const config = getContractConfig();
  for (const plugin of config.proverPlugins) {
    const pluginResult = plugin.prove(goal, facts);
    if (pluginResult && !(pluginResult instanceof Promise)) {
      if (pluginResult.proven) {
        return {
          proven: true,
          method: "plugin",
          reason: `${plugin.name}: ${pluginResult.reason ?? "proven"}`,
        };
      }
    }
  }

  return { proven: false };
}

/**
 * Compile-time proof attempt — requires MacroContext.
 */
function tryProveCompileTime(
  ctx: MacroContext,
  condition: ContractCondition,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration,
  options?: ExtractTypeFactsOptions
): ProofResult {
  const config = getContractConfig();

  // Layer 1: Constant evaluation
  if (ctx.isComptime(condition.expression)) {
    const result = ctx.evaluate(condition.expression);
    if (result.kind === "boolean" && result.value === true) {
      return { proven: true, method: "constant", reason: "statically true", trusts: [] };
    }
  }

  // Layers 2-4: type deduction, algebraic rules, linear arithmetic
  const parameters = extractParameterRefinements(ctx, fn, options);
  const facts = parameters.flatMap((p) => p.facts);
  if (facts.length > 0) {
    const proof = proveWithTrust(condition.normalized, facts);
    if (proof.proven) return proof;
  }

  // Layer 5: Prover plugins (sync only)
  for (const plugin of config.proverPlugins) {
    const pluginResult = plugin.prove(condition.normalized, facts);
    // Handle sync results only
    if (pluginResult && !(pluginResult instanceof Promise)) {
      if (pluginResult.proven) {
        return {
          proven: true,
          method: "plugin",
          reason: `${plugin.name}: ${pluginResult.reason ?? "proven"}`,
          // It doesn't say which facts it used, so all of them.
          trusts: [{ source: `plugin:${plugin.name}` }, ...facts.flatMap(trustOf)],
        };
      }
    }
  }

  // Proof failed — emit decidability warning if configured
  emitFallbackWarning(ctx, condition, parameters);

  return { proven: false };
}

/**
 * Warn when a refined type's claim fell back to a runtime check.
 *
 * What the warning means: a parameter's declared refined type says
 * `@decidable compile-time`, the failed condition is one of the facts that
 * type states (one of its predicate's top-level conjuncts, or a fact it gains
 * through `@widens`), and the prover still could not discharge it, so the
 * type's claim did not hold up. In practice that is a predicate outside what
 * the prover reads (an arrow function, a regular expression). A condition
 * that is merely stronger than the type (`x > 10` on a `Positive`) is an
 * ordinary runtime check and does not warn, nor does a type that is
 * `decidable`, `runtime` or `undecidable`, or says nothing.
 *
 * At most once per parameter for the condition, attributed to the
 * parameter's own declared type (never once per widened type), and reported
 * through the macro context, so it is a real diagnostic: `warnOnFallback:
 * "error"` reports an error, `"warn"` a warning, `"info"`/`"off"` nothing.
 * `ignoreBrands` entries are refined type names resolved at the parameter
 * (through its file's imports) and compared by declaration.
 */
function emitFallbackWarning(
  ctx: MacroContext,
  condition: ContractCondition,
  parameters: readonly ParameterRefinement[]
): void {
  const goal = parsePredicate(condition.normalized.trim());
  const goalKey = goal ? exprKey(goal) : undefined;
  const config = getContractConfig();
  for (const p of parameters) {
    const declared = p.use.refinement;
    if (declared.decidability !== "compile-time") continue;
    if (!statesCondition(p.facts, condition.normalized, goalKey)) continue;
    if (
      config.decidabilityWarnings.ignoreBrands.some(
        (name) => resolveRefinementNamed(ctx.program, name, p.parameter) === declared.declaration
      )
    ) {
      continue;
    }
    const warning = decidabilityWarningFor({
      brand: declared.name,
      expectedStrategy: "compile-time",
      actualStrategy: "runtime",
      reason: `Could not prove at compile time: ${condition.normalized}`,
    });
    if (!warning || (warning.level !== "error" && warning.level !== "warn")) continue;
    const message =
      `Refined type ${declared.name} (parameter '${p.name}') is @decidable compile-time, ` +
      `but the prover could not prove ${condition.normalized}, which the type states; ` +
      `a runtime check was emitted`;
    const at = isSyntheticNode(condition.expression) ? p.parameter : condition.expression;
    if (warning.level === "error") ctx.reportError(at, message);
    else ctx.reportWarning(at, message);
  }
}

/**
 * Is the condition one of the facts (a fact's top-level conjunct, or a whole
 * fact), compared structurally where the prover can parse both and as
 * printed text where it cannot?
 */
function statesCondition(
  facts: readonly TypeFact[],
  normalized: string,
  goalKey: string | undefined
): boolean {
  return facts.some((fact) => {
    const parsed = parsePredicate(fact.predicate.trim());
    if (!parsed || goalKey === undefined) return fact.predicate.trim() === normalized.trim();
    return exprKey(parsed) === goalKey || conjuncts(parsed).some((c) => exprKey(c) === goalKey);
  });
}

/**
 * Try to prove a contract condition at compile time (async).
 *
 * Like tryProve, but properly awaits async plugins.
 * Use this when you can afford async operations.
 */
export async function tryProveAsync(
  ctx: MacroContext,
  condition: ContractCondition,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration
): Promise<ProofResult> {
  // Layer 1: Constant evaluation
  if (ctx.isComptime(condition.expression)) {
    const result = ctx.evaluate(condition.expression);
    if (result.kind === "boolean" && result.value === true) {
      return { proven: true, method: "constant", reason: "statically true", trusts: [] };
    }
  }

  // Layers 2-4: type deduction, algebraic rules, linear arithmetic
  const facts = extractTypeFacts(ctx, fn);
  if (facts.length > 0) {
    const proof = proveWithTrust(condition.normalized, facts);
    if (proof.proven) return proof;
  }

  // Layer 5: Prover plugins (async supported)
  const config = getContractConfig();
  for (const plugin of config.proverPlugins) {
    try {
      const pluginResult = await plugin.prove(condition.normalized, facts);
      if (pluginResult.proven) {
        return {
          proven: true,
          method: "plugin",
          reason: `${plugin.name}: ${pluginResult.reason ?? "proven"}`,
          trusts: [{ source: `plugin:${plugin.name}` }, ...facts.flatMap(trustOf)],
        };
      }
    } catch {
      // Plugin error, continue to next
    }
  }

  return { proven: false };
}

/**
 * Try to prove a goal string directly with plugins (for testing).
 * Skips the TypeScript AST layer and directly runs plugins.
 */
export async function proveGoalWithPlugins(goal: string, facts: TypeFact[]): Promise<ProofResult> {
  // First try algebraic rules
  const algebraProof = tryAlgebraicProof(goal, facts);
  if (algebraProof.proven) return algebraProof;

  // Then try linear arithmetic
  const linearProof = tryLinearArithmetic(goal, facts);
  if (linearProof.proven) return linearProof;

  // Then try plugins
  const config = getContractConfig();
  for (const plugin of config.proverPlugins) {
    try {
      const pluginResult = await plugin.prove(goal, facts);
      if (pluginResult.proven) {
        return {
          proven: true,
          method: "plugin",
          reason: `${plugin.name}: ${pluginResult.reason ?? "proven"}`,
        };
      }
    } catch {
      // Plugin error, continue to next
    }
  }

  return { proven: false };
}

// ============================================================================
// Proving from facts, and what that relies on
// ============================================================================

/** The layers that need only the facts: type deduction, algebraic rules, linear arithmetic. */
function proveFromFacts(
  goal: string,
  facts: TypeFact[]
): ProofResult & { step?: ProofStep; customRule?: string } {
  const typeProof = tryTypeDeduction(goal, facts);
  if (typeProof.proven) return typeProof;
  const algebraProof = tryAlgebraicProof(goal, facts);
  if (algebraProof.proven) return algebraProof;
  return tryLinearArithmetic(goal, facts);
}

/**
 * {@link proveFromFacts}, with what the proof relies on.
 *
 * The facts are cut down to a set that still proves the goal and from which
 * none can be left out, so the answer names what the removed check depends on
 * and nothing else. (A layer's own `usedFacts` can include every fact it
 * looked at.) The proof returned is the one from that set.
 *
 * Only the layers that need nothing but the facts: `body-facts.ts` calls this
 * for a point inside a function, where prover plugins are not asked.
 */
export function proveWithTrust(goal: string, facts: TypeFact[]): ProofResult {
  let proof = proveFromFacts(goal, facts);
  if (!proof.proven) return proof;
  let needed = facts;
  for (const fact of facts) {
    const rest = needed.filter((f) => f !== fact);
    const without = proveFromFacts(goal, rest);
    if (without.proven) [needed, proof] = [rest, without];
  }
  return {
    ...proof,
    trusts: [
      ...(proof.customRule === undefined ? [] : [{ source: `custom-rule:${proof.customRule}` }]),
      ...needed.flatMap(trustOf),
    ],
  };
}

/** What believing `fact` relies on. */
export function trustOf(fact: TypeFact): readonly TrustedFact[] {
  return (
    fact.trusts ?? [
      {
        source: fact.source ?? "given",
        variable: fact.variable,
        type: fact.refinement,
        predicate: fact.predicate,
      },
    ]
  );
}

// ============================================================================
// Type Deduction
// ============================================================================

/**
 * Extended type deduction result with proof step.
 */
interface TypeDeductionResult extends ProofResult {
  step?: ProofStep;
}

/**
 * Try to prove a goal directly from type facts.
 * This handles the simple case where the contract condition
 * exactly matches a known type fact.
 */
function tryTypeDeduction(goal: string, facts: TypeFact[]): TypeDeductionResult {
  // Structural (parsed) match of every top-level goal conjunct against the
  // top-level conjuncts of the facts — never `predicate.split("&&")`, which
  // treated `a || b && c` as having a conjunct `c`.
  const direct = tryDirectFactMatch(goal, facts);
  if (!direct.proven) return { proven: false };
  const used = direct.step?.usedFacts ?? [];
  const desc = used.map((f) => `${f.variable}: ${f.predicate}`).join(", ");
  return {
    proven: true,
    method: "type",
    reason: `Refined type facts guarantee ${goal.trim()} (${desc})`,
    step: createStep(
      used.length === 1 && used[0].predicate.trim() === goal.trim()
        ? "type_fact"
        : "type_fact_conjunction",
      `Goal follows directly from refined type facts`,
      `Refined type facts guarantee ${goal.trim()} (${desc})`,
      used
    ),
  };
}

// ============================================================================
// Certificate-Based Proving
// ============================================================================

/**
 * Try to prove a condition and return a detailed proof certificate.
 *
 * Unlike tryProve which returns just success/failure, this returns
 * a full proof trace with all steps and assumptions.
 */
export function tryProveWithCertificate(
  ctx: MacroContext,
  condition: ContractCondition,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration
): ProofCertificate {
  const startTime = performance.now();
  const facts = extractTypeFacts(ctx, fn);
  let cert = createCertificate(condition.normalized, facts);

  // Layer 1: Constant evaluation
  if (ctx.isComptime(condition.expression)) {
    const result = ctx.evaluate(condition.expression);
    if (result.kind === "boolean" && result.value === true) {
      cert = succeedCertificate(
        cert,
        "constant",
        createStep(
          "constant_eval",
          "Evaluated at compile time",
          "Expression statically evaluates to true"
        )
      );
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 2: Type-based deduction
  if (facts.length > 0) {
    const typeProof = tryTypeDeduction(condition.normalized, facts);
    if (typeProof.proven && typeProof.step) {
      cert = succeedCertificate(cert, "type", typeProof.step);
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 3: Algebraic rules
  if (facts.length > 0) {
    const algebraProof = tryAlgebraicProof(condition.normalized, facts);
    if (algebraProof.proven && algebraProof.step) {
      cert = succeedCertificate(cert, "algebra", algebraProof.step);
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 4: Linear arithmetic (Fourier-Motzkin)
  if (facts.length > 0) {
    const linearProof = tryLinearArithmetic(condition.normalized, facts);
    if (linearProof.proven && linearProof.step) {
      cert = succeedCertificate(cert, "linear", linearProof.step);
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 5: Prover plugins
  const config = getContractConfig();
  for (const plugin of config.proverPlugins) {
    const pluginResult = plugin.prove(condition.normalized, facts);
    if (pluginResult && !(pluginResult instanceof Promise)) {
      if (pluginResult.proven) {
        cert = succeedCertificate(
          cert,
          "plugin",
          createStep(
            plugin.name,
            `Proven by ${plugin.name}`,
            pluginResult.reason ?? "Proven by external prover"
          )
        );
        cert.timeMs = performance.now() - startTime;
        return cert;
      }
    }
  }

  // All layers failed
  cert = failCertificate(cert, "No proof method succeeded");
  cert.timeMs = performance.now() - startTime;
  return cert;
}

/**
 * Try to prove a condition asynchronously and return a detailed proof certificate.
 */
export async function tryProveWithCertificateAsync(
  ctx: MacroContext,
  condition: ContractCondition,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration
): Promise<ProofCertificate> {
  const startTime = performance.now();
  const facts = extractTypeFacts(ctx, fn);
  let cert = createCertificate(condition.normalized, facts);

  // Layer 1: Constant evaluation
  if (ctx.isComptime(condition.expression)) {
    const result = ctx.evaluate(condition.expression);
    if (result.kind === "boolean" && result.value === true) {
      cert = succeedCertificate(
        cert,
        "constant",
        createStep(
          "constant_eval",
          "Evaluated at compile time",
          "Expression statically evaluates to true"
        )
      );
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 2: Type-based deduction
  if (facts.length > 0) {
    const typeProof = tryTypeDeduction(condition.normalized, facts);
    if (typeProof.proven && typeProof.step) {
      cert = succeedCertificate(cert, "type", typeProof.step);
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 3: Algebraic rules
  if (facts.length > 0) {
    const algebraProof = tryAlgebraicProof(condition.normalized, facts);
    if (algebraProof.proven && algebraProof.step) {
      cert = succeedCertificate(cert, "algebra", algebraProof.step);
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 4: Linear arithmetic (Fourier-Motzkin)
  if (facts.length > 0) {
    const linearProof = tryLinearArithmetic(condition.normalized, facts);
    if (linearProof.proven && linearProof.step) {
      cert = succeedCertificate(cert, "linear", linearProof.step);
      cert.timeMs = performance.now() - startTime;
      return cert;
    }
  }

  // Layer 5: Prover plugins (async)
  const config = getContractConfig();
  for (const plugin of config.proverPlugins) {
    try {
      const pluginResult = await plugin.prove(condition.normalized, facts);
      if (pluginResult.proven) {
        cert = succeedCertificate(
          cert,
          "plugin",
          createStep(
            plugin.name,
            `Proven by ${plugin.name}`,
            pluginResult.reason ?? "Proven by external prover"
          )
        );
        cert.timeMs = performance.now() - startTime;
        return cert;
      }
    } catch {
      // Plugin error, continue to next
    }
  }

  // All layers failed
  cert = failCertificate(cert, "No proof method succeeded");
  cert.timeMs = performance.now() - startTime;
  return cert;
}

// Re-export certificate types and utilities
export {
  type ProofCertificate,
  type ProofStep,
  type ProofMethod,
  createCertificate,
  succeedCertificate,
  failCertificate,
  addStep,
  createStep,
  formatCertificate,
  certificateToResult,
} from "./certificate.js";
