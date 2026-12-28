/**
 * Operator Macros
 *
 * Provides named macros for functional composition:
 * - pipe/compose: functional composition macros
 * - getOperatorString: utility to convert TS operator tokens to strings
 *
 * Operator overloading for standard operators (+, -, *, /, etc.) is handled
 * entirely via @op JSDoc tags on typeclass methods. The transformer detects
 * these and rewrites operators globally — no wrapper function needed.
 *
 * The `.sts`-only operators (|> :: <|) and their preprocessor-generated
 * __pipe__/__cons__/__apply__ macros were removed in PEP-047.
 */

import * as ts from "typescript";
import {
  checkAsWritten,
  cloneNodeDeep,
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  skipErasures,
  typeToPortableTypeNode,
} from "@typesugar/core";
import { MacroContext } from "@typesugar/core";

// ============================================================================
// pipe() and compose() - Functional composition macros
// ============================================================================

/**
 * An argument whose evaluation has no observable side effects and is cheap to
 * repeat, so it can stay inline in the expansion.
 */
function isTrivialArg(e: ts.Expression): boolean {
  e = skipErasures(e);
  if (
    ts.isIdentifier(e) ||
    e.kind === ts.SyntaxKind.ThisKeyword ||
    ts.isArrowFunction(e) ||
    ts.isFunctionExpression(e) ||
    ts.isLiteralExpression(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isPropertyAccessExpression(e)) return isTrivialArg(e.expression);
  return false;
}

/**
 * Hoist non-trivial arguments into parameters of an immediately-invoked arrow
 * so each is evaluated exactly once, left to right — the same as a call to the
 * runtime `pipe`/`compose` functions:
 *
 *   build([x, a(), f]) with body(xs) => ...   →   ((_a0, _a1) => body)(x, a())
 *
 * Trivial arguments stay inline (zero-cost output for the common case).
 */
function withHoistedArgs(
  ctx: MacroContext,
  args: readonly ts.Expression[],
  build: (refs: ts.Expression[]) => ts.Expression
): ts.Expression {
  const factory = ctx.factory;
  if (args.every(isTrivialArg)) return build([...args]);

  const params: ts.ParameterDeclaration[] = [];
  const callArgs: ts.Expression[] = [];
  const refs = args.map((arg) => {
    if (isTrivialArg(arg)) return arg;
    const name = ctx.generateUniqueName("arg");
    params.push(factory.createParameterDeclaration(undefined, undefined, name));
    callArgs.push(arg);
    return name;
  });

  return factory.createCallExpression(
    factory.createParenthesizedExpression(
      factory.createArrowFunction(
        undefined,
        undefined,
        params,
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        build(refs)
      )
    ),
    undefined,
    callArgs
  );
}

export const pipeMacro = defineExpressionMacro({
  name: "pipe",
  module: "typesugar",
  description: "Pipe a value through a series of functions",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length < 2) {
      ctx.reportError(callExpr, "pipe() requires at least an initial value and one function");
      return callExpr;
    }

    const factory = ctx.factory;

    // pipe(x, f, g, h) => h(g(f(x)))
    // pipe(x, a(), b()) => ((_a0, _a1, _a2) => _a2(_a1(_a0)))(x, a(), b())
    //   (callees are otherwise evaluated right-to-left: b() before a())
    //
    // The call as written has the type: `f` may take no argument, which TypeScript allows
    // there, and not in `f(x)`.
    return checkAsWritten(
      withHoistedArgs(ctx, args, (refs) => {
        let result = refs[0];
        for (let i = 1; i < refs.length; i++) {
          result = factory.createCallExpression(refs[i], undefined, [result]);
        }
        return result;
      })
    );
  },
});

/** What checking `(x) => f(g(x))` needs written, for one function of `compose(f, g)`. */
interface Composed {
  /** The type of its parameter: `any` where it has none that can be written here, such as a generic function's. */
  readonly takes: ts.TypeNode;
  readonly isOptional: boolean;
  /**
   * The type to give it, when it takes nothing or needs more than one argument. The call is a
   * `Function` made of any functions, and passing one argument on is an error otherwise (TS2554).
   */
  readonly as?: ts.TypeNode;
}

/**
 * Of `fn`, or nothing for one that takes what the next returns as it is, or that a macro made.
 * `isLast`: it takes what the caller gives.
 */
