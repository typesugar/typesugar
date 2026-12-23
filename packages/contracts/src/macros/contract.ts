/**
 * @contract — Attribute Macro for Function Contracts
 *
 * Activates `requires:` and `ensures:` labeled block parsing inside
 * the decorated function. Generates runtime checks (strippable) and
 * attempts compile-time proofs.
 *
 * @example
 * ```typescript
 * @contract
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
 */

import * as ts from "typescript";
import {
  defineAttributeMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
  type AttributeTarget,
} from "@typesugar/core";
import { shouldEmitCheck, getContractConfig } from "../config.js";
import { parseContractBlocks, contractLabelKindIn, bodyLabels } from "../parser/contract-block.js";
import { extractOldCaptures, generateOldCaptureStatements } from "./old.js";
import { constantCondition } from "../prover/constant.js";
import { tryProve } from "../prover/index.js";
import { recordOutcome, STATICALLY_TRUE, type ConditionOutcome } from "./report.js";
import { isImmutablePrimitive, namesAssignedIn } from "../prover/stability.js";
import { checkConditionPurity, reportTo, resultSubject } from "../parser/purity.js";
import type { ContractCondition } from "../parser/predicate.js";

export const contractAttribute = defineAttributeMacro({
  name: "contract",
  description:
    "Enable requires:/ensures: contract blocks on a function. " +
    "Generates runtime checks (strippable) and attempts compile-time proofs.",
  validTargets: ["function", "method"] as AttributeTarget[],
  // Functions/methods containing `requires:`/`ensures:` labeled blocks are
  // treated as if decorated with @contract, so the documented block form works
  // without an explicit decorator. Only active when @typesugar/contracts is
  // loaded (which is what registers this macro). The labels in arrow
  // functions, function expressions, constructors and accessors are reported
  // as errors by the transformer (they are not contract targets).
  triggerLabels: ["requires", "ensures"],
  syntaxModule: "@typesugar/contracts/syntax",

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (!ts.isFunctionDeclaration(target) && !ts.isMethodDeclaration(target)) {
      ctx.reportError(target, "@contract can only be applied to functions and methods");
      return target;
    }

    const fn = target;
    const config = getContractConfig();

    const report = reportTo(ctx);

    // Parse requires:/ensures: blocks from the function body
    const parsed = parseContractBlocks(
      fn.body,
      report,
      contractLabelKindIn(ctx, ["requires", "ensures", ...bodyLabels(fn.body)])
    );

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
        .map((c) => checkConditionPurity(ctx.program, c.expression, report, subject))
        .every(Boolean);
    };
    // The block form's implicit `result` must not hijack a parameter that is
    // itself called `result`: then `result` keeps meaning the parameter.
    const boundName = (e: (typeof parsed.ensures)[number]): string | undefined =>
      e.implicitResult && paramNames.has("result") ? undefined : e.resultParam;
    const pure = [
      areAllPure(parsed.requires),
      ...parsed.ensures.map((e) => areAllPure(e.conditions, boundName(e))),
    ].every(Boolean);
    const prove = config.proveAtCompileTime && pure;

    // --- Precondition checks (entry state: parameter facts are valid) ---
    const preChecks: ts.Statement[] = [];
    for (const condition of parsed.requires) {
      const check = generateConditionCheck(ctx, condition, "precondition", fn, {
        prove,
      });
      if (check) preChecks.push(check);
    }

    // --- Postcondition checks ---
    // Parameter facts describe the ENTRY state. They are only usable at exit
    // for parameters that cannot have changed: never assigned in the body
    // and of an immutable primitive type (an array's `.length` can change),
    // and not shadowed by the result binding (deep review 2026-10, #34).
    const unstableParams = collectUnstableParams(ctx, fn);

    const allOldCaptures: ts.Statement[] = [];
    const postBlocks: ts.Statement[] = [];
    const resultVar = ctx.generateUniqueName("result");

    for (const ensuresBlock of parsed.ensures) {
      const bindName = boundName(ensuresBlock);
      const exclude = new Set(unstableParams);
      if (bindName) exclude.add(bindName);

      const checks: ts.Statement[] = [];
      for (const condition of ensuresBlock.conditions) {
        const { rewritten, captures } = extractOldCaptures(ctx, condition.expression, bindName);
        const check = generateConditionCheck(
          ctx,
          { ...condition, expression: rewritten },
          "postcondition",
          fn,
          { prove, exclude, written: condition.expression }
        );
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
            factory.createBlock(parsed.body, true)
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
      newBodyStatements = [...preChecks, ...allOldCaptures, ...parsed.body];
    }

    const newBody = factory.createBlock(newBodyStatements, true);

    // Reconstruct the function without the @contract decorator
    // Use `target` for decorator access since it satisfies HasDecorators
    const decorators = ts.canHaveDecorators(target)
      ? (ts.getDecorators(target) ?? []).filter((d) => d !== _decorator)
      : [];
    const modifiers = ts.canHaveModifiers(target) ? (ts.getModifiers(target) ?? []) : [];
    const allModifiers = [...decorators, ...modifiers];

    if (ts.isFunctionDeclaration(fn)) {
      return factory.updateFunctionDeclaration(
        fn,
        allModifiers.length > 0 ? allModifiers : undefined,
        fn.asteriskToken,
        fn.name,
        fn.typeParameters,
        fn.parameters,
        fn.type,
        newBody
      );
    }

    return factory.updateMethodDeclaration(
      fn,
      allModifiers.length > 0 ? allModifiers : undefined,
      fn.asteriskToken,
      fn.name,
      fn.questionToken,
      fn.typeParameters,
      fn.parameters,
      fn.type,
      newBody
    );
  },
});

