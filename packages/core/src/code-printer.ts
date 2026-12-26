/**
 * The printer for code that is parsed again: the expanded text that is checked, that `tsc` or a
 * bundler makes the JavaScript from, and that declarations come from.
 */

import * as ts from "typescript";

/**
 * TypeScript's printer writes the parentheses that a tree has, and its factory adds those that a
 * new parent needs, but not for an assertion: `(a ?? b) as T` made of `f(a, b) as T` printed as
 * `a ?? b as T`, which asserts `b` alone. This one writes them there too. The tree isn't changed:
 * TypeScript's own emit drops the assertion, and adds what the JavaScript needs.
 */
export function createCodePrinter(options: ts.PrinterOptions): ts.Printer {
  return ts.createPrinter(options, { substituteNode: (_hint, node) => withParentheses(node) });
}

function withParentheses(node: ts.Node): ts.Node {
  const { factory } = ts;
  // Parsed, so it has what it needs.
  if (ts.getParseTreeNode(node) === node) return node;
  if (ts.isBinaryExpression(node)) {
    const { left, operatorToken, right } = node;
    const isOpen = isArrow(left) || (GOES_ON.has(operatorToken.kind) && endsInType(left));
    // The factory adds these on the right, but not for one in a wrapper that isn't printed.
    const isHidden = ts.isPartiallyEmittedExpression(right) && isArrow(right);
    if (!isOpen && !isHidden) return node;
    return factory.updateBinaryExpression(
      node,
      isOpen ? factory.createParenthesizedExpression(left) : left,
      operatorToken,
      isHidden ? factory.createParenthesizedExpression(right) : right
    );
  }
  if (ts.isConditionalExpression(node)) {
    const { condition, questionToken, whenTrue, colonToken, whenFalse } = node;
    if (!isArrow(condition)) return node;
    const inner = factory.createParenthesizedExpression(condition);
    return factory.updateConditionalExpression(
      node,
      inner,
      questionToken,
      whenTrue,
      colonToken,
      whenFalse
    );
  }
  if (!ts.isAsExpression(node) && !ts.isSatisfiesExpression(node)) return node;
  const { expression, type } = node;
  if (isAssertionOf(expression)) return node;
  // An assertion binds as `<` does, whose operand the factory knows about.
  const operand = isArrow(expression)
    ? factory.createParenthesizedExpression(expression)
    : factory.createLessThan(expression, factory.createNull()).left;
  if (operand === expression) return node;
  return ts.isAsExpression(node)
    ? factory.updateAsExpression(node, operand, type)
    : factory.updateSatisfiesExpression(node, operand, type);
}

/** The body of an arrow takes in what follows, which the factory doesn't know. */
const isArrow = (e: ts.Expression): boolean =>
  ts.isArrowFunction(ts.skipPartiallyEmittedExpressions(e));

/** After a type, these belong to it: `x as T < y`, `x as T & y`. */
const GOES_ON: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
]);

/** `x as T`, and `a === x as T`. */
function endsInType(e: ts.Expression): boolean {
  let last = ts.skipPartiallyEmittedExpressions(e) as ts.Expression;
  while (ts.isBinaryExpression(last)) {
    last = ts.skipPartiallyEmittedExpressions(last.right) as ts.Expression;
  }
  return isAssertionOf(last);
}

function isAssertionOf(e: ts.Expression): boolean {
  const inner = ts.skipPartiallyEmittedExpressions(e);
  return ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner);
}
