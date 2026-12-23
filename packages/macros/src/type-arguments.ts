/**
 * The type arguments of a typeclass: reading them from a type, and deciding
 * whether an instance's are the ones a call asks for. Types are compared
 * through the checker, never by name (CLAUDE.md "Deciding what a type is").
 */

import * as ts from "typescript";
import type { TypeclassRef } from "./typeclass-identity.js";

/**
 * The types a typeclass is applied to in `type` (`number` in `Show<number>`,
 * `A[]` in `ShowList<A>` for `type ShowList<A> = Show<A[]>`). None when the
 * checker has no such type (`Show` is imported from a module the host can't
 * resolve).
 */
export function typeclassArguments(
  checker: ts.TypeChecker,
  type: ts.Type,
  typeclass: TypeclassRef
): readonly ts.Type[] {
  if (type.aliasSymbol && type.aliasSymbol === typeclass.symbol) {
    return type.aliasTypeArguments ?? [];
  }
  return typeclass.symbol && type.symbol === typeclass.symbol && isTypeReference(type)
    ? checker.getTypeArguments(type).slice(0, type.target.typeParameters?.length)
    : [];
}

/** Is `type` an instantiation of a generic interface, class, array or tuple? */
export function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

/**
 * Whether two typeclass arguments are the same type.
 * By identity, not assignability: the checker interns primitives, unions and
 * instantiations of one generic, so the same type is the same object. Type
 * references (`Array<T>`) and unions are compared member by member, in case
 * the checker built an equal one twice. Assignability both ways would equate
 * an enum with `number` and two interfaces of one shape (`Point`, `Vec2`),
 * passing one type's instance where another's was asked for. It is what two
 * types written out (`{ s: string }`, `(n: number) => string`) are compared
 * by: they have no declaration in common.
 */
export function sameTypeArgument(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  depth = 0
): boolean {
  if (a === b) return true;
  if (depth > 8) return false;
  if (a.isUnion() && b.isUnion()) {
    return (
      a.types.length === b.types.length &&
      a.types.every((m) => b.types.some((n) => sameTypeArgument(checker, m, n, depth + 1)))
    );
  }
  if (isTypeReference(a) && isTypeReference(b)) {
    if (a.target !== b.target) return false;
    const xa = checker.getTypeArguments(a);
    const xb = checker.getTypeArguments(b);
    return (
      xa.length === xb.length && xa.every((t, i) => sameTypeArgument(checker, t, xb[i], depth + 1))
    );
  }
  if (!isWrittenOut(a) || !isWrittenOut(b)) return false;
  if (a.aliasSymbol && b.aliasSymbol && a.aliasSymbol !== b.aliasSymbol) return false;
  return checker.isTypeAssignableTo(a, b) && checker.isTypeAssignableTo(b, a);
}

/** An object or function type with no declared name. */
function isWrittenOut({ symbol }: ts.Type): boolean {
  const { TypeLiteral, ObjectLiteral, Function, Method } = ts.SymbolFlags;
  return ((symbol?.flags ?? 0) & (TypeLiteral | ObjectLiteral | Function | Method)) !== 0;
}

/** Does `type` have a type with one of `flags` in it (`any` in `any[]`)? */
export function mentions(
  checker: ts.TypeChecker,
  type: ts.Type,
  flags: ts.TypeFlags,
  depth = 0
): boolean {
  if (type.flags & flags) return true;
  if (depth > 5) return false;
  const parts = type.isUnionOrIntersection()
    ? type.types
    : isTypeReference(type)
      ? checker.getTypeArguments(type)
      : [];
  return parts.some((part) => mentions(checker, part, flags, depth + 1));
}

/** Does `type` depend on a type parameter? No instance is declared for such a type. */
export function mentionsTypeParameter(checker: ts.TypeChecker, type: ts.Type): boolean {
  return mentions(checker, type, ts.TypeFlags.Instantiable);
}

/** The generic declarations a {@link matchTypeParameters} walk is inside. */
type Inside = ReadonlySet<ts.Symbol>;

/**
 * Walk `declared` and `actual` in step (`{ v: A }` and `{ v: number }`), and
 * report each type parameter `declared` has with the type in its place in
 * `actual`, or without one where `actual` has none. `taken` is true for what
 * goes in: a parameter's type.
 */
