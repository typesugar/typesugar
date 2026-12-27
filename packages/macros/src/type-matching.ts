/**
 * Does an instance fit a type (PEP-073)? A constant is for one type, which
 * can also cover others. The type of a generic instance (`eqSet`'s `Set<A>`,
 * its head) has the function's type parameters in it, and fits when filling
 * those in makes it the type that is asked for.
 *
 * Types are compared through the checker, never by name (CLAUDE.md "Deciding
 * what a type is"). Nothing here makes a type: the checker layer for
 * TypeScript 7 has no call for that.
 */

import * as ts from "typescript";
import { getOrCreateWeak } from "@typesugar/core";
import type { GenericInstance } from "./generic-instance.js";
import {
  enumTypeOf,
  isDefaultInstantiation,
  isTypeMatch,
  otherFit,
  widened,
} from "./instance-resolver.js";
import type { ScannerCheckerFailure } from "./instance-scanner.js";
import {
  indexOf,
  isSameTuple,
  isSameType,
  isSameUnion,
  isTypeReference,
  membersOf,
  recordOf,
  sharedAlias,
} from "./same-type.js";
import {
  fitsUse,
  matchTypeParameters,
  mentions as mentionsFlags,
  sameProperty,
  typeParameterUses,
  type TypeParameterUses,
  type WantedArgument,
} from "./type-arguments.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** A type to find an instance for. */
export interface Goal {
  readonly members: readonly ts.Type[];
  /** Undefined for some of a union's members, which the checker can't make a type of. */
  readonly type?: ts.Type;
}

export function goalOf(type: ts.Type): Goal {
  return { type, members: membersOf(type) };
}

/**
 * How well an instance fits: for the type itself, for the type that a literal argument widens to, or
 * for a wider type or a bound (`S extends ZodType`) that covers it.
 */
export type Fit = 3 | 2 | 1;

/** What each type parameter of a generic instance stands for. */
export type Bindings = Map<ts.Type, ts.Type>;

// ============================================================================
// Primitives
// ============================================================================

export type PrimitiveKind = "string" | "number" | "boolean" | "bigint" | "symbol";

export const KINDS: readonly (readonly [PrimitiveKind, ts.TypeFlags])[] = [
  ["string", ts.TypeFlags.StringLike],
  ["number", ts.TypeFlags.NumberLike],
  ["boolean", ts.TypeFlags.BooleanLike],
  ["bigint", ts.TypeFlags.BigIntLike],
  ["symbol", ts.TypeFlags.ESSymbolLike],
];

/** `string`, `number` and so on: not a literal, an enum or a brand. */
const WHOLE_PRIMITIVE =
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.Boolean |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.ESSymbol;

/** What `typeof` says of every value of `t`, which is no union. */
export function kindOf(t: ts.Type): PrimitiveKind | undefined {
  if (t.isIntersection()) return t.types.map(kindOf).find((kind) => kind !== undefined);
  return KINDS.find(([, flags]) => t.flags & flags)?.[0];
}

/** The one {@link kindOf} the members, if they have one. */
export function oneKind(members: readonly ts.Type[]): PrimitiveKind | undefined {
  const kinds = new Set(members.map(kindOf));
  return kinds.size === 1 ? [...kinds][0] : undefined;
}

/** What `typeof` says of every value of `t`, if it is the same for all. */
export function primitiveKindOf(t: ts.Type): PrimitiveKind | undefined {
  return oneKind(membersOf(t));
}

/**
 * Does the typeclass only take values of its type, and never give one back?
 * Then an instance for `string` also serves a literal, a brand or an enum of
 * strings: `Eq`, `Ord`, `Hash`, `Show`, `Debug`. Of a typeclass that is applied
 * to several types, this is about the first. Read from the declaration, by the
 * few forms in which that shows ({@link whereItIs}). A type that no member
 * mentions (`TypeGuard`'s) is not taken either.
 */
