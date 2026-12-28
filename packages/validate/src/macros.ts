/**
 * @typesugar/validate — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime stubs + helpers live in the package's `.` entry. See PEP-050.
 *
 * Provides the expression macros: is<T>(), assert<T>() (and its alias
 * assertType<T>()), validate<T>(). Each has two forms (typia's shape):
 * `is<T>()` returns a reusable function, `is<T>(value)` checks `value` now.
 *
 * Every macro declares `module: "@typesugar/validate"`, so its registry
 * identity is (`@typesugar/validate`, name) and it coexists with other
 * packages' same-named macros — @typesugar/testing's `assert(cond)` in
 * particular (PEP-060 item 8). The user's import picks which one expands.
 *
 * The checks are made by `createTypeTests` of `@typesugar/macros`. A type that has no exact check
 * (a type parameter, a unique symbol, a conditional type, ...) is a compile-time ERROR, and the
 * generated check for it is `false` (fail closed) — never a silently-always-true check.
 */

import * as ts from "typescript";
import {
  checkAsWritten,
  defineExpressionMacro,
  globalRegistry,
  type MacroContext,
} from "@typesugar/core";
import { createTypeTests, typeTestErrors, type TypeTests } from "@typesugar/macros";

// ============================================================================
// Macro plumbing
// ============================================================================

/** The checks for `type`, the type argument of `callExpr`. */
function testsFor(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  macroName: string,
  type: ts.Type
): TypeTests {
  return createTypeTests(ctx, type, {
    at: callExpr,
    refuse: (problem) =>
      ctx.reportError(
        callExpr,
        `${macroName}<...>(): ${problem}. Narrow the type, or validate this part by hand.`
      ),
  });
}

function valueParam(f: ts.NodeFactory): ts.ParameterDeclaration {
  return f.createParameterDeclaration(
    undefined,
    undefined,
    f.createIdentifier("value"),
    undefined,
    f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );
}

/** `const errors: { path: (string | number)[]; message: string }[] = [];` */
function errorsDecl(f: ts.NodeFactory): ts.Statement {
  return f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          "errors",
          undefined,
          typeTestErrors(f),
          f.createArrayLiteralExpression([])
        ),
      ],
      ts.NodeFlags.Const
    )
  );
}

/**
 * Wrap the validator arrow so hoisted functions are defined once:
 * `(() => { function __is_T(v) {...} return <arrow>; })()`.
 */
function withHelpers(
  f: ts.NodeFactory,
  { helpers }: TypeTests,
  arrow: ts.Expression
): ts.Expression {
  if (helpers.length === 0) return arrow;
  return f.createCallExpression(
    f.createParenthesizedExpression(
      f.createArrowFunction(
        undefined,
        undefined,
        [],
        undefined,
        f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        f.createBlock([...helpers, f.createReturnStatement(arrow)], true)
      )
    ),
    undefined,
    []
  );
}

function getTargetType(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  name: string
): { typeNode: ts.TypeNode; type: ts.Type } | undefined {
  const typeArgs = callExpr.typeArguments;
  if (!typeArgs || typeArgs.length !== 1) {
    ctx.reportError(callExpr, `${name} requires exactly one type argument`);
    return undefined;
  }
  return { typeNode: typeArgs[0], type: ctx.typeChecker.getTypeFromTypeNode(typeArgs[0]) };
}

/** The module every validate macro is exported from (its registry identity). */
const VALIDATE_MODULE = "@typesugar/validate";

/**
 * `name<T>()` takes no arguments; `name<T>(value)` takes exactly one. More is
 * a compile-time error — the extra arguments used to be silently dropped.
 */
function checkArity(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  name: string,
  args: readonly ts.Expression[]
): boolean {
  if (args.length <= 1) return true;
  ctx.reportError(
    callExpr,
    `${name}<T>() takes no arguments or one value to check: \`${name}<T>()\` returns a ` +
      `reusable function, \`${name}<T>(value)\` checks \`value\` immediately.`
  );
  return false;
}

/**
 * `name<T>()` is `fn` itself; `name<T>(value)` applies it
 * to `value` on the spot (`(fn)(value)`), evaluating `value` exactly once. The type check and the
 * `.d.ts` read the call, whose type is a `ValidatedNel` and not the object that is one at run time.
 */
function applyToArgument(
  ctx: MacroContext,
  fn: ts.Expression,
  args: readonly ts.Expression[]
): ts.Expression {
  if (args.length === 0) return checkAsWritten(fn);
  const f = ctx.factory;
  return checkAsWritten(
    f.createCallExpression(f.createParenthesizedExpression(fn), undefined, [args[0]])
  );
}

// ============================================================================
// validate<T>()
// ============================================================================

