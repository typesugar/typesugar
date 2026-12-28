/**
 * Are two types one, however each is written? By identity, not assignability, which would equate
 * an enum with `number` and two interfaces of one shape: the checker has one object for a type,
 * but another for each place that a tuple with labels, `{ s: string }` or an alias is written.
 */

import * as ts from "typescript";
import { aliased, isMappedType } from "@typesugar/core";
import { isOneType, isSameTupleShape } from "./one-type.js";
import { namesOne } from "./type-arguments.js";

/** Is `type` an instantiation of a generic interface, class, array or tuple? */
export function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

/**
 * `Money`, for `this` in the class `Money`: TypeScript has a type parameter for it, which no
 * instance is for. Any other type as it is.
 */
export function withoutThis(checker: ts.TypeChecker, type: ts.Type): ts.Type {
  const { Class } = ts.SymbolFlags;
  const isThis =
    !!(type.flags & ts.TypeFlags.TypeParameter) && !!((type.getSymbol()?.flags ?? 0) & Class);
  return (isThis && checker.getBaseConstraintOfType(type)) || type;
}

export function membersOf(t: ts.Type): readonly ts.Type[] {
  return t.isUnion() ? t.types : [t];
}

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
export function sharedAlias(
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

/** An object or function type without a declared name: `{ v: string }`, or that of a literal or a function. */
function hasNoName({ aliasSymbol, symbol }: ts.Type): boolean {
  const { TypeLiteral, ObjectLiteral, Function, Method } = ts.SymbolFlags;
  const nameless = TypeLiteral | ObjectLiteral | Function | Method;
  return !aliasSymbol && ((symbol?.flags ?? 0) & nameless) !== 0;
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
  const [x, y] = [
    recordOf(checker, a) ?? indexOf(checker, a),
    recordOf(checker, b) ?? indexOf(checker, b),
  ];
  return !!x && !!y && all(x, y);
}

/** {@link isSameType} for two unions, or two intersections, by their members. */
export function isSameUnion(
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
// Types that are written in two ways
// ============================================================================

export function isSameTuple(
  checker: ts.TypeChecker,
  a: ts.TypeReference,
  b: ts.TypeReference
): boolean {
  const isReadonly = ({ target }: ts.TypeReference): boolean => (target as ts.TupleType).readonly;
  return isSameTupleShape(checker, a, b) && isReadonly(a) === isReadonly(b);
}

/** `string` and `V` of a type that is only `{ [key: string]: V }`. */
export function indexOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] | undefined {
  // Not an interface, which has a name. An alias of such a type is one too: `type Stock = { [sku: string]: number }`.
  if (!t.symbol || !(t.symbol.flags & ts.SymbolFlags.TypeLiteral)) return undefined;
  const [index, ...more] = checker.getIndexInfosOfType(t);
  if (!index || more.length > 0 || t.getProperties().length > 0) return undefined;
  return [index.keyType, index.type];
}

/** `K` and `V` of `Record<K, V>`: an alias for `{ [P in K]: V }`, whichever it is. */
export function recordOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] | undefined {
  // For another alias, the file that declares it needn't be parsed (PEP-072).
  if (!isMappedType(t)) return undefined;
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
