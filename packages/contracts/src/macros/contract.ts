/**
 * The macro of contract blocks: `requires:`, `ensures:` and `assert:` in a
 * function, in a file that has `import "@typesugar/contracts/syntax"`.
 *
 * Generates runtime checks (strippable) and attempts compile-time proofs.
 *
 * @example
 * ```typescript
 * import "@typesugar/contracts/syntax";
 *
 * function withdraw(account: Account, amount: Positive): Balance {
 *   requires: {
 *     account.balance >= amount;
 *     !account.frozen;
 *   }
 *   ensures: (result) => {
 *     result === old(account.balance) - amount;
 *   }
 *   account.balance -= amount;
 *   return Balance.refine(account.balance);
 * }
 * ```
 *
 * The labels run it. The marker `@contract`, which once did, was removed (TS9232).
 */

import * as ts from "typescript";
import {
  defineAttributeMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
  reportRetiredForm,
  withJsDocTags,
  type AttributeTarget,
} from "@typesugar/core";
import { shouldEmitCheck, getContractConfig } from "../config.js";
import { parseContractBlocks, contractLabelKindIn } from "../parser/contract-block.js";
import { extractOldCaptures, generateOldCaptureStatements } from "./old.js";
import { BodyFacts, type BodyProof, type HeldCondition } from "../prover/body-facts.js";
import { countCallsOf } from "./call-check.js";
import { summaryTags } from "./summary-tags.js";
import { constantCondition } from "../prover/constant.js";
import { tryProve, type ProofResult } from "../prover/index.js";
import { assertBlocksIn, replaceAssertBlocks } from "./assert.js";
import { recordOutcome, STATICALLY_TRUE, type ConditionOutcome } from "./report.js";
import { denotesGlobal } from "../prover/predicate-scope.js";
import { isImmutablePrimitive, namesAssignedIn } from "../prover/stability.js";
import { checkConditionPurity, reportTo, resultSubject } from "../parser/purity.js";
import { checkRedeclaresNoParameter, checkUsesNothingOwn } from "../parser/own-declarations.js";
import type { ContractCondition } from "../parser/predicate.js";

