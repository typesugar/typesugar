/**
 * How a call's arguments line up with a function's `= implicit()` parameters.
 * Apart from implicits.ts (the macro), which resolves instances, so that code
 * the resolver depends on can ask.
 */

import * as ts from "typescript";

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
 * The name `call` calls, when the call leaves an `= implicit()` parameter
 * unfilled (`sortWith(items)`): the transformer adds the argument at the call,
 * so a copy of the call would run `implicit()`.
 */
export function unfilledImplicitCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression
): string | undefined {
  const decl = checker.getResolvedSignature(call)?.getDeclaration() as
    | ts.SignatureDeclaration
    | undefined;
  if (!decl?.parameters) return undefined;
  const missing = valueParameters(decl).slice(filledArgumentCount(checker, call));
  if (!missing.some((p) => isImplicitDefault(p.initializer))) return undefined;
  const callee = call.expression;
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
