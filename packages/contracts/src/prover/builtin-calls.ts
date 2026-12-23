/**
 * Built-in calls that run no code but their own (BUILD-TIME ONLY).
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import { listedBuiltin } from "../parser/pure-builtins.js";
import { isPrimitive, unwrap } from "./values.js";
import { variableOf } from "./variables.js";

/** Is `symbol` declared by TypeScript's lib files only? */
export function isLibSymbol(program: ts.Program, symbol: ts.Symbol): boolean {
  const declarations = symbol.declarations ?? [];
  return (
    declarations.length > 0 &&
    declarations.every((d) => program.isSourceFileDefaultLibrary(d.getSourceFile()))
  );
}

/**
 * Does `call` call one of the built-ins a condition may call, and nothing else?
 *
 * Its declaration alone does not say so. `m.get("a")` on a `Map` may run a
 * subclass's `get`, and `f(x)` with `f: typeof isNaN` whatever `f` holds. So it
 * must be a global function (`isNaN`), a member of a global object
 * (`Math.max`) or a method of a primitive (`s.trim()`), which have no others.
 *
 * What it does with its arguments is the caller's to check: given primitives
 * only, there is no callback to run, no object to convert and no regular
 * expression to move.
 */
export function callsBuiltin(program: ts.Program, call: ts.CallExpression): boolean {
  if (isSyntheticNode(call) || ts.isOptionalChain(call)) return false;
  const checker = program.getTypeChecker();
  const isGlobal = (e: ts.Expression): boolean => {
    const symbol = ts.isIdentifier(e) ? variableOf(checker, e) : undefined;
    return symbol !== undefined && isLibSymbol(program, symbol);
  };
  const callee = unwrap(call.expression);
  if (ts.isPropertyAccessExpression(callee)) {
    const receiver = unwrap(callee.expression);
    if (!isGlobal(receiver) && !isPrimitive(checker.getTypeAtLocation(receiver))) return false;
  } else if (!isGlobal(callee)) {
    return false;
  }
  const declaration = checker.getResolvedSignature(call)?.declaration;
  return (
    declaration !== undefined &&
    !ts.isJSDocSignature(declaration) &&
    program.isSourceFileDefaultLibrary(declaration.getSourceFile()) &&
    listedBuiltin(declaration) !== undefined
  );
}
