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
import { aliased, getOrCreateWeak } from "@typesugar/core";
import { enumTypeOf, isDefaultInstantiation, isTypeMatch } from "./instance-resolver.js";
import type { ScannerCheckerFailure } from "./instance-scanner.js";
import { isOneType, isSameTupleShape } from "./one-type.js";
import { holdsNode, isTypeReference, namesOne } from "./type-arguments.js";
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

/** For the type itself. */
export const EXACT = 3;
/** For a type that covers it, and is the nearest to do so: the enum, or the base type, of a literal. */
export const NEAR = 2;
/** For any other type that covers it. */
export const COVERS = 1;
/** How well an instance fits a type. A greater one is better. */
export type Fit = typeof EXACT | typeof NEAR | typeof COVERS;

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
export const WHOLE_PRIMITIVE =
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.Boolean |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.ESSymbol;

export function membersOf(t: ts.Type): readonly ts.Type[] {
  return t.isUnion() ? t.types : [t];
}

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
export function onlyTakes(checker: ts.TypeChecker, { symbol }: TypeclassRef): boolean {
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
      read(aliased(checker, checker.getSymbolAtLocation(base.expression)), depth + 1);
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
  const isUnnamed = (n: ts.Node): boolean => ts.isThisTypeNode(n) || ts.isTypeQueryNode(n);
  return holdsNode(node, isUnnamed) || namesOne(checker, node, [own]);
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
  } else if (
    ts.isPropertySignature(node) ||
    ts.isParenthesizedTypeNode(node) ||
    ts.isNamedTupleMember(node) ||
    ts.isOptionalTypeNode(node) ||
    ts.isRestTypeNode(node) ||
    (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)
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
// The aliases that a type is written as
// ============================================================================

interface AliasUse {
  readonly symbol: ts.Symbol;
  readonly args: readonly ts.Type[];
}

interface AliasUses {
  /** `type Outcome = Either<string, number>` is `Outcome` and `Either<string, number>`. */
  readonly uses: readonly AliasUse[];
  /** The alias it names with an argument that has no type yet: see {@link aliasUsesOf}. */
  readonly end?: ts.Symbol;
}

const NO_ALIAS: AliasUses = { uses: [] };
const aliasUses = new WeakMap<ts.Type, AliasUses>();

/**
 * The aliases that `t` is a use of, following each to the alias that it names.
 * An argument that is one of the alias's own parameters is known there, and so
 * is one without any. `type Later<T> = Either<Error, T[]>` would need a new
 * type, `string[]` for `Later<string>`, so it stops there with an `end`.
 */
export function aliasUsesOf(checker: ts.TypeChecker, t: ts.Type): AliasUses {
  if (!t.aliasSymbol) return NO_ALIAS;
  const known = aliasUses.get(t);
  if (known) return known;
  const uses: AliasUse[] = [];
  let end: ts.Symbol | undefined;
  let next: AliasUse | undefined = { symbol: t.aliasSymbol, args: t.aliasTypeArguments ?? [] };
  while (next && !uses.some((u) => u.symbol === next!.symbol)) {
    uses.push(next);
    const { symbol, args }: Partial<AliasUse> = aliasNamedBy(checker, next) ?? {};
    if (!args) end = symbol;
    next = symbol && args ? { symbol, args } : undefined;
  }
  const all = { uses, end };
  aliasUses.set(t, all);
  return all;
}

/** The alias that an alias names, with its arguments, or without when one of those has no type yet. */
function aliasNamedBy(
  checker: ts.TypeChecker,
  { symbol, args }: AliasUse
): { readonly symbol: ts.Symbol; readonly args?: AliasUse["args"] } | undefined {
  const decl = symbol.declarations?.find(ts.isTypeAliasDeclaration);
  if (!decl) return undefined;
  let node = decl.type;
  while (ts.isParenthesizedTypeNode(node)) node = node.type;
  if (!ts.isTypeReferenceNode(node)) return undefined;
  const named = aliased(checker, checker.getSymbolAtLocation(node.typeName));
  if (!named || !(named.flags & ts.SymbolFlags.TypeAlias)) return undefined;
  const target = named.declarations?.find(ts.isTypeAliasDeclaration);
  if (!target) return undefined;
  /** The type that `written` stands for, with `given` in place of `params`. */
  const typeOf = (
    written: ts.TypeNode,
    params: readonly ts.TypeParameterDeclaration[],
    given: readonly (ts.Type | undefined)[]
  ): ts.Type | undefined => {
    const own = params.map((p) => checker.getSymbolAtLocation(p.name));
    const type = checker.getTypeFromTypeNode(written);
    const at = type.flags & ts.TypeFlags.TypeParameter ? own.indexOf(type.symbol) : -1;
    if (at >= 0) return given[at];
    return namesOne(checker, written, own) ? undefined : type;
  };
  const params = target.typeParameters ?? [];
  const given: (ts.Type | undefined)[] = [];
  for (const [i, param] of params.entries()) {
    const written = node.typeArguments?.[i];
    if (written) given.push(typeOf(written, decl.typeParameters ?? [], args));
    else given.push(param.default && typeOf(param.default, params, given));
  }
  const all = given.filter((t): t is ts.Type => t !== undefined);
  return { symbol: named, args: all.length === given.length ? all : undefined };
}

/**
 * Is `alias` declared where a type parameter of something else is in scope? In
 * `function make<T>() { type Local = { v: T } }`, a use of `Local` doesn't say
 * what its `T` is, so two of them can be two types.
 */
function isInGeneric(alias: ts.Symbol): boolean {
  const isOpen = (node: ts.Node | undefined): boolean =>
    !!node &&
    (("typeParameters" in node && (node.typeParameters as unknown[] | undefined) !== undefined) ||
      isOpen(node.parent));
  return alias.declarations?.some((d) => isOpen(d.parent)) ?? false;
}

/** The arguments of the first alias that both types are a use of. */
function sharedAlias(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type
): readonly [readonly ts.Type[], readonly ts.Type[]] | undefined {
  if (!a.aliasSymbol || !b.aliasSymbol) return undefined;
  const theirs = aliasUsesOf(checker, b).uses;
  for (const { symbol, args } of aliasUsesOf(checker, a).uses) {
    const other = theirs.find((u) => u.symbol === symbol);
    if (other && other.args.length === args.length && !isInGeneric(symbol))
      return [args, other.args];
  }
  return undefined;
}

// ============================================================================
// One type, however it is written
// ============================================================================

/** An object type that is written out, `{ v: string }`. */
function hasNoName(t: ts.Type): boolean {
  return !t.aliasSymbol && !!t.symbol && (t.symbol.flags & ts.SymbolFlags.TypeLiteral) !== 0;
}

/**
 * Is `a` the type `b`, however each is written? Another name for the same
 * fields isn't: an instance for it only covers this one.
 */
export function isSameType(checker: ts.TypeChecker, a: ts.Type, b: ts.Type, depth = 0): boolean {
  if (a === b) return true;
  if (depth > 20) return false;
  const all = (xs: readonly ts.Type[], ys: readonly ts.Type[]): boolean =>
    xs.length === ys.length && xs.every((x, i) => isSameType(checker, x, ys[i], depth + 1));
  const shared = sharedAlias(checker, a, b);
  if (shared && all(...shared)) return true;
  if (a.isUnion() || b.isUnion()) return isSameUnion(checker, membersOf(a), membersOf(b), depth);
  if (a.isIntersection() && b.isIntersection()) {
    return isSameUnion(checker, a.types, b.types, depth);
  }
  if (isTypeReference(a) && isTypeReference(b)) {
    // Two tuples can differ in their labels alone, and then have a target each.
    const isOne = a.target === b.target || isSameTuple(checker, a, b);
    return isOne && all(checker.getTypeArguments(a), checker.getTypeArguments(b));
  }
  if (hasNoName(a) && hasNoName(b)) return isOneType(checker, a, b);
  // `Record<string, number>` is `{ [key: string]: number }`.
  const x = entryOf(checker, a);
  const y = x && entryOf(checker, b);
  return !!y && all(x, y);
}

/** {@link isSameType} for two unions, or two intersections, by their members. */
function isSameUnion(
  checker: ts.TypeChecker,
  a: readonly ts.Type[],
  b: readonly ts.Type[],
  depth = 0
): boolean {
  return (
    a.length === b.length && a.every((x) => b.some((y) => isSameType(checker, x, y, depth + 1)))
  );
}

// ============================================================================
// Generic instances
// ============================================================================

/** Is the type parameter `param` in `t`, where {@link matchHead} would find it? */
export function hasParameter(checker: ts.TypeChecker, t: ts.Type, param: ts.Type): boolean {
  if (t === param) return true;
  const parts = [
    ...(t.aliasTypeArguments ?? []),
    ...(isTypeReference(t) ? checker.getTypeArguments(t).slice(0, arity(t)) : []),
  ];
  return parts.some((part) => part !== t && hasParameter(checker, part, param));
}

/** How many of a reference's type arguments its declaration has: a class or interface can carry its `this` as one more. */
function arity(t: ts.TypeReference): number {
  // TypeScript 7 gives a tuple's target no type parameters.
  const { elementFlags, typeParameters } = t.target as Partial<ts.TupleType>;
  return (elementFlags ?? typeParameters)?.length ?? 0;
}

function isSameTuple(checker: ts.TypeChecker, a: ts.TypeReference, b: ts.TypeReference): boolean {
  const isReadonly = ({ target }: ts.TypeReference): boolean => (target as ts.TupleType).readonly;
  return isSameTupleShape(checker, a, b) && isReadonly(a) === isReadonly(b);
}

/** Walks `head` and `goal` together, and gives each of `params` the type that is opposite it. */
export function matchHead(
  checker: ts.TypeChecker,
  head: ts.Type,
  goal: ts.Type,
  params: readonly ts.Type[],
  bound: Bindings
): boolean {
  if (params.includes(head)) {
    const before = bound.get(head);
    if (before) return isSameType(checker, before, goal);
    bound.set(head, goal);
    return true;
  }
  if (!params.some((p) => hasParameter(checker, head, p))) return isSameType(checker, head, goal);
  const all = (heads: readonly ts.Type[], goals: readonly ts.Type[]): boolean =>
    heads.length === goals.length &&
    heads.every((h, i) => matchHead(checker, h, goals[i], params, bound));
  const shared = sharedAlias(checker, head, goal);
  if (shared) return all(...shared);
  if (isTypeReference(head) && isTypeReference(goal)) {
    if (head.target !== goal.target && !isSameTuple(checker, head, goal)) return false;
    const [mine, theirs] = [head, goal].map((t) => checker.getTypeArguments(t).slice(0, arity(t)));
    return all(mine, theirs);
  }
  const index = indexOf(checker, goal);
  const entry = index && recordOf(checker, head);
  return !!entry && all(entry, index);
}

/** The keys and values of `Record<K, V>` or `{ [key: string]: V }`. */
const entryOf = (checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] | undefined =>
  indexOf(checker, t) ?? recordOf(checker, t);

/** `string` and `V` of a type that is only `{ [key: string]: V }`. */
function indexOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] | undefined {
  // Not an interface, which has a name. An alias of such a type is one too: `type Stock = { [sku: string]: number }`.
  if (!t.symbol || !(t.symbol.flags & ts.SymbolFlags.TypeLiteral)) return undefined;
  const [index, ...more] = checker.getIndexInfosOfType(t);
  if (!index || more.length > 0 || t.getProperties().length > 0) return undefined;
  return [index.keyType, index.type];
}

