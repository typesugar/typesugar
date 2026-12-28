/**
 * old() — Pre-Call Value Capture
 *
 * Used inside ensures() to reference the value of an expression
 * as it was before the function body executed.
 *
 * The @contract macro (or ensures() macro) finds all old() calls,
 * hoists their arguments into variables at the top of the function,
 * and replaces old(expr) with the hoisted variable reference.
 *
 * @example
 * ```typescript
 * function increment(counter: Counter): void {
 *   ensures(counter.value === old(counter.value) + 1);
 *   counter.value++;
 * }
 *
 * // Transforms to:
 * function increment(counter: Counter): void {
 *   const __old_0__ = counter.value;
 *   counter.value++;
 *   (counter.value === __old_0__ + 1) || (() => { throw ... })();
 * }
 * ```
 *
 * The argument runs once, at entry, even where the condition would not have
 * reached it: `x === null || old(x.n) > 0` with a null `x`. So one that may
 * throw is captured with its error, which appears only where the condition
 * reads the value:
 *
 * ```typescript
 * const __old_0__ = captureOld(() => x.n);
 * // ...
 * x === null || __old_0__() > 0
 * ```
 */

import * as ts from "typescript";
import {
  declaredExportOf,
  defineExpressionMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
  sourceTextOf,
} from "@typesugar/core";
import { canBeNullish, isField } from "../prover/stability.js";

/**
 * Collected old() captures for the current function being processed.
 * The ensures() and @contract macros use this to hoist captures.
 */
export interface OldCapture {
  /** The original expression inside old(...) */
  expression: ts.Expression;
  /** The generated variable name for the captured value */
  variableName: ts.Identifier;
  /** The source text of the expression (for error messages) */
  sourceText: string;
  /** May it throw at entry? Then the variable is a function that gives the value or throws. */
  mayThrow: boolean;
}

/**
 * Scan an expression tree for old() calls and collect captures.
 * Returns the expression with old(expr) replaced by variable references,
 * and the list of captures that need to be hoisted. `result` is the name the
 * postcondition gives the returned value.
 *
 * The argument runs once, when the function is entered. An `old()` that reads
 * what exists only later is reported.
 */
export function extractOldCaptures(
  ctx: MacroContext,
  expression: ts.Expression,
  result?: string
): { rewritten: ts.Expression; captures: OldCapture[] } {
  const captures: OldCapture[] = [];

  /** `guarded`: the condition evaluates it only for some values, so the types there are narrower. */
  function visit(node: ts.Node, guarded: boolean): ts.Node {
    if (ts.isCallExpression(node) && isOld(ctx, node.expression)) {
      if (node.arguments.length !== 1) {
        ctx.reportError(node, "old() expects exactly one argument");
        return node;
      }

      const arg = node.arguments[0];
      const late = findLateName(ctx, arg, expression, result);
      if (late) {
        ctx.reportError(
          node,
          `old() is evaluated when the function is entered, and \`${late}\` does not exist yet. ` +
            `Take the old value of the whole array or object instead: old(xs.slice())[i].`
        );
        return arg;
      }
      // `old(await x)`: the purity check reports it, and it still has to parse.
      // It can't move into another function: not into the one that catches what
      // it throws, nor out of an async callback.
      const suspends = isSuspending(arg);
      if (suspends && isInFunction(node, expression)) return arg;
      const varName = ctx.generateUniqueName("old");
      const sourceText = sourceTextOf(arg);
      const mayThrow = !suspends && !(guarded ? isName(arg) : onlyReadsFields(ctx, arg));

      captures.push({
        expression: arg,
        variableName: varName,
        sourceText,
        mayThrow,
      });

      return mayThrow ? ctx.factory.createCallExpression(varName, undefined, []) : varName;
    }

    return ts.visitEachChild(
      node,
      (child) => visit(child, guarded || isGuarded(node, child)),
      ctx.transformContext
    );
  }

  const rewritten = ts.visitNode(expression, (node) => visit(node, false)) as ts.Expression;
  return { rewritten, captures };
}

/** Does `parent` evaluate `child` only for some values, or not at all? */
function isGuarded(parent: ts.Node, child: ts.Node): boolean {
  // `xs.every((v) => ...)`: not called for an empty array.
  if (ts.isFunctionLike(parent)) return true;
  // `x?.has(old(y.n))`
  if (ts.isOptionalChain(parent)) return child !== parent.expression;
  if (ts.isConditionalExpression(parent)) return child !== parent.condition;
  return (
    ts.isBinaryExpression(parent) &&
    child === parent.right &&
    [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
    ].includes(parent.operatorToken.kind)
  );
}

/** Does evaluating `node` await or yield? What a function in it does is that function's own. */
function isSuspending(node: ts.Node): boolean {
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return true;
  // A method's computed name belongs to the function around it.
  if (ts.isFunctionLike(node)) return node.name !== undefined && isSuspending(node.name);
  return ts.forEachChild(node, isSuspending) ?? false;
}

/** Is `node` in a function that `condition` contains? */
function isInFunction(node: ts.Node, condition: ts.Node): boolean {
  for (let n = node.parent; n && n !== condition.parent; n = n.parent) {
    if (ts.isFunctionLike(n)) return true;
  }
  return false;
}

