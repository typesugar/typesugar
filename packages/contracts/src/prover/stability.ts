/**
 * What can change a value a fact talks about (BUILD-TIME ONLY).
 *
 * A proven condition loses its runtime check, so a fact may be used only where
 * it still holds. Every question here errs towards "it can change": a wrong
 * "yes" costs a runtime check, a wrong "no" removes one that can fail.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

const PRIMITIVE =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike;

/** Is every value of `type` a primitive, so that nothing can change it in place? */
export function isImmutablePrimitive(type: ts.Type): boolean {
  if (type.flags & PRIMITIVE) return true;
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
