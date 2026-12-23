/**
 * The members of a union and the field that tells them apart: one rule for
 * `@derive`, `derived<…>()` and the unions inside a cloned value.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

/** A member of a union, and its name as written (none for `{ … }`). */
export interface UnionMember {
  readonly type: ts.Type;
  readonly name?: string;
}

/**
 * The members of the union `node` in the order they are written, an aliased
 * union (`type All = Shape | Text`) replaced by its own members. `type.types`
 * is in the order the checker first met the types, which depends on the rest
 * of the program.
 */
export function writtenUnionMembers(checker: ts.TypeChecker, node: ts.TypeNode): UnionMember[] {
  return membersOfNode(checker, node, []);
}

/** `open`: the aliases that are being read, which end at themselves. */
function membersOfNode(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  open: readonly ts.TypeAliasDeclaration[]
): UnionMember[] {
  const members: UnionMember[] = [];
  const add = (type: ts.Type, name?: string): void => {
    if (!members.some((m) => m.type === type)) members.push({ type, name });
  };
  const visit = (n: ts.TypeNode): void => {
    if (ts.isParenthesizedTypeNode(n)) return visit(n.type);
    if (ts.isUnionTypeNode(n)) return n.types.forEach(visit);
    const type = checker.getTypeFromTypeNode(n);
    const name = ts.isTypeReferenceNode(n) ? entityText(n.typeName) : undefined;
    if (!type.isUnion()) return add(type, name);
    // By the name written: in `type R<T> = AB<T>` the checker calls `AB<T>` an `R<T>`.
    const alias = aliasNamedBy(checker, n) ?? unionAlias(type);
    if (!alias || open.includes(alias)) return type.types.forEach((t) => add(t));
    if (alias.typeParameters) {
      const args = ts.isTypeReferenceNode(n)
        ? n.typeArguments?.map((a) => checker.getTypeFromTypeNode(a))
        : type.aliasTypeArguments;
      return orderedMembers(checker, type, alias, args, open).forEach((t) => add(t));
    }
    for (const m of membersOfNode(checker, alias.type, [...open, alias])) add(m.type, m.name);
    type.types.forEach((t) => add(t));
  };
  visit(node);
  // The checker leaves `never` out of a union, and `null` where it isn't checked for.
  const whole = checker.getTypeFromTypeNode(node);
  const dropped = (t: ts.Type): boolean =>
    (t.flags & ts.TypeFlags.Never) !== 0 ||
    ((t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0 &&
      !(whole.isUnion() && whole.types.includes(t)));
  return members.filter((m) => !dropped(m.type));
}

/** The members of `type` in the order {@link writtenUnionMembers} gives. */
export function unionMembers(checker: ts.TypeChecker, type: ts.UnionType): readonly ts.Type[] {
  const alias = unionAlias(type);
  return alias ? orderedMembers(checker, type, alias, type.aliasTypeArguments, []) : type.types;
}

/** {@link unionMembers} of a `type` that is `alias` with the arguments `aliasArgs`. */
function orderedMembers(
  checker: ts.TypeChecker,
  type: ts.UnionType,
  alias: ts.TypeAliasDeclaration,
  aliasArgs: readonly ts.Type[] | undefined,
  open: readonly ts.TypeAliasDeclaration[]
): readonly ts.Type[] {
  const written = membersOfNode(checker, alias.type, [...open, alias]).map((m) => m.type);
  // `Result<number>` has `Ok<number>` where its declaration has `Ok<T>`, and
  // `Box<"b", number>` where it has `Box<"a", T> | Box<"b", T>`.
  const args = (t: ts.Type): readonly ts.Type[] =>
    (t.flags & ts.TypeFlags.Object) !== 0 &&
    ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
      ? checker.getTypeArguments(t as ts.TypeReference)
      : (t.aliasTypeArguments ?? []);
  const given = new Map<ts.Type, ts.Type>();
  alias.typeParameters?.forEach((p, i) => {
    const arg = aliasArgs?.[i] ?? (p.default && checker.getTypeFromTypeNode(p.default));
    if (arg) given.set(checker.getTypeAtLocation(p), arg);
  });
  const parts = (t: ts.Type): readonly ts.Type[] => (t.isUnion() ? t.types : [t]);
  // The pairs compared so far, by `w`. A recursive type leads back to a pair
  // that is still open, which then says nothing against it.
  const compared = new Map<ts.Type, Map<ts.Type, boolean>>();
  /**
   * Is `t` what the written type `w` is, with the alias's arguments put in?
   * Cut off at a depth, since `Tree<T[]>` in `Tree<T>` never repeats.
   */
  const instantiates = (t: ts.Type, w: ts.Type, depth = 0): boolean => {
    if (depth > 8) return true;
    const results = compared.get(w) ?? new Map<ts.Type, boolean>();
    compared.set(w, results);
    const known = results.get(t);
    if (known !== undefined) return known;
    results.set(t, true);
    const result = compare(t, w, depth + 1);
    results.set(t, result);
    return result;
  };
  const compare = (t: ts.Type, w: ts.Type, depth: number): boolean => {
    const arg = given.get(w) ?? w;
    if (arg === t) return true;
    if (w.aliasSymbol && w.aliasSymbol === t.aliasSymbol && w.aliasTypeArguments) {
      return w.aliasTypeArguments.every((a, i) =>
        instantiates(t.aliasTypeArguments?.[i] ?? a, a, depth)
      );
    }
    if (w.isUnion()) {
      const written = w.types.flatMap((m) => parts(given.get(m) ?? m));
      const all = parts(t);
      return (
        written.every((m) => all.some((a) => instantiates(a, m, depth))) &&
        all.every((a) => written.some((m) => instantiates(a, m, depth)))
      );
    }
    if (t.symbol === undefined || w.symbol !== t.symbol) return false;
    const own = args(t);
    const writtenArgs = args(w);
    return writtenArgs.length > 0 && writtenArgs.every((a, i) => instantiates(own[i], a, depth));
  };
  const position = (t: ts.Type): number => {
    const same = written.indexOf(t);
    if (same >= 0) return same;
    const exact = written.findIndex((w) => instantiates(t, w));
    if (exact >= 0) return exact;
    const generic = written.findIndex((w) => t.symbol !== undefined && w.symbol === t.symbol);
    return generic >= 0 ? generic : written.length;
  };
  return [...type.types].sort((a, b) => position(a) - position(b));
}

function unionAlias(type: ts.Type): ts.TypeAliasDeclaration | undefined {
  const alias = type.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration);
  return alias && !isSyntheticNode(alias) ? alias : undefined;
}