export function onlyTakes(
  checker: ts.TypeChecker,
  { symbol }: Pick<TypeclassRef, "symbol">
): boolean {
  if (!symbol) return false;
  const bySymbol = getOrCreateWeak(takers, checker, () => new WeakMap<ts.Symbol, boolean>());
  const known = bySymbol.get(symbol);
  if (known !== undefined) return known;
  const seen = new Set<Where>();
  const read = (from: ts.Symbol | undefined, depth: number): void => {
    const [decl, ...others] = from?.declarations ?? [];
    const [param] = decl && ts.isInterfaceDeclaration(decl) ? (decl.typeParameters ?? []) : [];
    if (!param || others.length > 0 || depth > 10) {
      seen.add("given");
      return;
    }
    const own = checker.getSymbolAtLocation(param.name)!;
    const { members, heritageClauses } = decl as ts.InterfaceDeclaration;
    for (const member of members) whereItIs(checker, own, member, "given", seen);
    // `Ord<A> extends Eq<A>`: the base's members as well.
    for (const base of heritageClauses?.flatMap((h) => h.types) ?? []) {
      const { typeArguments: [first, ...rest] = [] } = base;
      const isIn = (arg: ts.Node): boolean => mentions(checker, own, arg);
      if (!first || !(isIn(first) || rest.some(isIn))) continue;
      if (!isNamed(checker, own, first) || rest.some(isIn)) {
        seen.add("given");
        return;
      }
      let next = checker.getSymbolAtLocation(base.expression);
      if (next && next.flags & ts.SymbolFlags.Alias) next = checker.getAliasedSymbol(next);
      read(next, depth + 1);
    }
  };
  read(symbol, 0);
  const takes = seen.has("taken") && !seen.has("given");
  bySymbol.set(symbol, takes);
  return takes;
}

type Where = "taken" | "given";

/** Is `node` the type parameter `own`, and nothing more? */
function isNamed(checker: ts.TypeChecker, own: ts.Symbol, node: ts.Node): boolean {
  return ts.isTypeReferenceNode(node) && checker.getSymbolAtLocation(node.typeName) === own;
}

/** Is `node` an array of its argument, as `ReadonlyArray<A>` is, and not of something made from it? */
function isArrayOfArgument(checker: ts.TypeChecker, node: ts.TypeReferenceNode): boolean {
  const type = checker.getTypeFromTypeNode(node);
  if (!checker.isArrayType(type) || node.typeArguments?.length !== 1) return false;
  const [element] = checker.getTypeArguments(type as ts.TypeReference);
  return element === checker.getTypeFromTypeNode(node.typeArguments[0]);
}

/** Does the type parameter `own` come up in `node`? In `this` and `typeof x` it can without its name. */
function mentions(checker: ts.TypeChecker, own: ts.Symbol, node: ts.Node): boolean {
  if (ts.isThisTypeNode(node) || ts.isTypeQueryNode(node)) return true;
  if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === own) return true;
  return !!ts.forEachChild(node, (child) => mentions(checker, own, child) || undefined);
}

/**
 * Adds to `seen` whether a value of the type parameter `own` is taken or given
 * where a member or a type `node` is, itself `at`. Only the forms below say
 * which it is. In any other, such as `Sink<A>`, which can be `(value: A) =>
 * void`, or a conditional type, it is both.
 */
