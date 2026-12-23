/**
 * What kind of value an expression has, as far as facts care (BUILD-TIME ONLY).
 *
 * The prover's rules are about numbers, and hold for strings compared with
 * strings. A comparison that mixes the two coerces, and "10" < "9" while
 * 10 > 9, so every operand of a fact or a goal needs a kind.
 */

import * as ts from "typescript";
import { canBeNullish } from "./stability.js";

/** `other`: an object, a bigint, a value that may be undefined, or not known. */
export type Kind = "number" | "string" | "boolean" | "nullish" | "other";

const KINDS: ReadonlyArray<readonly [Kind, ts.TypeFlags]> = [
  ["number", ts.TypeFlags.NumberLike],
  ["string", ts.TypeFlags.StringLike],
  ["boolean", ts.TypeFlags.BooleanLike],
  ["nullish", ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void],
];

/** Every member of a union, or a member of an intersection (`number & { brand }`). */
function hasFlags(type: ts.Type, flags: ts.TypeFlags): boolean {
  if (type.flags & flags) return true;
  if (type.isUnion()) return type.types.every((t) => hasFlags(t, flags));
  return type.isIntersection() && type.types.some((t) => hasFlags(t, flags));
}

export function kindOf(checker: ts.TypeChecker, type: ts.Type): Kind {
  const kind = KINDS.find(([, flags]) => hasFlags(type, flags))?.[0] ?? "other";
  // Without strictNullChecks a `number` may be undefined, and there is no telling.
  return kind !== "nullish" && kind !== "other" && canBeNullish(checker, type) ? "other" : kind;
}

const PRIMITIVE =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Null;

/**
 * Is every value of `type` a primitive, so that using it as an operand runs no
 * code? Not `void`: a `() => void` may return an object.
 */
export function isPrimitive(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every(isPrimitive);
  return hasFlags(type, PRIMITIVE);
}

/** `(x)`, `x!`, `x as T`, `<T>x`, `x satisfies T`: the expression that runs. */
export function unwrap(node: ts.Expression): ts.Expression {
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

/** Is `type` an array, a tuple or a string, which can be iterated without running code? */
export function isArrayOrString(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.isUnion()) return type.types.every((t) => isArrayOrString(checker, t));
  if (hasFlags(type, ts.TypeFlags.StringLike)) return true;
  if (type.isIntersection()) return type.types.some((t) => isArrayOrString(checker, t));
  return checker.isArrayType(type) || checker.isTupleType(type);
}