export const contractAttribute = defineAttributeMacro({
  name: "contract",
  module: "@typesugar/contracts",
  description:
    "Enable requires:/ensures:/assert: contract blocks on a function. " +
    "Generates runtime checks (strippable) and attempts compile-time proofs.",
  validTargets: ["function", "method"] as AttributeTarget[],
  form: "retired",
  // Runs on a function or method that contains `requires:`/`ensures:`/`assert:`
  // labeled blocks. Only active when @typesugar/contracts is loaded (which is
  // what registers this macro). The labels in arrow functions, function expressions, constructors and accessors are reported
  // as errors by the transformer (they are not contract targets).
  triggerLabels: ["requires", "ensures", "assert"],
  syntaxModule: "@typesugar/contracts/syntax",

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    // The labels run this with a decorator of its own making.
    reportRetiredForm(ctx, decorator, {
      form: "`@contract`",
      instead: "delete it, the `requires:` and `ensures:` blocks are enough",
      help: 'The labels of the blocks need `import "@typesugar/contracts/syntax"` in the file.',
    });
    if (!ts.isFunctionDeclaration(target) && !ts.isMethodDeclaration(target)) {
      ctx.reportError(target, "@contract can only be applied to functions and methods");
      return target;
    }

    const fn = target;
    const config = getContractConfig();

    const report = reportTo(ctx);

    // Parse requires:/ensures: blocks from the function body
    const labelKind = contractLabelKindIn(ctx);
    const parsed = parseContractBlocks(fn.body, report, labelKind);
    const assertBlocks = assertBlocksIn(fn.body, labelKind, report);

    if (fn.asteriskToken && (parsed.requires.length > 0 || parsed.ensures.length > 0)) {
      // A generator's body cannot be wrapped (yield is not allowed in the
      // capturing arrow) and its "result" is an iterator, not a value; the
      // old expansion produced a SyntaxError (deep review 2026-10, #4).
      ctx.reportError(
        fn,
        "@contract does not support generator functions: requires:/ensures: blocks " +
          "in a generator are not checked. Move the checks into a non-generator wrapper."
      );
      return target;
    }

    const isAsync = (ts.getModifiers(fn) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
    const paramNames = new Set(
      fn.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : []))
    );

    // An impure condition can change what every later one is about, so with one
    // in the function nothing in it is proven (the error is reported anyway).
    const areAllPure = (conditions: readonly ContractCondition[], result?: string): boolean => {
      const subject = resultSubject(ctx.program, fn, result);
      return conditions
        .map((c) => checkConditionPurity(ctx.program, c.expression, report, "block", subject))
        .every(Boolean);
    };
    // The block form's implicit `result` must not hijack a parameter that is
    // itself called `result`: then `result` keeps meaning the parameter.
    const boundName = (e: (typeof parsed.ensures)[number]): string | undefined =>
      e.implicitResult && paramNames.has("result") ? undefined : e.resultParam;
    // Nor is anything when a condition uses what it doesn't have, which gets no check
    // either: the check would throw a ReferenceError at every call.
    let hasAllItUses = true;
    const checkable = (
      label: "requires" | "ensures",
      conditions: readonly ContractCondition[],
      result?: string
    ): ContractCondition[] =>
      conditions.filter((c) => {
        const isFine = checkUsesNothingOwn(ctx.program, label, c.expression, report, result);
        hasAllItUses &&= isFine;
        return isFine;
      });
    if (parsed.ensures.length > 0) checkRedeclaresNoParameter(ctx.program, fn, report);
    const requires = checkable("requires", parsed.requires);
    const ensures = parsed.ensures.map((e) => ({
      ...e,
      conditions: checkable("ensures", e.conditions, boundName(e)),
    }));
    const pure = [
      hasAllItUses,
      areAllPure(parsed.requires),
      ...parsed.ensures.map((e) => areAllPure(e.conditions, boundName(e))),
      ...[...assertBlocks.values()].map((conditions) => areAllPure(conditions)),
    ].every(Boolean);
    const prove = config.proveAtCompileTime && pure;

    const assertChecks = new Map<ts.LabeledStatement, ts.Statement[]>();
    const bodyFacts = prove
      ? BodyFacts.read(ctx, fn, {
          labelKind,
          assertion: (block, proveHere) => checkAssertBlock(block, proveHere),
          areEnsuresChecked: () => shouldEmitCheck("postcondition"),
        })
      : undefined;

    // --- Precondition checks (entry state: parameter facts are valid) ---
    const preChecks: ts.Statement[] = [];
    const preconditions: HeldCondition[] = [];
    for (const condition of requires) {
      const { check, held } = generateConditionCheck(ctx, condition, "precondition", fn, {
        prove,
        proveInBody: () => bodyFacts?.provePrecondition(condition.expression),
      });
      if (check) preChecks.push(check);
      if (held) preconditions.push(held);
    }
    if (config.proveAtCompileTime) countCallsOf(ctx, fn);

    // --- Assertions, and what is known at each point of the body ---
    const checkAssertBlock = (
      block: ts.LabeledStatement,
      proveHere?: (e: ts.Expression, held: readonly HeldCondition[]) => BodyProof | undefined
    ): HeldCondition[] => {
      const checks: ts.Statement[] = [];
      const holding: HeldCondition[] = [];
      for (const condition of assertBlocks.get(block) ?? []) {
        const { check, held } = generateConditionCheck(ctx, condition, "assertion", fn, {
          prove,
          proveInBody: proveHere && (() => proveHere(condition.expression, holding)),
        });
        if (check) checks.push(check);
        if (held) holding.push(held);
      }
      assertChecks.set(block, checks);
      return holding;
    };
    bodyFacts?.walk(preconditions);
    // Those the walk did not reach: no proving, a body it can't read, dead code.
    for (const block of assertBlocks.keys()) {
      if (!assertChecks.has(block)) checkAssertBlock(block);
    }

    // --- Postcondition checks ---
    // Parameter facts describe the ENTRY state. They are only usable at exit
    // for parameters that cannot have changed: never assigned in the body
    // and of an immutable primitive type (an array's `.length` can change),
    // and not shadowed by the result binding (deep review 2026-10, #34).
    const unstableParams = collectUnstableParams(ctx, fn);

    /** What became of each condition: for one that is stripped, its proof if it has one. */
    const outcomes = new Map<ts.Expression, ConditionOutcome>();
    const allOldCaptures: ts.Statement[] = [];
    const postBlocks: ts.Statement[] = [];
    const resultVar = ctx.generateUniqueName("result");

    for (const ensuresBlock of ensures) {
      const bindName = boundName(ensuresBlock);
      const exclude = new Set(unstableParams);
      if (bindName) exclude.add(bindName);

      const checks: ts.Statement[] = [];
      for (const condition of ensuresBlock.conditions) {
        const { rewritten, captures } = extractOldCaptures(ctx, condition.expression, bindName);
        const { check, outcome } = generateConditionCheck(
          ctx,
          { ...condition, expression: rewritten },
          "postcondition",
          fn,
          {
            prove,
            proveInBody: () => bodyFacts?.provePostcondition(condition, bindName),
            exclude,
            written: condition.expression,
          }
        );
        outcomes.set(condition.expression, outcome);
        if (check) {
          checks.push(check);
          allOldCaptures.push(...generateOldCaptureStatements(ctx, captures));
        }
      }
      if (checks.length === 0) continue;

      // Bind the result under the name the conditions use, in a block of its
      // own: `{ const result = __r; if (!(...)) throw ...; }`. Binding (rather
      // than renaming identifiers) keeps property names, shorthand properties
      // and shadowed bindings intact (deep review 2026-10, #25).
      const binding = bindName
        ? [
            ctx.factory.createVariableStatement(
              undefined,
              ctx.factory.createVariableDeclarationList(
                [ctx.factory.createVariableDeclaration(bindName, undefined, undefined, resultVar)],
                ts.NodeFlags.Const
              )
            ),
          ]
        : [];
      postBlocks.push(ctx.factory.createBlock([...binding, ...checks], true));
    }

    // --- Reconstruct function body ---
    const factory = ctx.factory;
    const body = replaceAssertBlocks(ctx, parsed.body, assertChecks);
    let newBodyStatements: ts.Statement[];

    if (postBlocks.length > 0) {
      // Run the body in an arrow IIFE (keeps `this`, `arguments`, `super`) to
      // capture the return value, then check the postconditions. For an
      // async function the IIFE is async and awaited, so postconditions see
      // the resolved value, not the Promise (deep review 2026-10, #4).
      const iife = factory.createCallExpression(
        factory.createParenthesizedExpression(
          factory.createArrowFunction(
            isAsync ? [factory.createModifier(ts.SyntaxKind.AsyncKeyword)] : undefined,
            undefined,
            [],
            // Carry the declared return type onto the IIFE so the captured
            // result keeps its precise type (a tuple is not widened).
            fn.type,
            factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
            factory.createBlock(body, true)
          )
        ),
        undefined,
        []
      );
      const wrappedBody = factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList(
          [
            factory.createVariableDeclaration(
              resultVar,
              undefined,
              undefined,
              isAsync ? factory.createAwaitExpression(iife) : iife
            ),
          ],
          ts.NodeFlags.Const
        )
      );

      newBodyStatements = [
        ...preChecks,
        ...allOldCaptures,
        wrappedBody,
        ...postBlocks,
        factory.createReturnStatement(resultVar),
      ];
    } else {
      newBodyStatements = [...preChecks, ...allOldCaptures, ...body];
    }

    const newBody = factory.createBlock(newBodyStatements, true);

    // Reconstruct the function without the @contract decorator
    // Use `target` for decorator access since it satisfies HasDecorators
    const decorators = ts.canHaveDecorators(target)
      ? (ts.getDecorators(target) ?? []).filter((d) => d !== decorator)
      : [];
    const modifiers = ts.canHaveModifiers(target) ? (ts.getModifiers(target) ?? []) : [];
    const allModifiers = [...decorators, ...modifiers];

    const newModifiers = allModifiers.length > 0 ? allModifiers : undefined;
    const updated = ts.isFunctionDeclaration(fn)
      ? factory.updateFunctionDeclaration(
          fn,
          newModifiers,
          fn.asteriskToken,
          fn.name,
          fn.typeParameters,
          fn.parameters,
          fn.type,
          newBody
        )
      : factory.updateMethodDeclaration(
          fn,
          newModifiers,
          fn.asteriskToken,
          fn.name,
          fn.questionToken,
          fn.typeParameters,
          fn.parameters,
          fn.type,
          newBody
        );
    // What a `.d.ts`, which has no body, tells callers in other packages.
    const tags = pure ? summaryTags(ctx, fn, outcomes) : [];
    return tags.length > 0 ? withJsDocTags(updated, target, tags) : updated;
  },
});