function whereItIs(
  checker: ts.TypeChecker,
  own: ts.Symbol,
  node: ts.Node | undefined,
  at: Where,
  seen: Set<Where>
): void {
  if (!node || !mentions(checker, own, node)) return;
  const other = at === "taken" ? "given" : "taken";
  const see = (part: ts.Node | undefined, where = at) => whereItIs(checker, own, part, where, seen);
  if (isNamed(checker, own, node)) {
    seen.add(at);
  } else if (ts.isMethodSignature(node) || ts.isFunctionTypeNode(node)) {
    for (const { constraint, default: type } of node.typeParameters ?? []) {
      if ([constraint, type].some((t) => t && mentions(checker, own, t))) seen.add(at).add(other);
    }
    for (const { type } of node.parameters) see(type, other);
    see(node.type);
  } else if (ts.isPropertySignature(node) || ts.isParenthesizedTypeNode(node)) {
    see(node.type);
  } else if (
    ts.isNamedTupleMember(node) ||
    ts.isOptionalTypeNode(node) ||
    ts.isRestTypeNode(node)
  ) {
    see(node.type);
  } else if (ts.isTypeLiteralNode(node)) {
    node.members.forEach((member) => see(member));
  } else if (ts.isUnionTypeNode(node)) {
    node.types.forEach((member) => see(member));
  } else if (ts.isTupleTypeNode(node)) {
    node.elements.forEach((element) => see(element));
  } else if (ts.isArrayTypeNode(node)) {
    see(node.elementType);
  } else if (ts.isTypeReferenceNode(node) && isArrayOfArgument(checker, node)) {
    see(node.typeArguments![0]);
  } else if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
    see(node.type);
  } else {
    seen.add(at).add(other);
  }
}

/**
 * {@link onlyTakes}, for each typeclass. By checker: the bases of a typeclass and the types of its
 * members can be in other files than its own, which the next program may keep.
 */
const takers = new WeakMap<ts.TypeChecker, WeakMap<ts.Symbol, boolean>>();

// ============================================================================
// Generic instances
// ============================================================================

/**
 * The types that `t` is made of, as {@link matchHead} compares them: `K` and `V` of `Map<K, V>`, none
 * of `Date`. Undefined where it can't take `t` apart: `output<S>` has to be worked out, and
 * `{ v: K }` has no name.
 */
function partsOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] | undefined {
  if (isTypeReference(t)) return checker.getTypeArguments(t).slice(0, arity(t));
  if (t.isUnion()) return t.types;
  const { Object: ObjectType, Intersection, Instantiable } = ts.TypeFlags;
  if (!(t.flags & (ObjectType | Intersection | Instantiable))) return [];
  const { Interface, Class, Enum } = ts.SymbolFlags;
  const isNamed = ((t.symbol?.flags ?? 0) & (Interface | Class | Enum)) !== 0;
  return recordOf(checker, t) ?? (isNamed ? [] : undefined);
}

/** The most types to look at in one: `type Deep<A> = A | Deep<A[]>[]` has no end. */
const MOST_PARTS = 100;

/** Is the type parameter `param` in `t`, where {@link matchHead} would find it? */
export function hasParameter(
  checker: ts.TypeChecker,
  t: ts.Type,
  param: ts.Type,
  seen = new Set<ts.Type>()
): boolean {
  if (t === param) return true;
  if (seen.has(t) || seen.size > MOST_PARTS) return false;
  seen.add(t);
  const parts = [...(t.aliasTypeArguments ?? []), ...(partsOf(checker, t) ?? [])];
  return parts.some((part) => hasParameter(checker, part, param, seen));
}

/** Can {@link matchHead} take all of `t` apart, and so tell that another type isn't it? */
function isComparable(checker: ts.TypeChecker, t: ts.Type, params: readonly ts.Type[]): boolean {
  const seen = new Set<ts.Type>();
  const isKnown = (part: ts.Type): boolean => {
    if (params.includes(part) || seen.has(part)) return true;
    seen.add(part);
    return seen.size <= MOST_PARTS && !!partsOf(checker, part)?.every(isKnown);
  };
  return isKnown(t);
}

/** How many of a reference's type arguments its declaration has: a class or interface can carry its `this` as one more. */
function arity(t: ts.TypeReference): number {
  // TypeScript 7 gives a tuple's target no type parameters.
  const { elementFlags, typeParameters } = t.target as Partial<ts.TupleType>;
  return (elementFlags ?? typeParameters)?.length ?? 0;
}

