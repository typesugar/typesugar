/**
 * What can change a value a fact talks about (BUILD-TIME ONLY).
 *
 * A proven condition loses its runtime check, so a fact may be used only where
 * it still holds. Every question here errs towards "it can change": a wrong
 * "yes" costs a runtime check, a wrong "no" removes one that can fail.
 */

import * as ts from "typescript";
import { assignmentTargets, declaringFiles, isSyntheticNode } from "@typesugar/core";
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
 * The variables `roots` may assign, by name (nested functions included; a name
 * they declare for themselves counts too, which can only lose a fact).
 * Undefined when anything may be assigned: a direct `eval`, or a use of
 * `arguments`, whose elements are the parameters themselves in sloppy mode.
 */
export function namesAssignedIn(roots: Iterable<ts.Node>): ReadonlySet<string> | undefined {
  const names = new Set<string>();
  let anything = false;
  const visit = (node: ts.Node): void => {
    for (const target of assignmentTargets(node)) {
      if (ts.isIdentifier(target)) names.add(target.text);
      // `o.p = v` assigns no variable.
      else if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) {
        anything = true;
      }
    }
    if (ts.isIdentifier(node) && (node.text === "eval" || node.text === "arguments")) {
      anything = true;
    }
    ts.forEachChild(node, visit);
  };
  for (const root of roots) visit(root);
  return anything ? undefined : names;
}

/** Is property `name` of `type` a plain field, not a getter or an `accessor` field? */
export function isField(type: ts.Type, name: string): boolean {
  const declarations = type.getProperty(name)?.declarations;
  return (
    declarations !== undefined &&
    !declarations.some(
      (d) => ts.isGetAccessorDeclaration(d) || ts.isAutoAccessorPropertyDeclaration(d)
    )
  );
}

/**
 * The type of property `name` of a frozen value of `type`, if freezing the
 * value fixes it; undefined if it can still change:
 *
 * - it holds an object (`r.start.setTime(0)` on a frozen `{ start: Date }`);
 * - it is a getter, an `accessor` field (which is stored privately), or a
 *   standard class's property (`Map`'s `size`), which reads state that
 *   freezing does not touch. An array's or a string's own `length` is the
 *   exception.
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
  const isStored =
    isField(type, name) &&
    ((name === "length" && hasStoredLength(checker, type)) ||
      !declaringFiles(property).some((f) => program.isSourceFileDefaultLibrary(f)));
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
