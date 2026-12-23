/**
 * What macros ask of a type or a symbol that TypeScript's public API has no
 * question for. Every read of a checker internal goes through here, so that
 * there is one list of what a checker other than TypeScript 6's own has to
 * answer (PEP-072). Internals of the syntax tree, of `ts.Program` and of the
 * emitter (its resolver, in the transformer's `keep-imports.ts`) are not in it.
 */

import * as ts from "typescript";

const intrinsicNameOf = (type: ts.Type): string | undefined =>
  (type as { intrinsicName?: string }).intrinsicName;

/**
 * Is `type` the `any` the checker gives where it could not resolve one (a name
 * that isn't in scope, a macro's own node), and not one that was written?
 */
export function isErrorType(type: ts.Type): boolean {
  if (!(type.flags & ts.TypeFlags.Any)) return false;
  const name = intrinsicNameOf(type);
  return name !== undefined && name !== "any";
}

/** The value of the type `true` or `false`; undefined for any other type, `boolean` too. */
export function booleanLiteralValue(type: ts.Type): boolean | undefined {
  return type.flags & ts.TypeFlags.BooleanLiteral ? intrinsicNameOf(type) === "true" : undefined;
}

/**
 * Is `type` the `undefined` a short-circuited optional chain gives until the
 * chain ends? The checker keeps it apart from the one that is declared.
 */
export function isShortCircuitUndefined(checker: ts.TypeChecker, type: ts.Type): boolean {
  return isOtherUndefined(checker, type, "optional");
}

/**
 * Is `type` the `undefined` that stands for "absent" in the type of an optional
 * property or tuple element under `exactOptionalPropertyTypes`? The checker
 * keeps it apart from the one that is declared.
 */
export function isMissingMarker(checker: ts.TypeChecker, type: ts.Type): boolean {
  return isOtherUndefined(checker, type, "missing");
}

function isOtherUndefined(checker: ts.TypeChecker, type: ts.Type, which: string): boolean {
  if (!(type.flags & ts.TypeFlags.Undefined)) return false;
  const { debugIntrinsicName: name } = type as { debugIntrinsicName?: string };
  // Without the name, any other `undefined` than the declared one counts.
  return name !== undefined ? name === which : type !== checker.getUndefinedType();
}

/**
 * Is `property` readonly because the checker computed it so: a member of a
 * mapped, union, intersected or spread type, of a tuple or of an `as const` value? Its
 * declaration, if it has one, need not say so. False for a property that isn't
 * computed, whatever its declaration says.
 */
export function isComputedReadonly(property: ts.Symbol): boolean {
  const CHECK_FLAGS_READONLY = 1 << 3;
  if (!(property.flags & ts.SymbolFlags.Transient)) return false;
  const { links } = property as { links?: { checkFlags?: number } };
  return ((links?.checkFlags ?? 0) & CHECK_FLAGS_READONLY) !== 0;
}

/** What `K` ranges over in the mapped type `{ [K in …]: … }`; undefined for any other type. */
export function mappedTypeConstraint(type: ts.Type): ts.Type | undefined {
  if (!isMappedType(type)) return undefined;
  // The checker stores it when it resolves the members.
  type.getProperties();
  return (type as { constraintType?: ts.Type }).constraintType;
}

/**
 * `keyof type` for a mapped type, with its `as` clause applied; undefined for any
 * other type. A checker that can't say gives what `K` ranges over.
 */
export function mappedTypeKeys(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  if (!isMappedType(type)) return undefined;
  const internal = checker as { getIndexType?(type: ts.Type): ts.Type };
  return internal.getIndexType ? internal.getIndexType(type) : mappedTypeConstraint(type);
}

const isMappedType = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.Object) !== 0 &&
  ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0;

/** `element[]`; undefined when the checker can't make one. */
export function arrayTypeOf(checker: ts.TypeChecker, element: ts.Type): ts.Type | undefined {
  return (checker as { createArrayType?(element: ts.Type): ts.Type }).createArrayType?.(element);
}

/**
 * The symbol a name stands for in a node the checker printed (`typeToTypeNode`
 * and its like): the declaration it means, whatever that name means where the
 * node goes. Undefined for a name the checker didn't print.
 */
export function symbolOfPrintedName(name: ts.Identifier): ts.Symbol | undefined {
  return (name as { symbol?: ts.Symbol }).symbol;
}