/** Walks `head` and `goal` together, and gives each of `params` the type that is opposite it. */
export function matchHead(
  checker: ts.TypeChecker,
  head: ts.Type,
  goal: ts.Type,
  params: readonly ts.Type[],
  bound: Bindings,
  depth = 0
): boolean {
  if (depth > 20) return false;
  if (params.includes(head)) {
    const before = bound.get(head);
    if (before) return isSameType(checker, before, goal);
    bound.set(head, goal);
    return true;
  }
  const own = params.filter((p) => hasParameter(checker, head, p));
  if (own.length === 0) return isSameType(checker, head, goal);
  const isMatch = (h: ts.Type, g: ts.Type) => matchHead(checker, h, g, params, bound, depth + 1);
  const all = (heads: readonly ts.Type[], goals: readonly ts.Type[]): boolean =>
    heads.length === goals.length && heads.every((h, i) => isMatch(h, goals[i]));
  const shared = sharedAlias(checker, head, goal);
  if (shared) return all(...shared);
  if (isTypeReference(head) && isTypeReference(goal)) {
    if (head.target !== goal.target && !isSameTuple(checker, head, goal)) return false;
    const [mine, theirs] = [head, goal].map((t) => checker.getTypeArguments(t).slice(0, arity(t)));
    return all(mine, theirs);
  }
  if (head.isUnion()) {
    // Which members `A` of `A | null` is opposite isn't known before `A` is, which can be a union.
    if (!own.every((p) => bound.has(p))) return false;
    const mine = head.types.flatMap((t) => membersOf(bound.get(t) ?? t));
    const theirs = membersOf(goal);
    // A union doesn't keep the `"a"` of `"a" | string`.
    const isIn = (h: ts.Type): boolean =>
      theirs.some((g) => isMatch(h, g)) || checker.isTypeAssignableTo(h, goal);
    return mine.every(isIn) && theirs.every((g) => mine.some((h) => isMatch(h, g)));
  }
  const entry = recordOf(checker, head);
  const index = entry && indexOf(checker, goal);
  return !!entry && !!index && all(entry, index);
}

/** The constraint of a type parameter as it is written: `A` for `B extends A`, which the checker reads as `unknown`. */
export function constraintOf(param: ts.Type): ts.TypeNode | undefined {
  return param.symbol?.declarations?.find(ts.isTypeParameterDeclaration)?.constraint;
}

/** The type of the {@link constraintOf} a type parameter. */
export function boundOf(checker: ts.TypeChecker, param: ts.Type): ts.Type | undefined {
  const written = constraintOf(param);
  return written && checker.getTypeFromTypeNode(written);
}

/**
 * Is every value of `type` a `limit`? TypeScript also assigns a branded string to `object`, though
 * its value is a string, and any number to an enum.
 */
function meets(checker: ts.TypeChecker, type: ts.Type, limit: ts.Type): boolean {
  const isIn = (t: ts.Type, l: ts.Type): boolean => checker.isTypeAssignableTo(t, l);
  const isEnum = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.EnumLike) !== 0;
  if (!isIn(type, limit)) return false;
  return membersOf(type).every((t) => {
    if (!kindOf(t)) return true;
    const value = t.isIntersection() ? t.types.find((part) => kindOf(part))! : t;
    return membersOf(limit).some((l) => {
      if (!isIn(t, l)) return false;
      if (kindOf(l)) return isEnum(value) || !isEnum(l);
      // A brand, `{ __id: true }`, has a member. `object` and `Record<string, unknown>` have none.
      return isIn(value, l) || l.getProperties().length > 0;
    });
  });
}

/** Does what each parameter stands for meet its constraint? One is free of the others, or is another. */
function meetsConstraints(checker: ts.TypeChecker, bound: Bindings): boolean {
  for (const [param, type] of bound) {
    const limit = boundOf(checker, param);
    if (limit && !meets(checker, type, bound.get(limit) ?? limit)) return false;
  }
  return true;
}

// ============================================================================
// Which instances fit
// ============================================================================

/** What an instance is for. */
export interface InstanceHead {
  readonly type: ts.Type;
  /** The type parameters of a generic instance. */
  readonly params: readonly ts.Type[];
}

