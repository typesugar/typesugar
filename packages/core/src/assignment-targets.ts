/**
 * What a syntax node writes to.
 *
 * Shared by everything that asks "can this change that?": the contracts
 * prover (a fact about `x` ends where `x` is assigned) and `@pure` (which may
 * write only to its own locals).
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";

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

/**
 * Does writing to `target` change only what `scope` made: a variable declared
 * in it, or a property of an object it created and holds in a `const`?
 *
 * Decided through the checker, so a local that shadows an outer name is still
 * a local. A property of a property (`o.a.n = 1`) is never `scope`'s own: the
 * inner object may have come from outside.
 */
export function isOwnTarget(program: ts.Program, target: ts.Expression, scope: ts.Node): boolean {
  if (ts.isIdentifier(target)) {
    const declarations = declarationsOf(program, target);
    return declarations.length > 0 && declarations.every((d) => isWithin(d, scope));
  }
  if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return false;
  const holder = skipWrappers(target.expression);
  if (!ts.isIdentifier(holder)) return false;
  const [declaration, ...others] = declarationsOf(program, holder);
  return (
    others.length === 0 &&
    declaration !== undefined &&
    isWithin(declaration, scope) &&
    ts.isVariableDeclaration(declaration) &&
    isConstVariable(declaration) &&
    declaration.initializer !== undefined &&
    createsObject(program, declaration.initializer)
  );
}

/** Is this a `const` (not `let` or `var`)? */
export function isConstVariable(declaration: ts.VariableDeclaration): boolean {
  return (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0;
}

function declarationsOf(program: ts.Program, name: ts.Identifier): readonly ts.Declaration[] {
  // The checker can't be asked about a macro-generated name (CLAUDE.md).
  if (isSyntheticNode(name)) return [];
  const checker = program.getTypeChecker();
  const symbol =
    name.parent && ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
  return symbol?.declarations ?? [];
}

/** Is `node` within `scope`, and not `scope`'s own name? */
function isWithin(node: ts.Node, scope: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) if (n === scope) return true;
  return false;
}

function skipWrappers(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

const ARRAY_COPIES: readonly string[] = [
  ...["concat", "filter", "flat", "flatMap", "map", "slice"],
  ...["toReversed", "toSorted", "toSpliced", "with"],
];
/** Built-in methods that return a new array or object, by lib interface. */
const CREATORS: Readonly<Record<string, readonly string[]>> = {
  Array: ARRAY_COPIES,
  ReadonlyArray: ARRAY_COPIES,
  ArrayConstructor: ["from", "of"],
  ObjectConstructor: ["fromEntries"],
  String: ["split"],
};
/** These return the array they are called on. */
const RETURNS_ITSELF: readonly string[] = ["fill", "reverse", "sort"];

/** Is the value of `expression` an object nothing else can hold yet? */
function createsObject(program: ts.Program, expression: ts.Expression): boolean {
  const node = skipWrappers(expression);
  if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return true;
  if ((!ts.isCallExpression(node) && !ts.isNewExpression(node)) || isSyntheticNode(node)) {
    return false;
  }
  const called = program.getTypeChecker().getResolvedSignature(node)?.declaration;
  if (!called || !program.isSourceFileDefaultLibrary(called.getSourceFile())) return false;
  const owner = ts.isInterfaceDeclaration(called.parent) ? called.parent.name.text : undefined;
  if (owner === undefined) return false;
  const callee = skipWrappers(node.expression);
  // `new Array(3)` and `Array(3)`. Not any constructor: `new Object(x)` is `x`.
  if (ts.isNewExpression(node) || !ts.isPropertyAccessExpression(callee)) {
    return owner === "ArrayConstructor";
  }
  const name = callee.name.text;
  if (owner === "Array" && RETURNS_ITSELF.includes(name)) {
    return createsObject(program, callee.expression);
  }
  return CREATORS[owner]?.includes(name) ?? false;
}
