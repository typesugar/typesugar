/** What stands at a place that TypeScript gives an error, and what it is part of. */

import * as ts from "typescript";

/** The innermost node of `sf` at `pos`. */
export function deepestNodeAt(sf: ts.SourceFile, pos: number): ts.Node {
  let node: ts.Node = sf;
  for (;;) {
    const child = node.forEachChild((c) => (c.pos <= pos && pos < c.end ? c : undefined));
    if (!child) return node;
    node = child;
  }
}

/** The outermost node of `sf` that starts at `start` and doesn't go beyond `end`. */
export function widestNodeAt(sf: ts.SourceFile, start: number, end: number): ts.Node {
  let node = deepestNodeAt(sf, start);
  while (node.parent && node.parent.getStart(sf) === start && node.parent.end <= end) {
    node = node.parent;
  }
  return node;
}

/** The innermost statement, class member or parameter around `node`. */
export function statementAround(node: ts.Node, sf: ts.SourceFile): ts.Node {
  const isPart = (n: ts.Node) => ts.isStatement(n) || ts.isClassElement(n) || ts.isParameter(n);
  return ts.findAncestor(node, isPart) ?? sf;
}

/** The expressions an error at `node` can be about: itself, or what it is given or read from. */
export function subjectsOf(node: ts.Node): readonly ts.Node[] {
  if (ts.isReturnStatement(node)) return node.expression ? [node.expression] : [];
  const p = node.parent;
  if (!p) return [];
  const isName = "name" in p && p.name === node;
  // `{ value: v }`: the checker has the type for `v`.
  if (ts.isBindingElement(p) && p.propertyName === node) return [p.name];
  // `value.nme`; the arguments too, where it is the function called.
  if (ts.isPropertyAccessExpression(p) && isName) return [p.expression, ...argumentsOf(p)];
  if (ts.isCallExpression(p) || ts.isNewExpression(p)) return [node, ...argumentsOf(node)];
  if (
    (ts.isVariableDeclaration(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isPropertyAssignment(p) ||
      ts.isParameter(p) ||
      ts.isBindingElement(p) ||
      ts.isJsxAttribute(p)) &&
    isName
  ) {
    return p.initializer ? [node, p.initializer] : [node];
  }
  if (ts.isBinaryExpression(p) && p.left === node) return [node, p.right];
  if (ts.isCaseClause(p) && p.expression === node) return [node, p.parent.parent.expression];
  if (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p)) return [p.attributes];
  return [node];
}

function argumentsOf(callee: ts.Node): readonly ts.Expression[] {
  const call = callee.parent;
  return (ts.isCallExpression(call) || ts.isNewExpression(call)) && call.expression === callee
    ? (call.arguments ?? [])
    : [];
}

/** Is `node` the function of a call? In parentheses too: `(value.name)(1)`. */
export function isCallee(node: ts.Node): boolean {
  let of = node;
  while (
    of.parent &&
    (ts.isParenthesizedExpression(of.parent) || ts.isNonNullExpression(of.parent))
  ) {
    of = of.parent;
  }
  const p = of.parent;
  return !!p && (ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === of;
}
