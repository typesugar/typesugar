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
 * Is `type` a mapped type whose keys are known only when a type parameter is
 * (`Partial<T>`, or an `as` clause that uses `T`)?
 */
export function hasUnknownKeys(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (!isMappedType(type)) return false;
  const { getIndexType } = checker as { getIndexType?(type: ts.Type): ts.Type };
  if (getIndexType) return isInstantiable(getIndexType(type));
  // TypeScript 7 has no `keyof type` to give. Its `as` clause is as written, for any key.
  const { nameType, typeParameter: key } = type as { nameType?: ts.Type; typeParameter?: ts.Type };
  const over = mappedTypeConstraint(type);
  return (!!over && isInstantiable(over)) || (!!nameType && usesParameter(checker, nameType, key));
}

/** Is `type` known only when a type parameter is: `T`, `keyof T`, or a type made with one? */
export function isInstantiable(type: ts.Type): boolean {
  return (
    (type.flags & (ts.TypeFlags.InstantiableNonPrimitive | ts.TypeFlags.Index)) !== 0 ||
    (type.isUnionOrIntersection() && type.types.some(isInstantiable)) ||
    ((type.flags & ts.TypeFlags.TemplateLiteral) !== 0 &&
      (type as ts.TemplateLiteralType).types.some(isInstantiable)) ||
    ((type.flags & ts.TypeFlags.StringMapping) !== 0 &&
      isInstantiable((type as ts.StringMappingType).type))
  );
}

/** Does `type` use a type parameter other than `except` and what it infers itself? */
function usesParameter(
  checker: ts.TypeChecker,
  type: ts.Type,
  except: ts.Type | undefined
): boolean {
  const seen = new Set<ts.Type>();
  const uses = (type: ts.Type | undefined): boolean => {
    if (!type || type === except || seen.has(type)) return false;
    seen.add(type);
    const { flags } = type;
    if (flags & ts.TypeFlags.TypeParameter) {
      return !type.symbol?.declarations?.some((d) => ts.isInferTypeNode(d.parent));
    }
    if (type.isUnionOrIntersection()) return type.types.some(uses);
    if (flags & ts.TypeFlags.TemplateLiteral)
      return (type as ts.TemplateLiteralType).types.some(uses);
    if (flags & ts.TypeFlags.StringMapping) return uses((type as ts.StringMappingType).type);
    if (flags & ts.TypeFlags.Index) return uses((type as ts.IndexType).type);
    if (flags & ts.TypeFlags.IndexedAccess) {
      const { objectType, indexType } = type as ts.IndexedAccessType;
      return uses(objectType) || uses(indexType);
    }
    if (flags & ts.TypeFlags.Conditional) {
      const { checkType, extendsType, resolvedTrueType, resolvedFalseType } =
        type as ts.ConditionalType;
      return [checkType, extendsType, resolvedTrueType, resolvedFalseType].some(uses);
    }
    const { objectFlags = 0 } = type as ts.ObjectType;
    if (objectFlags & ts.ObjectFlags.Reference) {
      return checker.getTypeArguments(type as ts.TypeReference).some(uses);
    }
    if (!(objectFlags & ts.ObjectFlags.Anonymous)) return false;
    return type.getProperties().some((property) => uses(checker.getTypeOfSymbol(property)));
  };
  return uses(type);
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
  const { [PRINTED]: find, symbol } = name as PrintedName;
  return find ? find() : symbol;
}

/**
 * For a checker that has to look for that symbol: `find` is called when something asks.
 * (TypeScript's printer reads `symbol` on every name it writes, so it can't be a getter.)
 */
export function setSymbolOfPrintedName(
  name: ts.Identifier,
  find: () => ts.Symbol | undefined
): void {
  (name as PrintedName)[PRINTED] = find;
}

/** The same in each copy of this package. */
const PRINTED: unique symbol = Symbol.for("typesugar.symbolOfPrintedName") as never;
type PrintedName = ts.Identifier & {
  symbol?: ts.Symbol;
  [PRINTED]?: () => ts.Symbol | undefined;
};
