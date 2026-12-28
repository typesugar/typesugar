/**
 * The type arguments of a typeclass: reading them from a type, and deciding
 * whether an instance's are the ones a call asks for. Types are compared
 * through the checker, never by name (CLAUDE.md "Deciding what a type is").
 */

import * as ts from "typescript";
import { argumentType, declaringFiles, hasRestParameter } from "@typesugar/core";
import { isSameType, isTypeReference } from "./same-type.js";
import { COVERS, EXACT, type Fit, NEAR, typesToTry } from "./type-matching.js";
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

/** Is a type with one of `flags` anywhere in `type`: in a type argument, a property or a signature? */
export function holds(checker: ts.TypeChecker, type: ts.Type, flags: ts.TypeFlags): boolean {
  return !placesOf(checker, type, (part) => (part.flags & flags) !== 0).next().done;
}

/**
 * Where in `type` one that `test` takes is, by the numbers of the parts: `.1.0` for the `unknown` in
 * `{ v: number; w: Box<unknown> }`. They are the same in another program, but for the order of a union.
 * Ends with `more` where `type` has more parts than are looked at.
 */
export function* placesOf(
  checker: ts.TypeChecker,
  type: ts.Type,
  test: (part: ts.Type) => boolean
): Generator<string, void> {
  let count = 0;
  /** A type can hold itself, so not into one of those that it is `inside`. */
  function* walk(one: ts.Type, place: string, inside: readonly ts.Type[]): Generator<string, void> {
    if (test(one)) return yield place;
    if (inside.includes(one) || hasNoTypeParameters(one)) return;
    if (++count > 100) return yield "more";
    const within = [...inside, one];
    for (const [i, part] of partsOf(checker, one).entries()) {
      yield* walk(part, `${place}.${i}`, within);
      if (count > 100) return;
    }
  }
  yield* walk(type, "", []);
}

/** The types that `type` is made of: type arguments, or the types of its members and signatures. */
function partsOf(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  if (type.isUnionOrIntersection()) return type.types;
  return isTypeReference(type) ? checker.getTypeArguments(type) : typesOfMembers(checker, type);
}

function typesOfMembers(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  const signatures = type.getCallSignatures();
  return [
    ...type.getProperties().map((p) => checker.getTypeOfSymbol(p)),
    ...checker.getIndexInfosOfType(type).map((index) => index.type),
    ...signatures.map((s) => s.getReturnType()),
    ...signatures.flatMap((s) => s.getParameters().map((p) => checker.getTypeOfSymbol(p))),
  ];
}

const fullTexts = new WeakMap<ts.Type, string>();

/**
 * `type` as text, to compare it with one of another program. The name of a class or interface
 * doesn't say what its members are, so the types of those are in it too, where the source can
 * change them: not for one of a `.d.ts`.
 */
export function fullTypeText(checker: ts.TypeChecker, type: ts.Type): string {
  let text = fullTexts.get(type);
  if (text !== undefined) return text;
  const named = ts.SymbolFlags.Class | ts.SymbolFlags.Interface;
  const textOf = (one: ts.Type): string =>
    checker.typeToString(one, undefined, ts.TypeFormatFlags.NoTruncation);
  const texts = [textOf(type)];
  const seen = new Set([type]);
  const add = (parts: readonly ts.Type[]): void => parts.forEach((part) => seen.add(part));
  // A set also gives what is added while it is gone through.
  for (const one of seen) {
    if (seen.size > 100) break;
    const files = one.symbol?.flags & named ? declaringFiles(one.symbol) : undefined;
    if (one.isUnionOrIntersection() || isTypeReference(one)) add(partsOf(checker, one));
    if (files?.some((file) => !file.isDeclarationFile)) {
      const members = typesOfMembers(checker, one);
      add(members);
      texts.push(...members.map(textOf));
    } else if (!files && one.flags & ts.TypeFlags.Object) {
      add(partsOf(checker, one));
    }
  }
  text = texts.join("; ");
  fullTexts.set(type, text);
  return text;
}

/** Does `type` depend on a type parameter? No instance is declared for such a type. */
export function mentionsTypeParameter(checker: ts.TypeChecker, type: ts.Type): boolean {
  return mentions(checker, type, ts.TypeFlags.Instantiable);
}

/** The generic declarations a {@link matchTypeParameters} walk is inside. */
type Inside = ReadonlySet<ts.Symbol>;

/** The type in a type parameter's place: undefined when it isn't known, null when nothing is there. */
type Actual = ts.Type | null | undefined;

