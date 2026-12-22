/**
 * How a call's arguments line up with a function's `= implicit()` parameters.
 * Apart from implicits.ts (the macro), which resolves instances, so that code
 * the resolver depends on can ask.
 */

import * as ts from "typescript";
import { isSyntheticNode, type MacroContext } from "@typesugar/core";

/**
 * Check if an initializer expression is a call to `implicit()`.
 */
export function isImplicitDefault(init: ts.Expression | undefined): boolean {
  if (!init || !ts.isCallExpression(init)) return false;
  const expr = init.expression;
  return ts.isIdentifier(expr) && expr.text === "implicit";
}

/**
 * The parameters a call's arguments line up with: the declared parameters
 * without a leading `this` parameter, which is a type annotation and takes no
 * argument (`function f(this: T, x: A)` is called as `f(x)`).
 */
export function valueParameters(decl: ts.SignatureDeclaration): readonly ts.ParameterDeclaration[] {
  const first = decl.parameters[0];
  return first && ts.isIdentifier(first.name) && first.name.escapedText === "this"
    ? decl.parameters.slice(1)
    : decl.parameters;
}

/**
 * For `f.call(thisArg, ...args)`, the declaration of `f` when it has
 * `= implicit()` parameters. The checker resolves such a call to
 * `Function.prototype.call`, whose declaration has none, so without this
 * the implicits stay unfilled and are `undefined` at run time. Only an `f`
 * with one call signature, called through the standard library's `call` (not
 * an object's own `call` method), and with no spread arguments. Throws where
 * the checker does.
 */
export function implicitCallTarget(
  { typeChecker, program }: Pick<MacroContext, "typeChecker" | "program">,
  callExpr: ts.CallExpression
): ts.SignatureDeclaration | undefined {
  const callee = callExpr.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "call") return undefined;
  if (isSyntheticNode(callee) || callExpr.arguments.some(ts.isSpreadElement)) return undefined;
  const signatures = typeChecker.getTypeAtLocation(callee.expression).getCallSignatures();
  if (signatures.length !== 1) return undefined;
  const target = signatures[0].getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!target?.parameters?.some((p) => isImplicitDefault(p.initializer))) return undefined;
  const call = typeChecker.getSymbolAtLocation(callee.name)?.declarations?.[0];
  if (!call || !program.isSourceFileDefaultLibrary(call.getSourceFile())) return undefined;
  return target;
}

/**
 * The name `call` calls, when the call leaves an `= implicit()` parameter
 * unfilled (`sortWith(items)`): the transformer adds the argument at the call,
 * so a copy of the call would run `implicit()`.
 */
export function unfilledImplicitCallee(
  host: Pick<MacroContext, "typeChecker" | "program">,
  call: ts.CallExpression
): string | undefined {
  const checker = host.typeChecker;
  const through = implicitCallTarget(host, call);
  const decl =
    through ??
    (checker.getResolvedSignature(call)?.getDeclaration() as ts.SignatureDeclaration | undefined);
  if (!decl?.parameters) return undefined;
  const filled = filledArgumentCount(checker, call);
  // `f.call(thisArg, x)` fills f's first parameter with its second argument.
  const missing = valueParameters(decl).slice(through ? Math.max(filled - 1, 0) : filled);
  if (!missing.some((p) => isImplicitDefault(p.initializer))) return undefined;
  const callee = through
    ? (call.expression as ts.PropertyAccessExpression).expression
    : call.expression;
  return ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : "a call";
}

/**
 * How many leading parameters `call`'s arguments are sure to fill. A spread
 * argument (`f(...args)`) fills as many as its tuple type's required
 * elements, not one: TypeScript only accepts a spread into non-rest
 * parameters when it is a tuple. A spread of anything else (an array into a
 * rest parameter) ends the count, so later parameters count as unfilled: the
 * cautious answer, which keeps dictionary passing.
 */
function filledArgumentCount(checker: ts.TypeChecker, call: ts.CallExpression): number {
  let count = 0;
  for (const arg of call.arguments) {
    if (!ts.isSpreadElement(arg)) {
      count++;
      continue;
    }
    const type = checker.getTypeAtLocation(arg.expression);
    if (!checker.isTupleType(type)) return count;
    const tuple = (type as ts.TypeReference).target as ts.TupleType;
    count += tuple.minLength;
    if (tuple.hasRestElement || tuple.minLength < tuple.fixedLength) return count;
  }
  return count;
}
