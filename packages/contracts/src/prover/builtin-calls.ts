/**
 * Built-in calls that run no code but their own (BUILD-TIME ONLY).
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import { listedBuiltin } from "../parser/pure-builtins.js";
import { isPrimitive, kindOf, unwrap } from "./values.js";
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

/**
 * What the built-in `name` returns, when it is one {@link callsBuiltin} allows:
 * a global function, a member of the global object `owner` (`Math`), or, with
 * `owner: "a string"`, a method of a string. Undefined when it is not, or when
 * its overloads return different kinds of value.
 *
 * For a condition with no place in the program to ask the checker about: the
 * caller knows that the names denote the globals.
 */
export function returnTypeOfBuiltin(
  program: ts.Program,
  owner: string | undefined,
  name: string
): ts.Type | undefined {
  const checker = program.getTypeChecker();
  const global = (n: string): ts.Symbol | undefined => {
    const symbol = checker.resolveName(n, undefined, ts.SymbolFlags.Value, false);
    return symbol && isLibSymbol(program, symbol) ? symbol : undefined;
  };
  let called: ts.Symbol | undefined;
  if (owner === undefined) {
    called = global(name);
  } else {
    const object = owner === A_STRING ? undefined : global(owner);
    const type =
      owner === A_STRING
        ? checker.getApparentType(checker.getStringType())
        : object && checker.getTypeOfSymbol(object);
    called = type && checker.getPropertyOfType(type, name);
  }
  if (!called || !isLibSymbol(program, called)) return undefined;
  const signatures = checker.getTypeOfSymbol(called).getCallSignatures();
  if (
    !signatures.every(({ declaration }) => {
      return declaration && !ts.isJSDocSignature(declaration) && listedBuiltin(declaration);
    })
  ) {
    return undefined;
  }
  const [type, ...others] = signatures.map((s) => checker.getReturnTypeOfSignature(s));
  return type && others.every((t) => kindOf(checker, t) === kindOf(checker, type))
    ? type
    : undefined;
}

/** The `owner` of a string's methods; no global has a name like it. */
export const A_STRING = "a string";
