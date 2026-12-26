/**
 * The printer for code that is parsed again (the expanded text that is checked, that `tsc` or a
 * bundler makes the JavaScript from, and that declarations come from), and the parentheses that
 * TypeScript's factory leaves out.
 *
 * TypeScript's printer writes the parentheses that a tree has. Its factory adds those that a new
 * parent needs, but not all: `f(a, b) as T` where the call became `a ?? b` printed as `a ?? b as T`,
 * which asserts `b` alone.
 */

import * as ts from "typescript";

const { SyntaxKind } = ts;

/** A printer that writes the parentheses the text needs too. It doesn't change the tree. */
export function createCodePrinter(options: ts.PrinterOptions): ts.Printer {
  return ts.createPrinter(options, {
    substituteNode: (_hint, node) => withTypeScriptParentheses(withParentheses(node)),
  });
}

/** Parsed, so it has what it needs. */
const isAsParsed = (node: ts.Node): boolean => ts.getParseTreeNode(node) === node;

const parenthesized = (e: ts.Expression): ts.Expression =>
  ts.factory.createParenthesizedExpression(e);

const skipWrapper = (e: ts.Expression): ts.Expression =>
  ts.skipPartiallyEmittedExpressions(e) as ts.Expression;

/**
 * `node` with the parentheses that its operands need in JavaScript too. TypeScript's own emit
 * leaves these out as well, so they are also added to the tree that it is given.
 */
export function withParentheses<T extends ts.Node>(node: T): T | ts.Node {
  const { factory } = ts;
  if (isAsParsed(node)) return node;
  if (ts.isBinaryExpression(node)) {
    const { left, operatorToken, right } = node;
    const isPower = operatorToken.kind === SyntaxKind.AsteriskAsteriskToken;
    const isLeftOpen = isArrow(left) || (isPower && isUnary(skipWrapper(left)));
    // The factory adds these on the right, but not for one in a wrapper that isn't printed.
    const isRightOpen = ts.isPartiallyEmittedExpression(right) && isArrow(right);
    if (!isLeftOpen && !isRightOpen) return node;
    return factory.updateBinaryExpression(
      node,
      isLeftOpen ? parenthesized(left) : left,
      operatorToken,
      isRightOpen ? parenthesized(right) : right
    );
  }
  // TypeScript drops an assertion with the parentheses around it: `-(-a as T)` became `--a`, and
  // `(-a as T) ** 2` a syntax error. A pair inside it stays.
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
    const { expression } = node;
    if (isAsParsed(expression) || !isUnary(skipWrapper(expression))) return node;
    const operand = parenthesized(expression);
    if (ts.isAsExpression(node)) return factory.updateAsExpression(node, operand, node.type);
    return ts.isNonNullExpression(node)
      ? factory.updateNonNullExpression(node, operand)
      : factory.updateSatisfiesExpression(node, operand, node.type);
  }
  // The printer puts a space in `- -a`, but not where the operand is in a wrapper.
  if (ts.isPrefixUnaryExpression(node) && ts.isPartiallyEmittedExpression(node.operand)) {
    if (!ts.isPrefixUnaryExpression(skipWrapper(node.operand))) return node;
    return factory.updatePrefixUnaryExpression(
      node,
      parenthesized(node.operand) as ts.ParenthesizedExpression
    );
  }
  if (ts.isConditionalExpression(node)) {
    const { condition, questionToken, whenTrue, colonToken, whenFalse } = node;
    if (!isArrow(condition)) return node;
    return factory.updateConditionalExpression(
      node,
      parenthesized(condition),
      questionToken,
      whenTrue,
      colonToken,
      whenFalse
    );
  }
  // The factory looks at the body, but not in a wrapper.
  if (ts.isArrowFunction(node) && ts.isPartiallyEmittedExpression(node.body)) {
    const body = skipWrapper(node.body);
    const isList = ts.isBinaryExpression(body) && body.operatorToken.kind === SyntaxKind.CommaToken;
    if (!isList) return node;
    return factory.updateArrowFunction(
      node,
      node.modifiers,
      node.typeParameters,
      node.parameters,
      node.type,
      node.equalsGreaterThanToken,
      parenthesized(node.body)
    );
  }
  if (ts.isForStatement(node) && node.initializer && !isAsParsed(node.initializer)) {
    const initializer = withoutBareIn(node.initializer);
    if (initializer === node.initializer) return node;
    return factory.updateForStatement(
      node,
      initializer,
      node.condition,
      node.incrementor,
      node.statement
    );
  }
  return node;
}

/** The body of an arrow takes in what follows, which the factory doesn't know. */
const isArrow = (e: ts.Expression): boolean => ts.isArrowFunction(skipWrapper(e));

/** `-a ** b` is a syntax error, and `-` before a `-a` or `--a` makes another operator. */
const isUnary = (e: ts.Expression): boolean =>
  ts.isTypeOfExpression(e) ||
  ts.isVoidExpression(e) ||
  ts.isDeleteExpression(e) ||
  ts.isAwaitExpression(e) ||
  ts.isPrefixUnaryExpression(e);

/** The start of a `for`, where a bare `in` would make it a `for…in`. */
function withoutBareIn(initializer: ts.ForInitializer): ts.ForInitializer {
  const visit = (n: ts.Node): ts.Node => {
    if (ts.isParenthesizedExpression(n) || ts.isBlock(n) || ts.isTypeNode(n) || isAsParsed(n)) {
      return n;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === SyntaxKind.InKeyword) {
      return parenthesized(n);
    }
    return ts.visitEachChild(n, visit, undefined);
  };
  return visit(initializer) as ts.ForInitializer;
}

