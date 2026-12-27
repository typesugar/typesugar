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
 * passing one type's instance where another's was asked for. Two types written
 * out (`{ s: string }`, `(n: number) => string`) have no declaration in common:
 * they are the same when all their members are. An instance for `{ n: number }`
 * would ignore the `by` of `{ n: number; by?: string }`, though either type can
 * be assigned to the other.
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
  // Also decides what isn't compared below: type parameters and construct signatures.
  if (!checker.isTypeAssignableTo(a, b) || !checker.isTypeAssignableTo(b, a)) return false;
  const same = (x: ts.Type | undefined, y: ts.Type | undefined) =>
    x === y || (!!x && !!y && sameTypeArgument(checker, x, y, depth + 1));
  const members = (t: ts.Type) => ({
    properties: t.getProperties(),
    indexes: checker.getIndexInfosOfType(t),
    parameters: t.getCallSignatures().map((s) => s.getParameters()),
    returned: t.getCallSignatures().map((s) => s.getReturnType()),
  });
  const [ma, mb] = [members(a), members(b)];
  const sameSymbols = (xs: readonly ts.Symbol[], ys: readonly ts.Symbol[]) =>
    xs.length === ys.length &&
    xs.every(
      (x, i) =>
        (x.flags & ts.SymbolFlags.Optional) === (ys[i].flags & ts.SymbolFlags.Optional) &&
        same(checker.getTypeOfSymbol(x), checker.getTypeOfSymbol(ys[i]))
    );
  const inOrderOf = ma.properties.map(({ name }) => b.getProperty(name));
  return (
    ma.properties.length === mb.properties.length &&
    inOrderOf.every((p) => p !== undefined) &&
    sameSymbols(ma.properties, inOrderOf) &&
    ma.indexes.length === mb.indexes.length &&
    ma.indexes.every((x) =>
      mb.indexes.some((y) => same(x.keyType, y.keyType) && same(x.type, y.type))
    ) &&
    ma.parameters.length === mb.parameters.length &&
    ma.parameters.every((x, i) => sameSymbols(x, mb.parameters[i])) &&
    ma.returned.every((x, i) => same(x, mb.returned[i]))
  );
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

/** Is `unknown` anywhere in `type`: in a type argument, a property or a signature? */
export function holdsUnknown(
  checker: ts.TypeChecker,
  type: ts.Type,
  seen = new Set<ts.Type>()
): boolean {
  if (type.flags & ts.TypeFlags.Unknown || seen.size > 100) return true;
  if (seen.has(type) || hasNoTypeParameters(type)) return false;
  seen.add(type);
  const signatures = type.getCallSignatures();
  const parts = type.isUnionOrIntersection()
    ? [...type.types]
    : isTypeReference(type)
      ? [...checker.getTypeArguments(type)]
      : [
          ...type.getProperties().map((p) => checker.getTypeOfSymbol(p)),
          ...checker.getIndexInfosOfType(type).map((index) => index.type),
          ...signatures.map((s) => s.getReturnType()),
          ...signatures.flatMap((s) => s.getParameters().map((p) => checker.getTypeOfSymbol(p))),
        ];
  return parts.some((part) => holdsUnknown(checker, part, seen));
}

/** Does `type` depend on a type parameter? No instance is declared for such a type. */
export function mentionsTypeParameter(checker: ts.TypeChecker, type: ts.Type): boolean {
  return mentions(checker, type, ts.TypeFlags.Instantiable);
}

/** The generic declarations a {@link matchTypeParameters} walk is inside. */
type Inside = ReadonlySet<ts.Symbol>;

/** The type in a type parameter's place: undefined when it isn't known, null when nothing is there. */
type Actual = ts.Type | null | undefined;

/**
 * Walk `declared` and `actual` in step (`{ v: A }` and `{ v: number }`), and
 * report each type parameter `declared` has with the type in its place in
 * `actual`. `taken` is true for what goes in: a parameter's type. `whole` is
 * what is there with its `null`, which isn't `A`'s in `A | undefined`. For a
 * conditional type, and a mapped type that has no known members (`Partial<A>`,
 * unlike `Record<string, A>`), only `notFollowed` is called.
 */