export function matchTypeParameters(
  checker: ts.TypeChecker,
  declared: ts.Type,
  actual: ts.Type | undefined,
  report: (parameter: ts.Type, actual: ts.Type | undefined, taken: boolean) => void,
  taken = false,
  depth = 0,
  inside: Inside = new Set()
): void {
  if (declared === actual || depth > 5) return;
  if (declared.flags & ts.TypeFlags.TypeParameter) return report(declared, actual, taken);
  if (hasNoTypeParameters(declared)) return;
  // A type that holds itself (`then<C>(…): Q<A, C>` in `Q<A, B>`) has the same
  // members again, and one with many methods has them that many times over.
  const { symbol } = declared;
  const within = symbol && isTypeReference(declared) ? new Set([...inside, symbol]) : inside;
  const walk = (d: ts.Type | undefined, a: ts.Type | undefined, inwards = taken): void => {
    if (d) matchTypeParameters(checker, d, a, report, inwards, depth + 1, within);
  };
  if (declared.isUnionOrIntersection()) {
    const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
    const members = declared.types.filter((t) => !(t.flags & nullish));
    // Of `A | string` against `number | string`, which member is `A`'s isn't known.
    const own = members.length === 1 && actual ? checker.getNonNullableType(actual) : undefined;
    for (const member of members) walk(member, own);
    return;
  }
  if (isTypeReference(declared)) {
    const list = (t: ts.Type) => checker.isArrayType(t) || checker.isTupleType(t);
    const own = actual && isTypeReference(actual) ? actual : undefined;
    if (!own || declared.target === own.target) {
      const args = own ? checker.getTypeArguments(own) : [];
      checker.getTypeArguments(declared).forEach((d, i) => walk(d, args[i]));
      if (!actual || own) return;
    } else if (list(declared) && list(own)) {
      // `readonly A[]` takes a `number[]`: two targets, one element type.
      walk(declared.getNumberIndexType(), own.getNumberIndexType());
      return;
    }
    if (symbol && inside.has(symbol)) return;
  }
  matchMembers(checker, declared, actual, walk, taken);
}

/**
 * A primitive, or a class, interface or enum that isn't generic (`string`,
 * `HTMLElement`): no type parameter is in it, and it can have very many members.
 */
function hasNoTypeParameters(type: ts.Type): boolean {
  const { Object: object, UnionOrIntersection, Instantiable } = ts.TypeFlags;
  if (!(type.flags & (object | UnionOrIntersection | Instantiable))) return true;
  const named = ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.Enum;
  return !!(type.flags & object && type.symbol?.flags & named) && !isTypeReference(type);
}

/** {@link matchTypeParameters} for what two types' call signatures and properties hold. */
function matchMembers(
  checker: ts.TypeChecker,
  declared: ts.Type,
  actual: ts.Type | undefined,
  walk: (declared: ts.Type, actual: ts.Type | undefined, taken?: boolean) => void,
  taken: boolean
): void {
  const [d] = declared.getCallSignatures();
  if (d) {
    const a = actual?.getCallSignatures()[0];
    walk(d.getReturnType(), a?.getReturnType());
    d.getParameters().forEach((p, i) => {
      const own = a?.getParameters()[i];
      walk(checker.getTypeOfSymbol(p), own && checker.getTypeOfSymbol(own), !taken);
    });
    return;
  }
  for (const property of declared.getProperties()) {
    const own = actual?.getProperty(property.name);
    walk(checker.getTypeOfSymbol(property), own && checker.getTypeOfSymbol(own));
  }
  for (const { keyType, type } of checker.getIndexInfosOfType(declared)) {
    const own = actual && checker.getIndexInfosOfType(actual).find((i) => i.keyType === keyType);
    walk(type, own?.type);
  }
}

/** One place where a typeclass's members use one of its type parameters. */
export interface TypeParameterUse {
  /** A member takes such a value (`a` in `show(a: A)`), rather than giving one. */
  readonly taken: boolean;
  /** The type an instance has there. */
  readonly type?: ts.Type;
}

/**
 * How the members of `typeclass` use each of its type parameters, and the
 * types that `instance`, a value's own type, has there. None for a typeclass
 * the host can't resolve.
 */
export function typeParameterUses(
  checker: ts.TypeChecker,
  typeclass: TypeclassRef,
  instance?: ts.Type
): readonly (readonly TypeParameterUse[])[] {
  if (!typeclass.symbol) return [];
  const declared = checker.getDeclaredTypeOfSymbol(typeclass.symbol);
  const parameters = typeclassArguments(checker, declared, typeclass);
  const uses = parameters.map((): TypeParameterUse[] => []);
  const walk = (d: ts.Type, a: ts.Type | undefined, taken = false): void =>
    matchTypeParameters(
      checker,
      d,
      a,
      (parameter, type, inwards) =>
        uses[parameters.indexOf(parameter)]?.push({ taken: inwards, type }),
      taken,
      0,
      new Set([typeclass.symbol!])
    );
  matchMembers(checker, declared, instance, walk, false);
  return uses;
}

/** A typeclass argument that a call asks for. */
export interface WantedArgument {
  /** Undefined when the call doesn't say, and the checker has no signature for it. */
  readonly type?: ts.Type;
  /**
   * Neither a written type argument nor an argument of the call fixes the
   * type: it comes from where the result goes, or is `unknown`.
   */
  readonly open: boolean;
}

/**
 * Whether an instance that has `own` where its members use a type argument one
 * way serves a call that has `type` there: what it gives must be a `type`, and
 * it must take every `type`. When `type` was inferred from an empty value
 * (`parseOr("a b", [])`), what the instance gives only has to be able to be one.
 */
