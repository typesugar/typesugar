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
import { resolveSymbolToMacro } from "@typesugar/transformer-core";
import { isCallee, subjectsOf, widestNodeAt } from "./tree-places.js";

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
    const [callee, on] = ts.isPropertyAccessExpression(call.expression)
      ? [call.expression.name, call.expression.expression]
      : [call.expression];
    if (!ts.isIdentifier(callee)) continue;
    const symbol = checker.getSymbolAtLocation(callee);
    const macro =
      symbol && resolveSymbolToMacro(checker, sf, symbol, callee.text, "expression", on);
    if (macro && !(macro.name === "match" && macro.module === "@typesugar/std")) return true;
  }
  return false;
}
