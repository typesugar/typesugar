/**
 * What a syntax node writes to.
 *
 * Shared by everything that asks "can this change that?": the contracts
 * prover (a fact about `x` ends where `x` is assigned) and `@pure` (which may
 * write only to its own locals).
 */

import * as ts from "typescript";

/**
 * The places `node` itself assigns: `=` and the compound assignments, `++`,
 * `--`, and a `for…in`/`for…of` that assigns an existing variable. A
 * destructuring pattern gives each place in it. Children are not searched.
 *
 * Each result is an identifier or a property/element access, or, for a shape
 * this does not know, the expression as it stands: treat that as "anything".
 */
export function assignmentTargets(node: ts.Node): ts.Expression[] {
  const out: ts.Expression[] = [];
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    collect(node.left, out);
  } else if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    collect(node.operand, out);
  } else if (
    (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    !ts.isVariableDeclarationList(node.initializer)
  ) {
    collect(node.initializer, out);
  }
  return out;
}

function collect(target: ts.Expression, out: ts.Expression[]): void {
  if (
    ts.isParenthesizedExpression(target) ||
    ts.isNonNullExpression(target) ||
    ts.isAsExpression(target) ||
    ts.isTypeAssertionExpression(target) ||
    ts.isSatisfiesExpression(target) ||
    ts.isSpreadElement(target)
  ) {
    collect(target.expression, out);
  } else if (ts.isBinaryExpression(target)) {
    collect(target.left, out); // `[a = 1] = xs`: a default
  } else if (ts.isArrayLiteralExpression(target)) {
    for (const element of target.elements) {
      if (!ts.isOmittedExpression(element)) collect(element, out);
    }
  } else if (ts.isObjectLiteralExpression(target)) {
    for (const property of target.properties) {
      if (ts.isPropertyAssignment(property)) collect(property.initializer, out);
      else if (ts.isShorthandPropertyAssignment(property)) out.push(property.name);
      else if (ts.isSpreadAssignment(property)) collect(property.expression, out);
    }
  } else {
    out.push(target);
  }
}