export const validateMacro = defineExpressionMacro({
  name: "validate",
  module: VALIDATE_MODULE,
  mustExpand: true,
  description: "Generate a runtime validator returning ValidatedNel",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const f = ctx.factory;
    if (!checkArity(ctx, callExpr, "validate", args)) return callExpr;
    const target = getTargetType(ctx, callExpr, "validate");
    if (!target) return callExpr;
    const tests = testsFor(ctx, callExpr, "validate", target.type);
    const value = f.createIdentifier("value");
    const body = tests.report(target.type, value, target.typeNode);

    // Invalid carries a NonEmptyList (`{ head, tail }`, Nil = null), exactly
    // the @typesugar/fp ValidatedNel runtime shape:
    //   errors.reduceRight((tail, head) => ({ head, tail }), null)
    const tail = f.createUniqueName("tail");
    const head = f.createUniqueName("head");
    const nel = f.createCallExpression(
      f.createPropertyAccessExpression(f.createIdentifier("errors"), "reduceRight"),
      [f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)],
      [
        f.createArrowFunction(
          undefined,
          undefined,
          [
            f.createParameterDeclaration(undefined, undefined, tail),
            f.createParameterDeclaration(undefined, undefined, head),
          ],
          undefined,
          f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
          f.createParenthesizedExpression(
            f.createObjectLiteralExpression([
              f.createPropertyAssignment("head", head),
              f.createPropertyAssignment("tail", tail),
            ])
          )
        ),
        f.createNull(),
      ]
    );

    const arrow = f.createArrowFunction(
      undefined,
      undefined,
      [valueParam(f)],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(
        [
          errorsDecl(f),
          ...body,
          f.createReturnStatement(
            f.createConditionalExpression(
              f.createBinaryExpression(
                f.createPropertyAccessExpression(f.createIdentifier("errors"), "length"),
                ts.SyntaxKind.EqualsEqualsEqualsToken,
                f.createNumericLiteral(0)
              ),
              f.createToken(ts.SyntaxKind.QuestionToken),
              f.createObjectLiteralExpression([
                f.createPropertyAssignment("value", f.createAsExpression(value, target.typeNode)),
              ]),
              f.createToken(ts.SyntaxKind.ColonToken),
              f.createObjectLiteralExpression([f.createPropertyAssignment("error", nel)])
            )
          ),
        ],
        true
      )
    );
    const check = withHelpers(f, tests, arrow);
    // Only the function that `validate<T>()` gives can be handed to what takes a Standard Schema.
    // The type is written out: inferred from the function it is `T | undefined`, as `Invalid` has
    // `value?: undefined`.
    const asStandard = () =>
      ctx.markPure(
        f.createCallExpression(
          ctx.ensureImport("asStandard", VALIDATE_MODULE),
          [target.typeNode],
          [check]
        )
      );
    return applyToArgument(ctx, args.length > 0 ? check : asStandard(), args);
  },
});

// ============================================================================
// is<T>()
// ============================================================================

export const isMacro = defineExpressionMacro({
  name: "is",
  module: VALIDATE_MODULE,
  mustExpand: true,
  description: "Generate a boolean type guard function",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const f = ctx.factory;
    if (!checkArity(ctx, callExpr, "is", args)) return callExpr;
    const target = getTargetType(ctx, callExpr, "is");
    if (!target) return callExpr;
    const tests = testsFor(ctx, callExpr, "is", target.type);
    const value = f.createIdentifier("value");
    const test = tests.test(target.type, value, target.typeNode);

    const arrow = f.createArrowFunction(
      undefined,
      undefined,
      [valueParam(f)],
      f.createTypePredicateNode(undefined, f.createIdentifier("value"), target.typeNode),
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock([f.createReturnStatement(test)], true)
    );
    return applyToArgument(ctx, withHelpers(f, tests, arrow), args);
  },
});

// ============================================================================
// assert<T>()
// ============================================================================

/** Shared by `assert<T>()` and its alias `assertType<T>()`; `name` is used in diagnostics. */
function expandAssert(name: string) {
  return (
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression => {
    const f = ctx.factory;
    if (!checkArity(ctx, callExpr, name, args)) return callExpr;
    const target = getTargetType(ctx, callExpr, name);
    if (!target) return callExpr;
    const tests = testsFor(ctx, callExpr, name, target.type);
    const value = f.createIdentifier("value");
    const body = tests.report(target.type, value, target.typeNode);

    const arrow = f.createArrowFunction(
      undefined,
      undefined,
      [valueParam(f)],
      undefined,
      f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      f.createBlock(
        [
          errorsDecl(f),
          ...body,
          f.createIfStatement(
            f.createBinaryExpression(
              f.createPropertyAccessExpression(f.createIdentifier("errors"), "length"),
              ts.SyntaxKind.GreaterThanToken,
              f.createNumericLiteral(0)
            ),
            f.createBlock([
              f.createThrowStatement(
                f.createNewExpression(
                  ctx.ensureImport("ValidationFailedError", VALIDATE_MODULE),
                  undefined,
                  [f.createIdentifier("errors")]
                )
              ),
            ])
          ),
          f.createReturnStatement(f.createAsExpression(value, target.typeNode)),
        ],
        true
      )
    );
    return applyToArgument(ctx, withHelpers(f, tests, arrow), args);
  };
}

export const assertMacro = defineExpressionMacro({
  name: "assert",
  module: VALIDATE_MODULE,
  mustExpand: true,
  description: "Generate an assertion function",
  expand: expandAssert("assert"),
});

// ============================================================================
// assertType<T>() — alias of assert<T>()
// ============================================================================

/**
 * `assertType<T>()` / `assertType<T>(value)`: exactly `assert<T>()` under the
 * name typescript-is and typia v2 use, so a file can import it next to
 * @typesugar/testing's `assert(cond)` without aliasing.
 */
export const assertTypeMacro = defineExpressionMacro({
  name: "assertType",
  module: VALIDATE_MODULE,
  mustExpand: true,
  description: "Generate an assertion function (alias of assert<T>())",
  expand: expandAssert("assertType"),
});

export function register(): void {
  globalRegistry.register(validateMacro);
  globalRegistry.register(isMacro);
  globalRegistry.register(assertMacro);
  globalRegistry.register(assertTypeMacro);
}

// Auto-register on import (the transformer loads this entry for its side effects).
register();
