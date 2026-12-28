/**
 * @decidable — Decidability Annotation Attribute Macro
 *
 * Annotates a refined type alias with its decidability level, enabling the
 * prover to emit warnings when a compile-time predicate falls back to runtime
 * checking.
 *
 * The prover reads the tag from the type alias's declaration, per program
 * (`prover/refinement-index.ts`). This macro validates its arguments.
 *
 * Inspired by Coq's termination and decidability requirements.
 *
 * @example
 * ```typescript
 * // Annotate a custom refinement type
 * /** @decidable("compile-time", "constant") *\/
 * type PositiveEven = Refined<number, "PositiveEven">;
 *
 * // The prover now knows:
 * // - PositiveEven should be provable at compile-time
 * // - Prefer constant evaluation strategy
 * // - Warn if falling back to runtime
 *
 * // Mark as runtime-only (no warnings on fallback)
 * /** @decidable("runtime", "algebra") *\/
 * type DynamicCheck = Refined<string, "DynamicCheck">;
 * ```
 */

import * as ts from "typescript";
import {
  defineAttributeMacro,
  globalRegistry,
  isJSDocTagDecorator,
  MacroContext,
} from "@typesugar/core";
import type { Decidability, ProofStrategy } from "../prover/type-facts.js";

/**
 * Valid decidability levels.
 */
const VALID_DECIDABILITY: readonly Decidability[] = [
  "compile-time",
  "decidable",
  "runtime",
  "undecidable",
];

/**
 * Valid proof strategies.
 */
const VALID_STRATEGIES: readonly ProofStrategy[] = ["constant", "type", "algebra", "linear"];

export const decidableAttribute = defineAttributeMacro({
  name: "decidable",
  module: "@typesugar/contracts",
  mustExpand: true,
  description:
    "Annotates a refinement type with its decidability level and preferred proof strategy.",
  validTargets: ["type"],
  form: "tag",
  takesTagArguments: true,

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    // `@decidable compile-time constant`: the prover reads and checks the words.
    if (isJSDocTagDecorator(decorator) && args.length === 0) return target;

    if (!ts.isTypeAliasDeclaration(target)) {
      ctx.reportError(decorator, "@decidable applies to a refined type alias");
      return target;
    }
    const problem = problemIn(args);
    if (problem) ctx.reportError(decorator, problem);
    return ctx.factory.updateTypeAliasDeclaration(
      target,
      target.modifiers?.filter((m) => m !== decorator),
      target.name,
      target.typeParameters,
      target.type
    );
  },
});

// ============================================================================
// Helpers
// ============================================================================

/** What is wrong with the arguments of `@decidable(decidability, strategy?)`. */
function problemIn(args: readonly ts.Expression[]): string | undefined {
  const [decidability, strategy] = args;
  if (args.length < 1 || args.length > 2) {
    return '@decidable expects 1-2 arguments: @decidable("compile-time" | "decidable" | "runtime" | "undecidable", strategy?)';
  }
  if (!ts.isStringLiteral(decidability))
    return "@decidable first argument must be a string literal";
  if (!(VALID_DECIDABILITY as readonly string[]).includes(decidability.text)) {
    return `@decidable: invalid decidability "${decidability.text}". Must be one of: ${VALID_DECIDABILITY.join(", ")}`;
  }
  if (!strategy) return undefined;
  if (!ts.isStringLiteral(strategy)) return "@decidable second argument must be a string literal";
  if (!(VALID_STRATEGIES as readonly string[]).includes(strategy.text)) {
    return `@decidable: invalid strategy "${strategy.text}". Must be one of: ${VALID_STRATEGIES.join(", ")}`;
  }
  return undefined;
}

// Register the macro
globalRegistry.register(decidableAttribute);