// ============================================================================
// Helpers
// ============================================================================

type CheckKind = "precondition" | "postcondition" | "assertion";

/** What each kind of check is called, and stripped with. */
const CHECKS = {
  precondition: {
    label: "requires",
    title: "Precondition",
    error: "PreconditionError",
    strippedWith: "precondition",
  },
  postcondition: {
    label: "ensures",
    title: "Postcondition",
    error: "PostconditionError",
    strippedWith: "postcondition",
  },
  assertion: {
    label: "assert",
    title: "Assertion",
    error: "AssertionError",
    strippedWith: "precondition",
  },
} as const;

/** A condition's check, and what is known once it has run. */
interface CheckedCondition {
  /** Undefined if the condition is proven with no guard, or stripped. */
  check?: ts.Statement;
  /** Undefined if it is stripped: nothing says that it holds. */
  held?: HeldCondition;
  /** `stripped` only when it isn't proven either. */
  outcome: ConditionOutcome;
}

/** Generate the runtime check for a contract condition, unless it needs none. */
function generateConditionCheck(
  ctx: MacroContext,
  condition: ContractCondition,
  kind: CheckKind,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration,
  opts: {
    prove: boolean;
    exclude?: ReadonlySet<string>;
    /** Try to prove it from what is known where it runs (`prover/body-facts.ts`). */
    proveInBody?: () => BodyProof | undefined;
    /** The condition as written, where `condition` holds a rewritten one. */
    written?: ts.Expression;
  }
): CheckedCondition {
  const { label, title, error, strippedWith } = CHECKS[kind];
  const written = opts.written ?? condition.expression;
  const record = (outcome: ConditionOutcome): void =>
    recordOutcome(ctx, label, fn, written, outcome);
  const isStripped = !shouldEmitCheck(strippedWith);
  if (isStripped) {
    record("stripped");
    // A published function says whether its `ensures` is proven, checked or not.
    if (kind !== "postcondition") return { outcome: "stripped" };
  }
  const proven = (proof: ProofResult): CheckedCondition => {
    if (isStripped) return { outcome: proof };
    record(proof);
    return { held: { condition: written, trusts: proof.trusts ?? [] }, outcome: proof };
  };
  /** `if (!(condition)) throw`, or `if (!guard && !(condition)) throw`. */
  const checkOf = (guard?: ts.Expression): ts.Statement => {
    const { factory } = ctx;
    const not = (e: ts.Expression): ts.Expression =>
      factory.createPrefixUnaryExpression(ts.SyntaxKind.ExclamationToken, e);
    const fails = not(factory.createParenthesizedExpression(condition.expression));
    const message = condition.message ?? `${title} failed: ${condition.sourceText}`;
    const errorClass = ctx.ensureImport(error, "@typesugar/contracts");
    return factory.createIfStatement(
      guard ? factory.createLogicalAnd(not(guard), fails) : fails,
      factory.createBlock([
        factory.createThrowStatement(
          factory.createNewExpression(errorClass, undefined, [factory.createStringLiteral(message)])
        ),
      ])
    );
  };

  // An `assert:` runs where it is written, so its names mean what they say.
  const constant = constantCondition(
    ctx,
    condition.expression,
    kind === "assertion" ? {} : { outside: fn, bound: opts.exclude }
  );
  // Try compile-time proof
  if (opts.prove) {
    const inBody = constant !== undefined ? undefined : opts.proveInBody?.();
    if (inBody && (isStripped || !inBody.guards?.length)) return proven(inBody);
    const guard = inBody?.guards && areFrozen(ctx, inBody.guards, written);
    // Either the check runs, or all that the proof took from a frozen type is
    // frozen: a later proof can rely on it as if the check were removed.
    if (inBody && guard) return { ...proven(inBody), check: checkOf(guard) };
    // The parameters' facts are text about their names, which a block of the
    // body can give to other variables: not for an `assert:`.
    // Nor for a check that is stripped: it would warn that the check stays.
    if (kind !== "assertion" && !isStripped) {
      const proof = tryProve(ctx, condition, fn, { exclude: opts.exclude });
      if (proof.proven) return proven(proof);
    }
  }

  // Try constant evaluation
  if (constant === true) return proven(STATICALLY_TRUE);
  if (isStripped) return { outcome: "stripped" };
  if (constant === false) {
    ctx.reportError(condition.expression, `${title} is statically false: ${condition.sourceText}`);
  }

  record("kept");
  return { check: checkOf(), held: { condition: written, trusts: [] }, outcome: "kept" };
}