/** The type alias that a reference names, through imports. */
function aliasNamedBy(
  checker: ts.TypeChecker,
  node: ts.TypeNode
): ts.TypeAliasDeclaration | undefined {
  if (!ts.isTypeReferenceNode(node) || isSyntheticNode(node)) return undefined;
  let symbol = checker.getSymbolAtLocation(node.typeName);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol?.declarations?.find(ts.isTypeAliasDeclaration);
}

function entityText(name: ts.EntityName): string {
  return ts.isIdentifier(name) ? name.text : `${entityText(name.left)}.${name.right.text}`;
}

/** What to do about a union that {@link unionDiscriminant} finds nothing for. */
export const DISCRIMINANT_HELP =
  "Give every member a required field with a string-literal type, and a different value in each.";

/** The field that tells a union's members apart, with each member's value of it. */
export interface Discriminant {
  readonly name: string;
  readonly tags: readonly string[];
}

/**
 * The first field, in the order the first member declares them, that is a
 * required string literal in every member and has a different value in each.
 * Its name doesn't matter. Otherwise why there is none, for an error.
 */
export function unionDiscriminant(
  checker: ts.TypeChecker,
  members: readonly ts.Type[]
): Discriminant | { readonly problem: string } {
  let missing: string | undefined;
  let repeats: string | undefined;
  for (const field of members[0]?.getProperties() ?? []) {
    const values = members.map((m) => stringLiteralField(checker, m, field));
    if (values[0] === undefined) continue;
    const without = values.indexOf(undefined);
    if (without >= 0) {
      missing ??= `\`${field.name}\` isn't a required string literal in ${memberName(checker, members[without])}`;
      continue;
    }
    const tags = values as string[];
    const repeated = tags.findIndex((tag, i) => tags.indexOf(tag) !== i);
    if (repeated < 0) return { name: field.name, tags };
    const first = members[tags.indexOf(tags[repeated])];
    repeats ??=
      `\`${field.name}\` is ${JSON.stringify(tags[repeated])} in both ` +
      `${memberName(checker, first)} and ${memberName(checker, members[repeated])}`;
  }
  return {
    problem: repeats ?? missing ?? "its members have no string-literal field in common",
  };
}

/** The value of `field` in `member` when it is a required string literal there. */
function stringLiteralField(
  checker: ts.TypeChecker,
  member: ts.Type,
  field: ts.Symbol
): string | undefined {
  // A `unique symbol` key or a `#private` name isn't read as `value.name`.
  if (/^__[@#]/.test(field.escapedName as string)) return undefined;
  const own = member.getProperty(field.name);
  if (!own || own.flags & ts.SymbolFlags.Optional) return undefined;
  const type = checker.getTypeOfSymbol(own);
  return type.isStringLiteral() ? type.value : undefined;
}

function memberName(checker: ts.TypeChecker, type: ts.Type): string {
  const text = checker.typeToString(type);
  return text.startsWith("{") ? `\`${text}\`` : text;
}