/**
 * `K` and `V` of `Record<K, V>`: an alias for `{ [P in K]: V }`, whichever it is. Asked last: with the
 * project's checker, the file that declares the alias is parsed for it, and `Record` is in `lib.es5.d.ts`.
 */
function recordOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] | undefined {
  if (!((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped)) return undefined;
  const args = t.aliasTypeArguments;
  const decl = t.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!args || !decl?.typeParameters || !ts.isMappedTypeNode(decl.type)) return undefined;
  const { typeParameter, type, questionToken, nameType } = decl.type;
  if (questionToken || nameType || !type || !typeParameter.constraint) return undefined;
  const given = [typeParameter.constraint, type].map((written) => {
    const of = checker.getTypeFromTypeNode(written);
    return args[decl.typeParameters!.findIndex((p) => checker.getTypeAtLocation(p) === of)];
  });
  return given.every((arg) => arg !== undefined) ? given : undefined;
}

/** The constraint of a type parameter as it is written: `A` for `B extends A`, which the checker reads as `unknown`. */
export function constraintOf(param: ts.Type): ts.TypeNode | undefined {
  return param.symbol?.declarations?.find(ts.isTypeParameterDeclaration)?.constraint;
}

/** Does what each parameter stands for meet its constraint? One is free of the others, or is another. */
function meetsConstraints(checker: ts.TypeChecker, bound: Bindings): boolean {
  for (const [param, type] of bound) {
    const written = constraintOf(param);
    if (!written) continue;
    const limit = checker.getTypeFromTypeNode(written);
    if (!checker.isTypeAssignableTo(type, bound.get(limit) ?? limit)) return false;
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

/** How well an instance for `own`, which isn't {@link isForType `goal`'s own}, covers it. */
export function coverOf(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  { members, type }: Goal,
  own: ts.Type,
  onFailure: ScannerCheckerFailure
): Exclude<Fit, typeof EXACT> | undefined {
  const kind = oneKind(members);
  if (kind) {
    const isEnum = members.every((t) => enumTypeOf(checker, t) === own);
    const isWhole = (own.flags & WHOLE_PRIMITIVE) !== 0 && oneKind(membersOf(own)) === kind;
    if ((isEnum || isWhole) && onlyTakes(checker, tc)) return isEnum ? NEAR : COVERS;
  }
  return type && isTypeMatch(checker, type, own, onFailure) ? COVERS : undefined;
}

/**
 * Is `a` more specific than `b`? `b` fits the type of `a` too, and not the
 * reverse: `Eq<Pair<A, string>>` against `Eq<Pair<A, B>>`.
 */
export function isMoreSpecific(checker: ts.TypeChecker, a: InstanceHead, b: InstanceHead): boolean {
  return !!bindingsFor(checker, b, a.type) && !bindingsFor(checker, a, b.type);
}

// ============================================================================
// Identity, unions and literals
// ============================================================================

/**
 * Are `a` and `b` the same type by identity: the same type object, or the
 * same declaring symbol (aliases resolved) with pairwise identical type
 * arguments? Never assignability or printed names.
 */
export function isSameTypeByIdentity(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  depth: number
): boolean {
  if (a === b) return true;
  if (depth > 8) return false;
  const symbolOf = (t: ts.Type) => aliased(checker, t.aliasSymbol ?? t.getSymbol());
  const sa = symbolOf(a);
  if (!sa || sa !== symbolOf(b)) return false;
  const argsOf = (t: ts.Type): readonly ts.Type[] =>
    t.aliasSymbol
      ? (t.aliasTypeArguments ?? [])
      : isTypeReference(t)
        ? checker.getTypeArguments(t)
        : [];
  const aa = argsOf(a);
  const ba = argsOf(b);
  return (
    aa.length === ba.length &&
    aa.every((t, i) => isSameTypeByIdentity(checker, t, ba[i], depth + 1))
  );
}

/**
 * Is every member of `type` (a union, or one type) a part of `union`? One of its members, by
 * identity, so that an enum and `number` never match each other, or a value that a type guard
 * says more about (`s is BigCircle`).
 */
export function isPartOfUnion(checker: ts.TypeChecker, type: ts.Type, union: ts.Type): boolean {
  if (!union.isUnion()) return false;
  const members = type.isUnion() ? type.types : [type];
  const { Object: ObjectType, Intersection } = ts.TypeFlags;
  return members.every((m) =>
    union.types.some(
      (u) =>
        isSameTypeByIdentity(checker, m, u, 0) ||
        ((m.flags & (ObjectType | Intersection)) !== 0 && checker.isTypeAssignableTo(m, u))
    )
  );
}

/** The types to look for, for a value of type `type`: `"a"`, and then `string`. */
export function typesToTry(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  return [...new Set([type, checker.getBaseTypeOfLiteralType(type)])];
}