/**
 * `Object.isFrozen(a) && Object.isFrozen(b)` for `parameters`, of the global
 * `Object` where `at` has another one in scope too. Undefined if a name there
 * means something else: the binding of `ensures: (a) => ...`, or a local.
 */
function areFrozen(
  { factory, typeChecker }: MacroContext,
  parameters: readonly ts.ParameterDeclaration[],
  at: ts.Node
): ts.Expression | undefined {
  const names = parameters.flatMap(({ name }) =>
    ts.isIdentifier(name) &&
    typeChecker.resolveName(name.text, at, ts.SymbolFlags.Value, false) ===
      typeChecker.getSymbolAtLocation(name)
      ? [name.text]
      : []
  );
  if (names.length < parameters.length) return undefined;
  const isGlobal = (name: string): boolean => denotesGlobal(typeChecker, name, at);
  const hasObject = isGlobal("Object");
  if (!hasObject && !isGlobal("globalThis")) return undefined;
  const object = (): ts.Expression =>
    hasObject
      ? factory.createIdentifier("Object")
      : factory.createPropertyAccessExpression(factory.createIdentifier("globalThis"), "Object");
  return names
    .map(
      (name): ts.Expression =>
        factory.createCallExpression(
          factory.createPropertyAccessExpression(object(), "isFrozen"),
          undefined,
          [factory.createIdentifier(name)]
        )
    )
    .reduce((left, right) => factory.createLogicalAnd(left, right));
}

/**
 * Parameters whose entry-state refinement facts may not hold at exit:
 * assigned anywhere in the body (including nested closures — conservative),
 * or not of an immutable primitive type.
 */
function collectUnstableParams(
  ctx: MacroContext,
  fn: ts.FunctionDeclaration | ts.MethodDeclaration
): Set<string> {
  const names = new Set<string>();
  const params = fn.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p] : []));
  for (const p of params) {
    const name = (p.name as ts.Identifier).text;
    if (isSyntheticNode(p)) {
      names.add(name);
      continue;
    }
    const type = ctx.typeChecker.getTypeAtLocation(p);
    if (!isImmutablePrimitive(type)) names.add(name);
  }

  const assigned = namesAssignedIn(fn.body ? [fn.body] : []);
  for (const p of params) {
    const name = (p.name as ts.Identifier).text;
    if (!assigned || assigned.has(name)) names.add(name);
  }
  return names;
}

globalRegistry.register(contractAttribute);
