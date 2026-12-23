/**
 * What can change a value a fact talks about (BUILD-TIME ONLY).
 *
 * A proven condition loses its runtime check, so a fact may be used only where
 * it still holds. Every question here errs towards "it can change": a wrong
 * "yes" costs a runtime check, a wrong "no" removes one that can fail.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";
import type { ValueType } from "./type-facts.js";

const PRIMITIVE =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Null;

/** Is every value of `type` a primitive, so that nothing can change it in place? */
export function isImmutablePrimitive(type: ts.Type): boolean {
  if (type.flags & PRIMITIVE) return true;
  if (type.isUnion()) return type.types.every(isImmutablePrimitive);
  // Refined<number, B> = number & { [brand] }: primitive if a member is.
  if (type.isIntersection()) return type.types.some((t) => (t.flags & PRIMITIVE) !== 0);
  return false;
}

/**
 * May a variable of `type` hold `undefined`? Asked of the checker, so it is
 * true of every type in a program without `strictNullChecks`.
 */
export function canBeNullish(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker.isTypeAssignableTo(checker.getUndefinedType(), type);
}

/** Does the body declare the parameter's name again (`var x`)? */
export function isRedeclared(checker: ts.TypeChecker, param: ts.ParameterDeclaration): boolean {
  if (isSyntheticNode(param)) return true;
  const declarations = checker.getSymbolAtLocation(param.name)?.declarations;
  return declarations === undefined || declarations.length !== 1;
}

/**
 * The type of property `name` of a frozen value of `type`, if freezing the
 * value fixes it; undefined if it can still change:
 *
 * - it holds an object (`r.start.setTime(0)` on a frozen `{ start: Date }`);
 * - it is a getter, an `accessor` field (which is stored privately), or a
 *   standard class's property (`Map`'s `size`), which reads state that freezing does not touch. An array's or a string's own
 *   `length` is the exception.
 */
export function fixedPropertyType(
  program: ts.Program,
  type: ts.Type,
  name: string,
  location: ts.Node
): ts.Type | undefined {
  const checker = program.getTypeChecker();
  const property = checker.getPropertyOfType(type, name);
  if (!property) return undefined;
  const isStored = (property.declarations ?? []).every(
    (d) =>
      !ts.isGetAccessorDeclaration(d) &&
      !ts.isAutoAccessorPropertyDeclaration(d) &&
      (!program.isSourceFileDefaultLibrary(d.getSourceFile()) ||
        (name === "length" && hasStoredLength(checker, type)))
  );
  const held = checker.getTypeOfSymbolAtLocation(property, location);
  return isStored && isImmutablePrimitive(held) ? held : undefined;
}

/** Is `type` an array, a tuple or a string? */
function hasStoredLength(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.some((t) => hasStoredLength(checker, t));
  return (
    (type.flags & ts.TypeFlags.StringLike) !== 0 ||
    checker.isArrayType(type) ||
    checker.isTupleType(type)
  );
}

/** What the prover's order and sum rules may take a value of `type` for. */
export function valueTypeOf(type: ts.Type): ValueType {
  const all = (flags: ts.TypeFlags, t: ts.Type = type): boolean =>
    (t.flags & flags) !== 0 ||
    (t.isUnion() && t.types.every((member) => all(flags, member))) ||
    (t.isIntersection() && t.types.some((member) => all(flags, member)));
  if (all(ts.TypeFlags.NumberLike)) return "number";
  return all(ts.TypeFlags.BigIntLike) ? "bigint" : "other";
}