export function matchTypeParameters(
  checker: ts.TypeChecker,
  declared: ts.Type,
  actual: Actual,
  report: (parameter: ts.Type, actual: Actual, taken: boolean, whole: Actual) => void,
  taken = false,
  depth = 0,
  inside: Inside = new Set(),
  notFollowed?: () => void
): void {
  if (declared === actual) return;
  if (declared.flags & ts.TypeFlags.TypeParameter && depth <= 5) {
    return report(declared, actual, taken, actual);
  }
  if (hasNoTypeParameters(declared)) return;
  if (depth > 5 || declared.flags & ts.TypeFlags.Instantiable) return notFollowed?.();
  // A type that holds itself (`then<C>(…): Q<A, C>` in `Q<A, B>`) has the same
  // members again, and one with many methods has them that many times over.
  const { symbol } = declared;
  const within = symbol && isTypeReference(declared) ? new Set([...inside, symbol]) : inside;
  const any = actual && actual.flags & ts.TypeFlags.Any ? actual : undefined;
  let reported = false;
  const say: typeof report = (...said) => {
    reported = true;
    report(...said);
  };
  const walk = (d: ts.Type | undefined, a: Actual, inwards = taken, whole = a): void => {
    if (!d) return;
    const own: typeof report = (parameter, type, into, itsWhole) =>
      say(parameter, type, into, parameter === d ? whole : itsWhole);
    matchTypeParameters(checker, d, any ?? a, own, inwards, depth + 1, within, notFollowed);
  };
  if (declared.isUnionOrIntersection()) {
    const nullish = ts.TypeFlags.Null | ts.TypeFlags.Undefined;
    const members = declared.types.filter((t) => !(t.flags & nullish));
    // Of `A | string` against `number | string`, which member is `A`'s isn't known.
    const own =
      members.length === 1 && actual ? checker.getNonNullableType(actual) : actual && undefined;
    for (const member of members) walk(member, own, taken, actual);
    return;
  }
  if (isTypeReference(declared)) {
    const list = (t: ts.Type) => checker.isArrayType(t) || checker.isTupleType(t);
    const own = actual && isTypeReference(actual) ? actual : undefined;
    if (!own || declared.target === own.target) {
      const args = own ? checker.getTypeArguments(own) : [];
      checker
        .getTypeArguments(declared)
        .forEach((d, i) => walk(d, own ? args[i] : actual && undefined));
      if (!actual || own || any) return;
    } else if (list(declared) && list(own)) {
      // `readonly A[]` takes a `number[]`: two targets, one element type.
      walk(declared.getNumberIndexType(), own.getNumberIndexType());
      return;
    }
    if (symbol && inside.has(symbol)) return;
  }
  matchMembers(checker, declared, actual, walk, taken);
  if (isMapped(declared) && !reported) notFollowed?.();
}

function isMapped(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0
  );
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
  actual: Actual,
  walk: (declared: ts.Type, actual: Actual, taken?: boolean) => void,
  taken: boolean
): void {
  const missing = actual === undefined ? undefined : null;
  const signatures = declared.getCallSignatures();
  signatures.forEach((d, n) => {
    const a = actual?.getCallSignatures()[n];
    walk(d.getReturnType(), a?.getReturnType());
    d.getParameters().forEach((p, i) => {
      const own = a?.getParameters()[i];
      walk(checker.getTypeOfSymbol(p), own && checker.getTypeOfSymbol(own), !taken);
    });
  });
  if (signatures.length > 0) return;
  for (const property of declared.getProperties()) {
    const own = actual?.getProperty(property.name);
    walk(checker.getTypeOfSymbol(property), own ? checker.getTypeOfSymbol(own) : missing);
  }
  for (const { keyType, type } of checker.getIndexInfosOfType(declared)) {
    const own = actual && checker.getIndexInfosOfType(actual).find((i) => i.keyType === keyType);
    // An object literal's type has no index signature, only its properties.
    const [first] = own || !actual ? [] : actual.getProperties();
    walk(type, own?.type ?? (first ? checker.getTypeOfSymbol(first) : missing));
  }
}