// ============================================================================
// Helpers
// ============================================================================

/**
 * Generate a runtime check statement for a contract condition.
 * Returns undefined if the condition is proven or stripping is enabled.
 */
function generateConditionCheck(
  ctx: MacroContext,
  condition: ContractCondition,
  type: "precondition" | "postcondition",
  fn: ts.FunctionDeclaration | ts.MethodDeclaration,
  opts: {
    prove: boolean;
    exclude?: ReadonlySet<string>;
    /** The condition as written, where `condition` holds a rewritten one. */
    written?: ts.Expression;
  }
): ts.Statement | undefined {
  const record = (outcome: ConditionOutcome): void =>
    recordOutcome(
      ctx,
      type === "precondition" ? "requires" : "ensures",
      fn,
      opts.written ?? condition.expression,
      outcome
    );
  if (!shouldEmitCheck(type)) {
    record("stripped");
    return undefined;
  }

  // Try compile-time proof
  if (opts.prove) {
    const proof = tryProve(ctx, condition, fn, { exclude: opts.exclude });
    if (proof.proven) {
      record(proof);
      return undefined;
    }
  }

  // Try constant evaluation
  const constant = constantCondition(ctx, condition.expression, fn, opts.exclude);
  if (constant === true) {
    record(STATICALLY_TRUE);
    return undefined;
  }
  if (constant === false) {
    ctx.reportError(
      condition.expression,
      `${type === "precondition" ? "Precondition" : "Postcondition"} is statically false: ${condition.sourceText}`
    );
  }

  record("kept");
  const label = type === "precondition" ? "Precondition" : "Postcondition";
  const message = condition.message ?? `${label} failed: ${condition.sourceText}`;
  const errorClass = ctx.ensureImport(
    type === "precondition" ? "PreconditionError" : "PostconditionError",
    "@typesugar/contracts"
  );

  // Generate: if (!(condition)) throw new PreconditionError(message);
  const factory = ctx.factory;
  return factory.createIfStatement(
    factory.createPrefixUnaryExpression(
      ts.SyntaxKind.ExclamationToken,
      factory.createParenthesizedExpression(condition.expression)
    ),
    factory.createBlock([
      factory.createThrowStatement(
        factory.createNewExpression(errorClass, undefined, [factory.createStringLiteral(message)])
      ),
    ])
  );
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