/** Is told of each type parameter that {@link matchTypeParameters} comes to. */
export type ReportParameter = (
  parameter: ts.Type,
  actual: Actual,
  taken: boolean,
  whole: Actual
) => void;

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
  report: ReportParameter,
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
  const say: ReportParameter = (...said) => {
    reported = true;
    report(...said);
  };
  const walk = (d: ts.Type | undefined, a: Actual, inwards = taken, whole = a): void => {
    if (!d) return;
    const own: ReportParameter = (parameter, type, into, itsWhole) =>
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
    const a = actual ? signatureLike(d, actual.getCallSignatures(), n) : undefined;
    walk(d.getReturnType(), a?.getReturnType());
    d.getParameters().forEach((p, i) => {
      const list =
        isRestParameter(d, i) && a && isRestParameter(a, i) ? a.getParameters()[i] : undefined;
      // A `(...xs: number[]) => void` takes a `number` there. A `...args: Args` has no such part.
      const part = list ? undefined : argumentType(checker, d, i);
      if (part) walk(part, a && argumentType(checker, a, i), !taken);
      else walk(checker.getTypeOfSymbol(p), list && checker.getTypeOfSymbol(list), !taken);
    });
  });
  if (signatures.length > 0) return;
  for (const property of declared.getProperties()) {
    const own = actual?.getProperty(property.name);
    walk(checker.getTypeOfSymbol(property), own ? checker.getTypeOfSymbol(own) : missing);
  }
  for (const { keyType, type } of checker.getIndexInfosOfType(declared)) {
    const own = actual && checker.getIndexInfosOfType(actual).find((i) => i.keyType === keyType);
    // An object literal's type has no index signature, only its properties. Those of any other type aren't
    // elements: the `length` of a `{ length: number }` says nothing of the `A` of an `A[]`.
    const isKey = ({ name }: ts.Symbol) =>
      !(keyType.flags & ts.TypeFlags.Number) || String(Number(name)) === name;
    const first = own ? undefined : actual?.getProperties().find(isKey);
    walk(type, own?.type ?? (first ? checker.getTypeOfSymbol(first) : missing));
  }
}

/**
 * The one of `given` that says what a function has where `declared`, number `n` of its type, has a type
 * parameter. None where that depends on the call: it has several, or type parameters that `declared` hasn't.
 */
function signatureLike(
  declared: ts.Signature,
  given: readonly ts.Signature[],
  n: number
): ts.Signature | undefined {
  // `Show<A>` and `Show<number>`: one method, however many signatures it has.
  if (given[n]?.declaration && given[n].declaration === declared.declaration) return given[n];
  const typeParameters = (s: ts.Signature): number => s.getTypeParameters()?.length ?? 0;
  const isOne = given.length === 1 && typeParameters(given[0]) === typeParameters(declared);
  return isOne ? given[0] : undefined;
}

/** Is parameter `i` of `signature` a `...xs`? */
export function isRestParameter(signature: ts.Signature, i: number): boolean {
  return hasRestParameter(signature) && i === signature.getParameters().length - 1;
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
  /** A member may use it in a way that isn't followed (`Partial<A>`, `keyof A`), and isn't in `seen`. */
  readonly isUnfollowed: boolean;
  /** With `isUnfollowed`: whether TypeScript itself takes the instance where the call needs one. */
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
    const isUnfollowed = !all;
    if (!instance || !target) return { seen, isUnfollowed };
    const isTaken = () => checker.isTypeAssignableTo(instance, target);
    return { seen, isUnfollowed, isTaken, assignable: isUnfollowed ? isTaken() : undefined };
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

/**
 * {@link typesToTry} for the first type that a call asks for: literal arguments infer a literal type
 * (`max(3, 7)`: `A` is `3 | 7`), which no instance is declared for. One that is written is meant.
 */
export function typesWanted(
  checker: ts.TypeChecker,
  { by, type }: WantedArgument & { readonly type: ts.Type }
): readonly ts.Type[] {
  return by === "written" ? [type] : typesToTry(checker, type);
}

/** A typeclass argument that a call asks for. */
export interface WantedArgument {
  /** Undefined when the call doesn't say, and the checker has no signature for it. */
  readonly type?: ts.Type;
  /**
   * What fixes the type. `"call"`: an argument of the call. `"nothing"`: neither
   * that nor a written type argument, so it comes from where the result goes, or is empty
   * (`never` for `f([])`) or `unknown`. `"any"`: only arguments of that type.
   * `"written"`: someone wrote it, as a type argument or in the type of the parameter to fill.
   */
  readonly by: "call" | "any" | "nothing" | "written";
  /**
   * TypeScript won't compare the instance with the type, as it does for an argument, so it has to be
   * this type: in `summon<Conv<Date, "a">>()`, and in a line that a message suggests.
   */
  readonly unchecked?: boolean;
  /** The call has an argument for it, with no value of the type in it: `f([])`, `f(none)`. */
  readonly empty?: boolean;
  /**
   * A name in the call that a comprehension binds, when `type` rests on the outer
   * variable that it hides.
   */
  readonly hiding?: ts.Identifier;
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
  const same = (t: ts.Type) => isSameType(checker, t, type);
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

/** How well an instance fits one of the second and later types: `read` is what it has for it. */
export function otherFit(
  checker: ts.TypeChecker,
  read: readonly ts.Type[],
  uses: () => TypeParameterUses | undefined,
  wanted: WantedArgument
): Fit | undefined {
  const isFor = (asked: WantedArgument, exact: boolean): boolean =>
    instanceArgumentFits(checker, read, uses, asked, { exact, first: false });
  const wide = widened(checker, wanted);
  if (isFor(wanted, true)) return EXACT;
  if (isFor(wide, true)) return NEAR;
  return isFor(wide, false) || isFor(wanted, false) ? COVERS : undefined;
}

/**
 * A literal argument infers a literal type, which instances rarely name. An
 * open type is not widened: an instance for "b" doesn't give an "a". Nor is a
 * written one: `Conv<Date, string>` isn't a `Conv<Date, "a">`.
 */
export function widened(checker: ts.TypeChecker, wanted: WantedArgument): WantedArgument {
  const { type, by } = wanted;
  const isOpen = by === "nothing" || by === "written";
  return { ...wanted, type: type && !isOpen ? checker.getBaseTypeOfLiteralType(type) : type };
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