/** One place where a typeclass's members use one of its type parameters. */
export interface TypeParameterUse {
  /** A member takes such a value (`a` in `show(a: A)`), rather than giving one. */
  readonly taken: boolean;
  /** The type an instance has there. */
  readonly type?: ts.Type;
}

/** How the members of a typeclass use one of its type parameters. */
export interface TypeParameterUses {
  readonly seen: readonly TypeParameterUse[];
  /**
   * When a member may use the type parameter in a way that isn't followed
   * (`Partial<A>`, `keyof A`): whether TypeScript itself takes the instance
   * where the call needs one.
   */
  readonly assignable?: boolean;
  /** Does TypeScript take the instance where the call needs one? Undefined if either isn't known. */
  readonly isTaken?: () => boolean;
}

/**
 * How the members of `typeclass` use each of its type parameters, and the
 * types that `instance`, a value's own type, has there. `target` is the type
 * of the parameter that the call fills. None for a typeclass the host can't
 * resolve.
 */
export function typeParameterUses(
  checker: ts.TypeChecker,
  typeclass: TypeclassRef,
  instance: ts.Type | undefined,
  target: ts.Type | undefined
): readonly TypeParameterUses[] {
  const { symbol } = typeclass;
  if (!symbol) return [];
  const declared = checker.getDeclaredTypeOfSymbol(symbol);
  const parameters = typeclassArguments(checker, declared, typeclass);
  const uses = parameters.map((): TypeParameterUse[] => []);
  const inside: Inside = new Set([symbol]);
  let followed = true;
  const walk = (d: ts.Type, a: Actual, taken = false): void =>
    matchTypeParameters(
      checker,
      d,
      a,
      (parameter, type, inwards) =>
        uses[parameters.indexOf(parameter)]?.push({ taken: inwards, type: type ?? undefined }),
      taken,
      0,
      inside,
      () => (followed = false)
    );
  matchMembers(checker, declared, instance, walk, false);
  return uses.map((seen, i) => {
    const members = (d: ts.Declaration): boolean =>
      ts.forEachChild(
        d,
        (n) =>
          (!ts.isTypeParameterDeclaration(n) && namesOne(checker, n, [parameters[i].symbol])) ||
          undefined
      ) === true;
    const all = seen.length > 0 ? followed : !symbol.declarations?.some(members);
    if (!instance || !target) return { seen };
    const isTaken = () => checker.isTypeAssignableTo(instance, target);
    return all ? { seen, isTaken } : { seen, isTaken, assignable: isTaken() };
  });
}

/** Is `node`, or something in it, what `test` says? */
export function holdsNode(node: ts.Node, test: (n: ts.Node) => boolean): boolean {
  return test(node) || !!ts.forEachChild(node, (child) => holdsNode(child, test) || undefined);
}

/** Does `node` name one of the type parameters `params`? Asks the checker only for a name that could. */
export function namesOne(
  checker: ts.TypeChecker,
  node: ts.Node,
  params: readonly (ts.Symbol | undefined)[]
): boolean {
  const isParam = (n: ts.Identifier): boolean =>
    params.some((own) => own?.name === n.text && checker.getSymbolAtLocation(n) === own);
  return holdsNode(node, (n) => ts.isIdentifier(n) && isParam(n));
}