/**
 * An `after` transformer: the JavaScript is parsed as TypeScript by a bundler that goes by the
 * file's name. TypeScript's emit drops the parentheses around an assertion with it, also in code
 * that the user wrote: `f((a < b) as boolean, c > (d))` became a call with type arguments.
 */
export function typeScriptParentheses(): ts.TransformerFactory<ts.SourceFile> {
  return (context) => (file) => {
    // Where the emit changed nothing, neither did it drop any.
    const visit = (node: ts.Node): ts.Node =>
      isAsParsed(node) ? node : withTypeScriptParentheses(ts.visitEachChild(node, visit, context));
    return ts.visitEachChild(file, visit, context);
  };
}

/** `node` with the parentheses that only TypeScript's syntax needs, for its types. */
function withTypeScriptParentheses(node: ts.Node): ts.Node {
  const { factory } = ts;
  if (isAsParsed(node)) return node;
  if (ts.isBinaryExpression(node)) {
    const { left, operatorToken, right } = node;
    const { kind } = operatorToken;
    const isOpen =
      (GOES_ON.has(kind) && endsInType(left)) || (MAY_CLOSE.has(kind) && endsInLessThan(left));
    if (!isOpen) return node;
    return factory.updateBinaryExpression(node, parenthesized(left), operatorToken, right);
  }
  if (ts.isConditionalExpression(node)) {
    const { condition, questionToken, whenTrue, colonToken, whenFalse } = node;
    // `x as T ? -a : b` doesn't parse: `T?` is a type in JSDoc.
    if (!endsInType(condition)) return node;
    return factory.updateConditionalExpression(
      node,
      parenthesized(condition),
      questionToken,
      whenTrue,
      colonToken,
      whenFalse
    );
  }
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    const args = node.arguments && withoutTypeArguments(node.arguments);
    if (!args || args === node.arguments) return node;
    const { expression, typeArguments } = node;
    if (ts.isNewExpression(node)) {
      return factory.updateNewExpression(node, expression, typeArguments, args);
    }
    return ts.isCallChain(node)
      ? factory.updateCallChain(node, expression, node.questionDotToken, typeArguments, args)
      : factory.updateCallExpression(node, expression, typeArguments, args);
  }
  if (ts.isArrayLiteralExpression(node)) {
    const elements = withoutTypeArguments(node.elements);
    return elements === node.elements ? node : factory.updateArrayLiteralExpression(node, elements);
  }
  if (!ts.isAsExpression(node) && !ts.isSatisfiesExpression(node)) return node;
  const { expression, type } = node;
  if (isAssertion(skipWrapper(expression))) return node;
  // An assertion binds as `<` does, whose operand the factory knows about.
  const operand = isArrow(expression)
    ? parenthesized(expression)
    : factory.createLessThan(expression, factory.createNull()).left;
  if (operand === expression) return node;
  return ts.isAsExpression(node)
    ? factory.updateAsExpression(node, operand, type)
    : factory.updateSatisfiesExpression(node, operand, type);
}

/** After a type, these belong to it: `x as T < y`, `x as T & y`. */
const GOES_ON: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.LessThanToken,
  SyntaxKind.LessThanLessThanToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
]);

const isAssertion = (e: ts.Expression): boolean =>
  ts.isAsExpression(e) || ts.isSatisfiesExpression(e);

/** `x as T`, and `a === x as T`. */
function endsInType(e: ts.Expression): boolean {
  let last = skipWrapper(e);
  while (ts.isBinaryExpression(last)) last = skipWrapper(last.right);
  return isAssertion(last);
}

/** After `a < b`, these can lead to a `>` that makes it `a<b, c>(d)`, a call with type arguments. */
const MAY_CLOSE: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.GreaterThanToken,
  SyntaxKind.CommaToken,
  SyntaxKind.AmpersandToken,
  SyntaxKind.BarToken,
]);

/** The same for a list: `f(a < b, c > (d))`. */
function withoutTypeArguments(list: ts.NodeArray<ts.Expression>): ts.NodeArray<ts.Expression> {
  let hasChanged = false;
  const elements = list.map((e, i) => {
    if (i === list.length - 1 || !endsInLessThan(e)) return e;
    hasChanged = true;
    return ts.isSpreadElement(e)
      ? ts.factory.updateSpreadElement(e, parenthesized(e.expression))
      : parenthesized(e);
  });
  if (!hasChanged) return list;
  return ts.setTextRange(
    ts.factory.createNodeArray(elements, list.hasTrailingComma),
    list
  ) as ts.NodeArray<ts.Expression>;
}

/** Is there an `a < b` at its end, with nothing after it that no type has? */
function endsInLessThan(e: ts.Expression): boolean {
  let last = skipWrapper(e);
  for (;;) {
    if (ts.isBinaryExpression(last)) {
      const { kind } = last.operatorToken;
      if (kind === SyntaxKind.LessThanToken || kind === SyntaxKind.LessThanLessThanToken) {
        return true;
      }
      last = last.right;
    } else if (ts.isConditionalExpression(last)) last = last.whenFalse;
    else if (ts.isArrowFunction(last) && !ts.isBlock(last.body)) last = last.body;
    else if (ts.isSpreadElement(last)) last = last.expression;
    else if (ts.isYieldExpression(last) && last.expression) last = last.expression;
    else return false;
    last = skipWrapper(last);
  }
}
