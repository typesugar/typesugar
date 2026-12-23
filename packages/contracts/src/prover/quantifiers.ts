/**
 * Calls of `forall`, `exists` and `range`, as written (PEP-069 Wave 5,
 * BUILD-TIME ONLY).
 *
 * They are found by the declaration the callee resolves to, so a renamed or
 * namespace import and a re-export count, and another function of the name does
 * not. What each does at run time is in `runtime/quantifiers.ts`.
 */

import * as ts from "typescript";
import { declaredExportOf } from "@typesugar/core";
import { hasFlags, isPrimitive, unwrap } from "./values.js";

const CONTRACTS = "@typesugar/contracts";

/** The function of this package that `callee` names. */
function ours(checker: ts.TypeChecker, callee: ts.Expression): string | undefined {
  const target = declaredExportOf(checker, unwrap(callee));
  return target?.module === CONTRACTS ? target.name : undefined;
}

export function quantifierNamed(
  checker: ts.TypeChecker,
  callee: ts.Expression
): "forall" | "exists" | undefined {
  const name = ours(checker, callee);
  return name === "forall" || name === "exists" ? name : undefined;
}

/** `forall(xs, (x, i) => body)`. */
export interface QuantifierCall {
  readonly kind: "forall" | "exists";
  /** What it goes over: an array, or a call of `range`. */
  readonly over: ts.Expression;
  /** The names its predicate gives an element and its index. */
  readonly parameters: readonly ts.Identifier[];
  readonly body: ts.Expression;
}

/**
 * `node` as a quantifier whose predicate is written in the call and only
 * returns an expression. Any other predicate says nothing the prover can read.
 */
export function quantifierCall(
  checker: ts.TypeChecker,
  node: ts.Expression
): QuantifierCall | undefined {
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node) || node.arguments.length !== 2) {
    return undefined;
  }
  const kind = quantifierNamed(checker, node.expression);
  const [over, given] = node.arguments;
  if (!kind || ts.isSpreadElement(over) || ts.isSpreadElement(given)) return undefined;
  const predicate = unwrap(given);
  if (!ts.isArrowFunction(predicate) && !ts.isFunctionExpression(predicate)) return undefined;
  if (predicate.asteriskToken || ts.getModifiers(predicate)?.length) return undefined;
  const parameters = predicate.parameters.flatMap((p) =>
    ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken ? [p.name] : []
  );
  if (parameters.length < predicate.parameters.length || parameters.length > 2) return undefined;
  const body = returnedBy(predicate.body);
  return body && { kind, over, parameters, body };
}

function returnedBy(body: ts.ConciseBody): ts.Expression | undefined {
  if (!ts.isBlock(body)) return body;
  const [only, ...others] = body.statements;
  return only && ts.isReturnStatement(only) && others.length === 0 ? only.expression : undefined;
}

/** The bounds of a call of `range`. */
export function rangeCall(
  checker: ts.TypeChecker,
  node: ts.Expression
): readonly [ts.Expression, ts.Expression] | undefined {
  if (!ts.isCallExpression(node) || ts.isOptionalChain(node)) return undefined;
  const [from, to, ...others] = node.arguments;
  return to && others.length === 0 && ours(checker, node.expression) === "range"
    ? [from, to]
    : undefined;
}

/**
 * The type of an element of `type` when it is an array or a tuple, or one that
 * a type adds properties to (`Vec<T, 3>`). Not a class of the user's that extends
 * an array, whose own members may do anything.
 */
export function elementTypeOf(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  return isPlainArray(checker, type)
    ? checker.getIndexTypeOfType(type, ts.IndexKind.Number)
    : undefined;
}

function isPlainArray(checker: ts.TypeChecker, type: ts.Type): boolean {
  const isArray = (t: ts.Type): boolean => checker.isArrayType(t) || checker.isTupleType(t);
  if (isArray(type)) return true;
  const array = type.isIntersection() ? type.types.find(isArray) : undefined;
  if (!array) return false;
  // By escapedName: `getPropertyOfType` doesn't find a symbol's (`[Symbol.iterator]`).
  const own = new Set(checker.getPropertiesOfType(array).map((p) => p.escapedName));
  // `T & number[]` and `Readonly<T> & number[]`, with a type parameter, may be of a class.
  const isKnown = (t: ts.Type): boolean =>
    (t.flags & ts.TypeFlags.Object) !== 0 &&
    ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) === 0;
  // `{ get 0(): number }` is an element too.
  const isAdded = ({ escapedName }: ts.Symbol): boolean =>
    escapedName === "length" || !(own.has(escapedName) || isIndex(String(escapedName)));
  const onlyAdds = (t: ts.Type): boolean =>
    isKnown(t) && checker.getPropertiesOfType(t).every(isAdded);
  return (type as ts.IntersectionType).types.every((t) => t === array || onlyAdds(t));
}

const isIndex = (name: string): boolean => String(Number(name)) === name;

/** Is `type` an array, a tuple or a string, whose elements are read without running code? */
export function isArrayOrString(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every((t) => isArrayOrString(checker, t));
  return hasFlags(type, ts.TypeFlags.StringLike) || elementTypeOf(checker, type) !== undefined;
}

/**
 * Does the predicate's parameter have the type its values have? An element that
 * is `any` may be given to `(x: number) => ...`. Every use of a primitive is as
 * harmless as another's.
 */
export function takesElement(
  checker: ts.TypeChecker,
  parameter: ts.Identifier | undefined,
  elementType: ts.Type
): boolean {
  return (
    !parameter || isPrimitive(elementType) || checker.getTypeAtLocation(parameter) === elementType
  );
}