/** A name in `argument` for something the condition declares, or for the result. */
function findLateName(
  ctx: MacroContext,
  argument: ts.Expression,
  condition: ts.Expression,
  result: string | undefined
): string | undefined {
  const within = (node: ts.Node, outer: ts.Node) => {
    for (let n: ts.Node = node; n; n = n.parent) if (n === outer) return true;
    return false;
  };
  const visit = (node: ts.Node): string | undefined => {
    if (ts.isTypeNode(node)) return undefined;
    // `this` of a `function` the condition calls, not of the method.
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      let owner: ts.Node | undefined = node.parent;
      while (owner && (ts.isArrowFunction(owner) || !ts.isFunctionLike(owner))) {
        owner = owner.parent;
      }
      return owner && !within(owner, argument) && within(owner, condition) ? "this" : undefined;
    }
    if (ts.isIdentifier(node) && !isSyntheticNode(node) && !isPropertyName(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? ctx.typeChecker.getShorthandAssignmentValueSymbol(node.parent)
        : ctx.typeChecker.getSymbolAtLocation(node);
      const declarations = (symbol?.declarations ?? []).filter((d) => !within(d, argument));
      if (declarations.some((d) => within(d, condition))) return node.text;
      if (node.text === result && declarations.length === (symbol?.declarations ?? []).length) {
        return node.text;
      }
    }
    return ts.forEachChild(node, visit);
  };
  return visit(argument);
}

/** `p` in `o.p`, `{ p: 1 }` or `({ p: q }) => q`: not a variable. */
function isPropertyName(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node)
  );
}

/** Is `node` a variable or `this`, which reading cannot make throw? */
function isName(node: ts.Expression): boolean {
  return ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword;
}

/**
 * Is `argument` a variable, `this`, or a field of one (`this.log.size`), read
 * from values whose type rules out null and undefined? Anything else may throw.
 */
function onlyReadsFields(ctx: MacroContext, argument: ts.Expression): boolean {
  if (isName(argument)) return true;
  if (!ts.isPropertyAccessExpression(argument) || isSyntheticNode(argument)) return false;
  const holder = argument.expression;
  if (!onlyReadsFields(ctx, holder)) return false;
  const checker = ctx.typeChecker;
  const type = checker.getTypeAtLocation(holder);
  return (
    !(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) &&
    !canBeNullish(checker, type) &&
    isField(type, argument.name.text)
  );
}

/** Is `callee` this package's `old`, under whatever name the file imports it? */
function isOld(ctx: MacroContext, callee: ts.Expression): boolean {
  const target = declaredExportOf(ctx.typeChecker, ts.getOriginalNode(callee) as ts.Expression);
  return target?.module === oldMacro.module && target?.name === oldMacro.name;
}

/**
 * Generate variable declarations for old() captures.
 * These are placed at the top of the function body, before any mutations.
 */
export function generateOldCaptureStatements(
  ctx: MacroContext,
  captures: OldCapture[]
): ts.Statement[] {
  const { factory } = ctx;
  const read = ({ expression, mayThrow }: OldCapture): ts.Expression =>
    mayThrow
      ? factory.createCallExpression(
          ctx.ensureImport("captureOld", "@typesugar/contracts"),
          undefined,
          [
            factory.createArrowFunction(
              undefined,
              undefined,
              [],
              undefined,
              undefined,
              // `() => ({ n: 1 })`: the factory adds the parentheses.
              expression
            ),
          ]
        )
      : expression;
  return captures.map((capture) =>
    factory.createVariableStatement(
      undefined,
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            capture.variableName,
            undefined,
            undefined,
            read(capture)
          ),
        ],
        ts.NodeFlags.Const
      )
    )
  );
}

/**
 * The old() expression macro itself.
 * When encountered outside of ensures()/@contract context, it's an identity.
 * The real transformation happens in extractOldCaptures().
 */
export const oldMacro = defineExpressionMacro({
  name: "old",
  module: "@typesugar/contracts",
  mustExpand: true, // the function gives the value as it is after the call
  description: "Capture the pre-call value of an expression for use in postconditions.",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    // old() is only meaningful inside an `ensures:` block of a function that is
    // (explicitly or implicitly) under @contract. In that case the @contract
    // attribute macro rewrites old(expr) into a hoisted pre-state snapshot
    // BEFORE the transformer ever descends to this call, so reaching this
    // expander means old() was used somewhere it cannot capture pre-state
    // (e.g. a standalone `ensures(old(x))` expression call). Report it rather
    // than silently returning the current value, which would make valid
    // postconditions throw.
    ctx.reportError(
      callExpr,
      "old() can only be used inside an `ensures:` block of an @contract function. " +
        "Use the requires:/ensures: block form (see the Design by Contract guide); " +
        "old() is not supported in a standalone ensures(...) call."
    );
    // Fall back to identity so downstream emit still produces valid code.
    return args.length >= 1 ? args[0] : callExpr;
  },
});

globalRegistry.register(oldMacro);