/** A typeclass argument that a call asks for. */
export interface WantedArgument {
  /** Undefined when the call doesn't say, and the checker has no signature for it. */
  readonly type?: ts.Type;
  /**
   * What fixes the type. `"call"`: an argument of the call. `"nothing"`: neither
   * that nor a written type argument, so it comes from where the result goes, or is empty
   * (`never` for `f([])`) or `unknown`. `"any"`: only arguments of that type.
   * `"written"`: it is exactly this type, as in `summon<Conv<Date, "a">>()`, or in the type of
   * the parameter to fill.
   */
  readonly by: "call" | "any" | "nothing" | "written";
  /** The call has an argument for it, with no value of the type in it: `f([])`, `f(none)`. */
  readonly empty?: boolean;
  /**
   * The type is that of an empty value which an argument has there: `null`, `[]`, `{ xs: [] }`.
   * Not for a `null` that comes from a default (`B = null`), from where the result goes
   * (`const x: null = f(a)`) or from what a callback takes: somebody wrote that type.
   */
  readonly fromEmpty?: boolean;
}

/**
 * Whether an instance that has `own` where its members use a type argument one
 * way serves a call that has `type` there: what it gives must be a `type`, and
 * it must take every `type`. When `type` was inferred from an empty value
 * (`call("a", [])`), what the instance gives only has to be able to be one.
 * Any other `null` is meant: a `Handler<Dog, null>` gives a null.
 */
function fitsUse(
  checker: ts.TypeChecker,
  own: ts.Type,
  { type, fromEmpty }: Pick<WantedArgument, "fromEmpty"> & { readonly type: ts.Type },
  taken: boolean,
  isTaken?: () => boolean
): boolean {
  if (taken) return checker.isTypeAssignableTo(type, own);
  if (checker.isTypeAssignableTo(own, type)) return true;
  if (fromEmpty && isEmptyValue(checker, type)) {
    return checker.isTypeAssignableTo(checker.getNonNullableType(type), own);
  }
  // A function that gives something can stand for one that gives nothing, but not a property or a
  // promise. TypeScript says which it is, if it can be asked.
  return !!(type.flags & ts.TypeFlags.Void) && (isTaken?.() ?? true);
}

/** Do the members that use a type argument in the ways `uses` serve where it is `type`? */
export function membersServe(
  checker: ts.TypeChecker,
  { seen }: TypeParameterUses,
  type: ts.Type
): boolean {
  return seen.every(({ taken, type: own }) => !own || fitsUse(checker, own, { type }, taken));
}

/** The type of `null`, `undefined`, `[]`, or an object literal that holds one of them. */
export function isEmptyValue(checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean {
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
  { type, by, fromEmpty }: WantedArgument,
  uses: TypeParameterUses | undefined
): boolean {
  if (!type) return true;
  const wanted = { type, fromEmpty };
  if (by === "nothing") return fitsUse(checker, own, wanted, false, uses?.isTaken);
  // A typeclass the host can't resolve.
  if (!uses) return fitsUse(checker, own, wanted, false);
  const { seen, assignable, isTaken } = uses;
  if (seen.length > 0) {
    // TypeScript has no instance for an empty value's type, `never`.
    if (assignable === false && !(fromEmpty && isEmptyValue(checker, type))) return false;
    return seen.every(({ taken }) => fitsUse(checker, own, wanted, taken, isTaken));
  }
  // Types with only optional members, such as `Partial<A>`, take nearly any other.
  const related = () =>
    checker.isTypeAssignableTo(own, type) || checker.isTypeAssignableTo(type, own);
  return assignable === true && related();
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
  usesOf: () => TypeParameterUses | undefined,
  wanted: WantedArgument,
  { exact, first }: { exact: boolean; first: boolean }
): boolean {
  const { type, by, fromEmpty } = wanted;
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
  const own = uses.seen.flatMap(({ taken, type }) => (type ? [{ taken, type }] : []));
  if (own.length === 0) return false;
  if (!exact && !first) {
    const isNothing = by === "nothing";
    // Members that only take a value may take more than the tag says.
    if (isNothing || own.some((use) => !use.taken)) {
      return own.every((use) =>
        fitsUse(checker, use.type, { type, fromEmpty }, !isNothing && use.taken, uses.isTaken)
      );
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