/** Is it for a type parameter alone, `S extends ZodType`? */
export function isForBound({ type, params }: InstanceHead): boolean {
  return params.includes(type);
}

/** What the parameters of a generic instance stand for, if `goal` is one of its types. */
export function bindingsFor(
  checker: ts.TypeChecker,
  { type, params }: InstanceHead,
  goal: ts.Type
): Bindings | undefined {
  const bound: Bindings = new Map();
  return matchHead(checker, type, goal, params, bound) && meetsConstraints(checker, bound)
    ? bound
    : undefined;
}

/** Is an instance for `own`, which has no type parameters, one for the type `goal` itself? */
export function isForType(
  checker: ts.TypeChecker,
  { members, type }: Goal,
  own: ts.Type,
  onFailure: ScannerCheckerFailure
): boolean {
  if (isSameUnion(checker, members, membersOf(own))) return true;
  if (!type) return false;
  // `@impl Clone<Feature>` names a generic by its bare name, which stands for its defaults.
  const isSame = (a: ts.Type, b: ts.Type): boolean => isSameType(checker, a, b);
  return (
    isDefaultInstantiation(checker, type, own, onFailure, isSame) ||
    isDefaultInstantiation(checker, own, type, onFailure, isSame)
  );
}

/** Does an instance for `own`, which isn't {@link isForType `goal`'s own}, cover it? */
export function coverOf(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  { members, type }: Goal,
  own: ts.Type,
  onFailure: ScannerCheckerFailure
): boolean {
  const kind = oneKind(members);
  if (kind) {
    const isEnum = members.every((t) => enumTypeOf(checker, t) === own);
    const isWhole = (own.flags & WHOLE_PRIMITIVE) !== 0 && oneKind(membersOf(own)) === kind;
    if ((isEnum || isWhole) && onlyTakes(checker, tc)) return true;
  }
  return !!type && isTypeMatch(checker, type, own, onFailure);
}

/**
 * Is `a` declared as narrower than `b`: a class or interface that extends `b`'s, or `Kind<string>`
 * against `Kind<any>`? TypeScript assigns each of two such types to the other if they have the same
 * members.
 */
export function isDeclaredNarrower(checker: ts.TypeChecker, a: ts.Type, b: ts.Type): boolean {
  if (!a.symbol || !b.symbol) return false;
  if (a.symbol === b.symbol) {
    return (
      !mentionsFlags(checker, a, ts.TypeFlags.Any) && mentionsFlags(checker, b, ts.TypeFlags.Any)
    );
  }
  const seen = new Set<ts.Symbol>();
  const isUnder = (symbol: ts.Symbol): boolean => {
    if (symbol === b.symbol) return true;
    if (seen.has(symbol) || !(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface))) {
      return false;
    }
    seen.add(symbol);
    const bases = checker.getBaseTypes(checker.getDeclaredTypeOfSymbol(symbol) as ts.InterfaceType);
    return bases.some((base) => !!base.symbol && isUnder(base.symbol));
  };
  return isUnder(a.symbol);
}

// ============================================================================
// The second and later types of a generic instance
// ============================================================================

/**
 * `own`, one of the second and later types of a generic instance, where nothing has to be made for
 * it: a type parameter is what it stands for, and a type without any is itself.
 */
export function knownType(
  checker: ts.TypeChecker,
  own: ts.Type,
  params: readonly ts.Type[],
  bound: Bindings
): ts.Type | undefined {
  const isFixed = () =>
    isComparable(checker, own, params) && !params.some((p) => hasParameter(checker, own, p));
  return bound.get(own) ?? (isFixed() ? own : undefined);
}

/** How one of the later types of a generic instance is compared with what is `asked` for. */
interface Comparison {
  readonly checker: ts.TypeChecker;
  readonly params: readonly ts.Type[];
  readonly bound: Bindings;
  readonly asked: WantedArgument;
  /** The typeclass's members take such a value, rather than give one. */
  readonly taken: boolean;
}

