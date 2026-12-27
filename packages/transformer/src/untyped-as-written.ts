/**
 * Which errors of the expansion the source check could not see, in a file where
 * it reads some values as `any`: the names a `match` arm binds are undeclared as
 * written, so a value made from them is `any`, and so is all that is made from
 * it. An error about such a value is real. Any other error is not taken: the
 * source check saw that code, and an expansion can type it differently
 * (`assert(a !== null && a.b)` loses the narrowing of `a`).
 *
 * Read from the source's checker, at the place the error maps to.
 */

import * as ts from "typescript";
import { NO_SURE_VALUE, resolveSymbolToMacro } from "@typesugar/transformer-core";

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

/** TypeScript's errors about a member that isn't there, and about a value that may have none. */
const LEFT_CALL_CODES = {
  name: new Set([2339, 2551]),
  expression: NO_SURE_VALUE,
};

/** The `list.pop().plus` of a call that `d` is about: about its name, or the value it is called on. */
export function methodCallAt(
  { file, start, length = 0, code }: ts.Diagnostic,
  part: "name" | "expression"
): ts.PropertyAccessExpression | undefined {
  if (!file || start === undefined || !LEFT_CALL_CODES[part].has(code)) return undefined;
  const { parent: callee } = widestNodeAt(file, start, start + length);
  if (!callee || !ts.isPropertyAccessExpression(callee) || !isCallee(callee)) return undefined;
  return callee[part].getStart(file) === start ? callee : undefined;
}

/** The innermost statement, class member or parameter around `node`. */
export function statementAround(node: ts.Node, sf: ts.SourceFile): ts.Node {
  const isPart = (n: ts.Node) => ts.isStatement(n) || ts.isClassElement(n) || ts.isParameter(n);
  return ts.findAncestor(node, isPart) ?? sf;
}

/** Is what `d`, placed in the source as written, is about `any` there? */
export function isUntypedAsWritten(d: ts.Diagnostic, checker: ts.TypeChecker): boolean {
  const { file: sf, start } = d;
  if (!sf || start === undefined) return false;
  const node = widestNodeAt(sf, start, start + (d.length ?? 0));
  return (
    subjectsOf(node).some((subject) => holdsAny(subject, checker)) &&
    !isArgumentOfMacro(node, sf, checker)
  );
}

/** The expressions an error at `node` can be about: itself, or what it is given or read from. */
function subjectsOf(node: ts.Node): readonly ts.Node[] {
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

/** Does an expression in `node` have a type made with `any`? The blocks of functions aside. */
function holdsAny(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isTypeNode(node) || ts.isBlock(node)) return false;
  if (ts.isStatement(node) || ts.isSourceFile(node)) return false;
  if (ts.isExpression(node) || ts.isBindingName(node)) {
    const type = checker.getTypeAtLocation(node);
    // Of the function of a call, what the call gives counts, not its signature.
    if (isCallee(node) ? type.flags & ts.TypeFlags.Any : isMadeWithAny(type, checker)) return true;
  }
  return ts.forEachChild(node, (child) => holdsAny(child, checker) || undefined) ?? false;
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

/** `any`, or a type inferred with `any` in it: `{ url: any }`, `any[]`, `() => any`. */
function isMadeWithAny(type: ts.Type, checker: ts.TypeChecker, depth = 3): boolean {
  if (type.flags & ts.TypeFlags.Any) return true;
  if (depth === 0) return false;
  const inner = (t: ts.Type): boolean => isMadeWithAny(t, checker, depth - 1);
  if (type.isUnionOrIntersection()) return type.types.some(inner);
  const { objectFlags } = type as ts.ObjectType;
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  if (objectFlags & ts.ObjectFlags.Reference) {
    return checker.getTypeArguments(type as ts.TypeReference).some(inner);
  }
  // Not a declared type: its own `any` is one the expansion has too.
  if (!(objectFlags & ts.ObjectFlags.Anonymous)) return false;
  return (
    type.getCallSignatures().some((s) => inner(s.getReturnType())) ||
    type.getProperties().some((p) => inner(checker.getTypeOfSymbol(p)))
  );
}

/**
 * Is `node` in an argument of a macro other than `match`? What the macro makes
 * of its arguments need not type-check the way they do as written.
 */
function isArgumentOfMacro(node: ts.Node, sf: ts.SourceFile, checker: ts.TypeChecker): boolean {
  for (let n = node; n.parent; n = n.parent) {
    const call = n.parent;
    if (!ts.isCallExpression(call) || call.expression === n) continue;
    const callee = ts.isPropertyAccessExpression(call.expression)
      ? call.expression.name
      : call.expression;
    if (!ts.isIdentifier(callee)) continue;
    const symbol = checker.getSymbolAtLocation(callee);
    const macro = symbol && resolveSymbolToMacro(checker, sf, symbol, callee.text, "expression");
    if (macro && !(macro.name === "match" && macro.module === "@typesugar/std")) return true;
  }
  return false;
}