function composed(ctx: MacroContext, fn: ts.Expression, isLast: boolean): Composed | undefined {
  const { typeChecker: checker, program, sourceFile, factory } = ctx;
  const any = () => factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  if (isSyntheticNode(fn)) return undefined;
  const write = (type: ts.Type) => typeToPortableTypeNode(program, checker, sourceFile, type, fn);
  const signatures = checker.getTypeAtLocation(fn).getCallSignatures();
  const [signature] = signatures;
  if (signatures.length !== 1) return isLast ? { takes: any(), isOptional: true } : undefined;

  const isGeneric = Boolean(signature.typeParameters?.length);
  const parameters = signature.getParameters();
  const [first, second] = parameters.map((p) => p.valueDeclaration);
  // `(...a: [number, number])` takes a fixed number of them.
  const isAnyNumber = (p: ts.Symbol): boolean =>
    checker.isArrayType(checker.getTypeOfSymbolAtLocation(p, fn));
  const canBeLeftOut = (p: ts.Declaration): boolean =>
    ts.isParameter(p) && Boolean(p.questionToken ?? p.initializer ?? p.dotDotDotToken);
  const isFixed = parameters.slice(0, 2).some((p) => {
    const { valueDeclaration: d } = p;
    return d && ts.isParameter(d) && d.dotDotDotToken && !isAnyNumber(p);
  });
  const takesOne = parameters.length > 0 && !isFixed && (!second || canBeLeftOut(second));
  if (takesOne && !isLast) return undefined;
  const type =
    first && !isGeneric && ts.isParameter(first) && !first.dotDotDotToken
      ? write(checker.getTypeOfSymbolAtLocation(parameters[0], fn))
      : undefined;
  const takes = type ?? any();
  const isOptional = !type || canBeLeftOut(first!);
  if (takesOne) return { takes, isOptional };
  const returns = (!isGeneric && write(signature.getReturnType())) || any();
  const parameter = factory.createParameterDeclaration(
    undefined,
    undefined,
    "x",
    isOptional ? factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
    cloneNodeDeep(takes)
  );
  return {
    takes,
    isOptional,
    as: factory.createFunctionTypeNode(undefined, [parameter], returns),
  };
}

export const composeMacro = defineExpressionMacro({
  name: "compose",
  module: "typesugar",
  description: "Compose functions right-to-left",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length < 1) {
      ctx.reportError(callExpr, "compose() requires at least one function");
      return callExpr;
    }

    const factory = ctx.factory;

    // compose(f, g) => (x) => f(g(x))
    // compose(memoize(f), g) => ((_a0) => (x) => _a0(g(x)))(memoize(f))
    //   (otherwise memoize(f) would be re-evaluated on every call)
    //
    // The call is only a `Function`, so the expansion is what is checked, with the type of what
    // it takes. A JavaScript file can't hold that, and has the call checked.
    const isJavaScript = /\.[cm]?jsx?$/.test(ctx.sourceFile.fileName);
    const types = isJavaScript
      ? undefined
      : args.map((fn, i) => composed(ctx, fn, i === args.length - 1));
    const input = types?.[types.length - 1];
    const expansion = withHoistedArgs(ctx, args, (refs) => {
      const paramName = ctx.generateUniqueName("x");
      let body: ts.Expression = paramName;
      for (let i = refs.length - 1; i >= 0; i--) {
        const as = types?.[i]?.as;
        const fn = as
          ? factory.createParenthesizedExpression(factory.createAsExpression(refs[i], as))
          : refs[i];
        body = factory.createCallExpression(fn, undefined, [body]);
      }
      return factory.createArrowFunction(
        undefined,
        undefined,
        [
          factory.createParameterDeclaration(
            undefined,
            undefined,
            paramName,
            input?.isOptional ? factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
            input?.takes
          ),
        ],
        undefined,
        factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
        body
      );
    });
    return isJavaScript ? checkAsWritten(expansion) : expansion;
  },
});

// ============================================================================
// Utility
// ============================================================================

/**
 * Convert a binary operator token to its string representation.
 */
export function getOperatorString(kind: ts.SyntaxKind): string | undefined {
  switch (kind) {
    case ts.SyntaxKind.PlusToken:
      return "+";
    case ts.SyntaxKind.MinusToken:
      return "-";
    case ts.SyntaxKind.AsteriskToken:
      return "*";
    case ts.SyntaxKind.SlashToken:
      return "/";
    case ts.SyntaxKind.PercentToken:
      return "%";
    case ts.SyntaxKind.AsteriskAsteriskToken:
      return "**";
    case ts.SyntaxKind.LessThanToken:
      return "<";
    case ts.SyntaxKind.LessThanEqualsToken:
      return "<=";
    case ts.SyntaxKind.GreaterThanToken:
      return ">";
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return ">=";
    case ts.SyntaxKind.EqualsEqualsToken:
      return "==";
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return "===";
    case ts.SyntaxKind.ExclamationEqualsToken:
      return "!=";
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return "!==";
    case ts.SyntaxKind.AmpersandToken:
      return "&";
    case ts.SyntaxKind.BarToken:
      return "|";
    case ts.SyntaxKind.CaretToken:
      return "^";
    case ts.SyntaxKind.LessThanLessThanToken:
      return "<<";
    case ts.SyntaxKind.GreaterThanGreaterThanToken:
      return ">>";
    default:
      return undefined;
  }
}

/** Binary operators that compare, and give a boolean. */
export const BOOLEAN_RESULT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);

/**
 * Binary operators whose result TypeScript types as number, bigint, string,
 * boolean or any whatever the operands (arithmetic, bitwise, comparison,
 * `in`, `instanceof`): never a type with an instance.
 */
export const PRIMITIVE_RESULT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ...BOOLEAN_RESULT_OPERATORS,
]);

// Register macros
globalRegistry.register(pipeMacro);
globalRegistry.register(composeMacro);