function fitsUse(checker: ts.TypeChecker, own: ts.Type, type: ts.Type, taken: boolean): boolean {
  if (taken) return checker.isTypeAssignableTo(type, own);
  return (
    checker.isTypeAssignableTo(own, type) ||
    (isEmptyValue(checker, type) &&
      checker.isTypeAssignableTo(checker.getNonNullableType(type), own))
  );
}

/** The type of `null`, `undefined`, `[]`, or an object literal that holds one of them. */
function isEmptyValue(checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean {
  const value = checker.getNonNullableType(type);
  if (value.flags & ts.TypeFlags.Never) return true;
  if (depth > 5) return false;
  if (checker.isArrayType(value) || checker.isTupleType(value)) {
    const elements = checker.getTypeArguments(value as ts.TypeReference);
    return elements.length === 0 || elements.some((t) => isEmptyValue(checker, t, depth + 1));
  }
  return (
    ((value.symbol?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral) !== 0 &&
    value.getProperties().some((p) => isEmptyValue(checker, checker.getTypeOfSymbol(p), depth + 1))
  );
}

/**
 * Whether an instance whose argument is `own` serves for `wanted`, when they
 * are not the same type: in every way the members use it ({@link fitsUse}).
 * One that no member uses (`"km"` in `Unit<number, "km">`) only tells instances
 * apart, so another never serves, unless the call says nothing about it.
 */
export function servesFor(
  checker: ts.TypeChecker,
  own: ts.Type,
  { type, open }: WantedArgument,
  uses: readonly TypeParameterUse[] | undefined
): boolean {
  if (!type) return true;
  // No uses are known of a typeclass the host can't resolve.
  if (open || !uses)
    return open ? checker.isTypeAssignableTo(own, type) : fitsUse(checker, own, type, false);
  return uses.length > 0 && uses.every(({ taken }) => fitsUse(checker, own, type, taken));
}

/**
 * Whether an instance's argument is what `wanted` asks for.
 *
 * `read` are the types its `@impl` tag and its annotation give for it. When
 * they give none (the scanner reads only names and literals from a tag, and
 * `const words = { … }` has no annotation), it is judged by the types the
 * instance's own members have, `usesOf()`. `any` says nothing about the type,
 * so an instance with it serves for every type, but not as the `first`
 * argument: that is the type the instance is for, which has to be the same.
 */
export function instanceArgumentFits(
  checker: ts.TypeChecker,
  read: readonly ts.Type[],
  usesOf: () => readonly TypeParameterUse[] | undefined,
  wanted: WantedArgument,
  { exact, first }: { exact: boolean; first: boolean }
): boolean {
  const { type } = wanted;
  if (!type) return !exact;
  const same = (t: ts.Type) => sameTypeArgument(checker, t, type);
  if (read.some(same)) return true;
  const known = read.filter((t) => !(t.flags & ts.TypeFlags.Any));
  if (known.length > 0) {
    return !exact && !first && known.some((own) => servesFor(checker, own, wanted, usesOf()));
  }
  if (read.length > 0 && !exact && !first) return true;
  const uses = usesOf();
  if (!uses) return !exact && !first;
  const own = uses.flatMap(({ taken, type }) => (type ? [{ taken, type }] : []));
  if (own.length === 0) return false;
  if (!exact && !first) {
    if (wanted.open) return own.every((use) => checker.isTypeAssignableTo(use.type, type));
    // Members that only take a value may take more than the tag says.
    if (own.some((use) => !use.taken)) {
      return own.every((use) => fitsUse(checker, use.type, type, use.taken));
    }
  }
  return own.every((use) => same(use.type));
}

/**
 * The arguments of an instance whose tag or annotation writes `written` of
 * them (`@impl Res<number>` for `interface Res<A, E = Error>`): the rest are
 * the defaults that `typeclass` declares. Undefined when it declares none for
 * one of them, or takes fewer.
 */
export function withDefaultArguments(
  checker: ts.TypeChecker,
  typeclass: TypeclassRef,
  written: readonly (ts.Type | undefined)[],
  count: number
): readonly (ts.Type | undefined)[] | undefined {
  if (written.length === count) return written;
  if (written.length > count || !typeclass.symbol) return undefined;
  const declared = checker.getDeclaredTypeOfSymbol(typeclass.symbol);
  const parameters = typeclassArguments(checker, declared, typeclass);
  const all = [...written];
  for (const parameter of parameters.slice(written.length, count)) {
    const value = checker.getDefaultFromTypeParameter(parameter);
    if (!value) return undefined;
    // `B = A` is the instance's own `A`; what `B = A[]` is, its members say.
    const other = parameters.indexOf(value);
    all.push(other >= 0 ? all[other] : mentionsTypeParameter(checker, value) ? undefined : value);
  }
  return all.length === count ? all : undefined;
}