/**
 * Would TypeScript take an instance with `own`, a type with parameters in it, where `type` is asked
 * for: `A[]` for a `readonly number[]`? No type can be made from `own`, so its parts are compared.
 * True where that can't tell: `output<S>` has to be worked out.
 */
function mayServe(how: Comparison, own: ts.Type, type: ts.Type): boolean {
  const { checker, params, bound, asked, taken } = how;
  const known = knownType(checker, own, params, bound);
  if (known) return fitsUse(checker, known, { ...asked, type }, taken);
  const { Any, Unknown, Instantiable, Object: ObjectType, Intersection } = ts.TypeFlags;
  if (type.flags & (Any | Unknown) || own.flags & Instantiable) return true;
  // Each member that comes has to be one of those that are taken.
  if (taken && type.isUnion()) return type.types.every((t) => mayServe(how, own, t));
  if (own.isUnion()) {
    return taken
      ? own.types.some((o) => mayServe(how, o, type))
      : own.types.every((o) => mayServe(how, o, type));
  }
  if (type.isUnion()) return type.types.some((t) => mayServe(how, own, t));
  return (type.flags & (ObjectType | Intersection)) !== 0 && membersMayServe(how, own, type);
}

/** {@link mayServe} for two types with members: none is missing, and each parameter agrees with what is in its place. */
function membersMayServe(how: Comparison, own: ts.Type, type: ts.Type): boolean {
  const { checker, bound, asked, taken } = how;
  const [needed, given] = taken ? [own, type] : [type, own];
  const isMissing = (p: ts.Symbol): boolean =>
    !(p.flags & ts.SymbolFlags.Optional) && !sameProperty(given, p);
  if (needed.getProperties().some(isMissing)) return false;
  if (needed.getCallSignatures().length > given.getCallSignatures().length) return false;
  // `Check<A>`, which only takes an `A`, serves for a narrower type.
  const isTaker =
    isTypeReference(own) &&
    isTypeReference(type) &&
    own.target === type.target &&
    onlyTakes(checker, own);
  let serves = true;
  matchTypeParameters(checker, own, type, (param, inPlace, isParameter) => {
    const is = bound.get(param);
    if (!is || !inPlace) return;
    const isServed = (into: boolean): boolean =>
      fitsUse(checker, is, { ...asked, type: inPlace }, into);
    const into = taken !== isTaker;
    // TypeScript lets the parameters of a method be wider or narrower.
    serves &&= isServed(into) || (isParameter && isServed(!into));
  });
  return serves;
}

/**
 * How well a generic instance fits `others`, the second and later types that are asked for: `K` of
 * `SetLike<Set<K>, K>`, which is `bound` by the first. Undefined if one doesn't fit.
 */
export function genericOtherFits(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  { head: { rest }, params }: GenericInstance,
  bound: Bindings,
  others: readonly WantedArgument[]
): readonly Fit[] | undefined {
  let allUses: readonly TypeParameterUses[] | undefined;
  const usesOf = (i: number) => () =>
    (allUses ??= typeParameterUses(checker, tc, undefined, undefined))[i + 1];
  const fits = others.map((asked, i): Fit | undefined => {
    const own = rest[i];
    if (!own) return 1;
    const known = knownType(checker, own, params, bound);
    if (known) return otherFit(checker, [known], usesOf(i), asked);
    const { type, by } = asked;
    if (!type) return 1;
    if (matchHead(checker, own, type, params, new Map(bound))) return 3;
    if (by === "written" && isComparable(checker, own, params)) return undefined;
    const seen = by === "nothing" ? [] : (usesOf(i)()?.seen ?? []);
    const uses = seen.length > 0 ? new Set(seen.map(({ taken }) => taken)) : [false];
    const isServed = (t: ts.Type): boolean =>
      [...uses].every((taken) => mayServe({ checker, params, bound, asked, taken }, own, t));
    return isServed(type) || isServed(widened(checker, asked).type!) ? 1 : undefined;
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
}
