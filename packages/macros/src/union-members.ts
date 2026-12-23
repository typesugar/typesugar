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
  const type = checker.getTypeFromTypeNode(node);
  const written = writtenIn(checker, node, OUTERMOST);
  return type.isUnion()
    ? placeMembers(checker, type.types, written).members
    : [{ type, name: written.length === 1 ? written[0].name : undefined }];
}

/** The members of `type` in the order {@link writtenUnionMembers} gives. */
export function unionMembers(checker: ts.TypeChecker, type: ts.UnionType): readonly ts.Type[] {
  const { members } = placeMembers(checker, type.types, writtenAs(checker, type, OUTERMOST));
  return members.map((m) => m.type);
}

/**
 * The members of `type` that no declaration puts in an order, such as those
 * of `Exclude<Level, High>`. {@link unionMembers} has them in the checker's.
 */
export function unwrittenMembers(checker: ts.TypeChecker, type: ts.UnionType): readonly ts.Type[] {
  return placeMembers(checker, type.types, writtenAs(checker, type, OUTERMOST)).unplaced;
}

/**
 * What stands at one place of a written union: one member, or, with neither
 * `type` nor `tags`, members that can't be read from the declaration.
 */
interface Written extends Partial<UnionMember> {
  /** Its string-literal fields. In a generic type they identify it where `type` doesn't. */
  readonly tags: ReadonlyMap<string, string>;
}

const UNREADABLE: Written = { tags: new Map() };

/** Where a type node is read. */
interface Scope {
  /** What each type parameter stands for: a node to read in its own scope, or a type. */
  readonly args: ReadonlyMap<ts.Type, { readonly of: ts.TypeNode | ts.Type; readonly in: Scope }>;
  /** The aliases that are being read, which end at themselves. */
  readonly open: readonly ts.TypeAliasDeclaration[];
}

const OUTERMOST: Scope = { args: new Map(), open: [] };

function writtenIn(checker: ts.TypeChecker, node: ts.TypeNode, scope: Scope): readonly Written[] {
  if (ts.isParenthesizedTypeNode(node)) return writtenIn(checker, node.type, scope);
  if (ts.isUnionTypeNode(node)) return node.types.flatMap((n) => writtenIn(checker, n, scope));
  const type = checker.getTypeFromTypeNode(node);
  const arg = scope.args.get(type);
  if (arg) return writtenOf(checker, arg.of, arg.in);

  const reference = referencedName(node);
  const name = reference && entityText(reference);
  let parts: readonly Written[] | undefined;
  // By the name written: in `type R<T> = AB<T>` the checker calls `AB<T>` an `R<T>`.
  const alias = aliasNamedBy(checker, node);
  if (alias) {
    parts = writtenInAlias(checker, alias, (node as ts.NodeWithTypeArguments).typeArguments, scope);
  } else if (ts.isIntersectionTypeNode(node)) {
    parts = node.types
      .map((n) => writtenIn(checker, n, scope))
      .reduce((all, next) => all.flatMap((a) => next.flatMap((b) => bothOf(a, b))));
  } else if (ts.isMappedTypeNode(node)) {
    const mapped = mappedOver(checker, node);
    const over = mapped && scope.args.get(mapped);
    parts = over && writtenOf(checker, over.of, over.in).map(({ tags }) => ({ tags }));
  }
  if (type.isUnion()) return parts ?? writtenAs(checker, type, scope);
  // With its parameters filled in, a type that isn't a union here can be one.
  const generic = scope.args.size > 0;
  if (generic && parts && parts.length !== 1) return parts;
  const tags = new Map([...(parts?.[0]?.tags ?? []), ...stringLiterals(checker, type, scope)]);
  return [{ type, name: generic ? undefined : name, tags }];
}

/** {@link writtenIn}, for a type that may come without the node that wrote it. */
function writtenOf(
  checker: ts.TypeChecker,
  of: ts.TypeNode | ts.Type,
  scope: Scope
): readonly Written[] {
  return "kind" in of ? writtenIn(checker, of, scope) : writtenAs(checker, of, scope);
}

/** What the declaration of the alias that `type` was made by says. */
function writtenAs(checker: ts.TypeChecker, type: ts.Type, scope: Scope): readonly Written[] {
  if (!type.isUnion()) return [{ type, tags: stringLiterals(checker, type, scope) }];
  const alias = type.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!alias || isSyntheticNode(alias)) return [UNREADABLE];
  return writtenInAlias(checker, alias, type.aliasTypeArguments, scope);
}

function writtenInAlias(
  checker: ts.TypeChecker,
  alias: ts.TypeAliasDeclaration,
  given: readonly (ts.TypeNode | ts.Type)[] | undefined,
  scope: Scope
): readonly Written[] {
  if (scope.open.includes(alias)) return [UNREADABLE];
  const args = new Map<ts.Type, { of: ts.TypeNode | ts.Type; in: Scope }>();
  const inside: Scope = { args, open: [...scope.open, alias] };
  alias.typeParameters?.forEach((p, i) => {
    const arg = given?.[i];
    // A default can name the parameters before it.
    const value = arg ? { of: arg, in: scope } : p.default && { of: p.default, in: inside };
    if (value) args.set(checker.getTypeAtLocation(p), value);
  });
  return writtenIn(checker, alias.type, inside);
}

/** The member that is both, unless a field would need two values at once. */
function bothOf(a: Written, b: Written): Written[] {
  for (const [field, value] of a.tags) if ((b.tags.get(field) ?? value) !== value) return [];
  return [{ tags: new Map([...a.tags, ...b.tags]) }];
}

/**
 * The type parameter `T` of `{ [P in keyof T]: T[P] }`, which the checker
 * applies to each member of a union, and which leaves the fields' types alone.
 */
function mappedOver(checker: ts.TypeChecker, node: ts.MappedTypeNode): ts.Type | undefined {
  const keys = node.typeParameter.constraint;
  if (!keys || !ts.isTypeOperatorNode(keys) || keys.operator !== ts.SyntaxKind.KeyOfKeyword) {
    return undefined;
  }
  const over = checker.getTypeFromTypeNode(keys.type);
  const field = node.type;
  return !node.nameType &&
    field &&
    ts.isIndexedAccessTypeNode(field) &&
    checker.getTypeFromTypeNode(field.objectType) === over &&
    checker.getTypeFromTypeNode(field.indexType).symbol ===
      checker.getSymbolAtLocation(node.typeParameter.name)
    ? over
    : undefined;
}

/** The fields of `type` whose type is one string, in a scope that may supply it. */
function stringLiterals(
  checker: ts.TypeChecker,
  type: ts.Type,
  scope: Scope
): ReadonlyMap<string, string> {
  const valueOf = (t: ts.Type, s: Scope): string | undefined => {
    if (t.isStringLiteral()) return t.value;
    const arg = s.args.get(t);
    if (!arg) return undefined;
    return valueOf("kind" in arg.of ? checker.getTypeFromTypeNode(arg.of) : arg.of, arg.in);
  };
  const out = new Map<string, string>();
  for (const field of type.getProperties()) {
    const value = valueOf(checker.getTypeOfSymbol(field), scope);
    if (value !== undefined) out.set(field.name, value);
  }
  return out;
}

/** `types` in the order of `written`, and those of them it has no place for. */
function placeMembers(
  checker: ts.TypeChecker,
  types: readonly ts.Type[],
  written: readonly Written[]
): { members: UnionMember[]; unplaced: readonly ts.Type[] } {
  const places = new Map<ts.Type, number>();
  written.forEach((w, i) => {
    if (w.type && types.includes(w.type) && !places.has(w.type)) places.set(w.type, i);
  });
  // A field whose value differs in every member says which one a written one is.
  const own = new Map(types.map((t) => [t, stringLiterals(checker, t, OUTERMOST)]));
  for (const field of own.get(types[0])?.keys() ?? []) {
    if (places.size === types.length) break;
    const byValue = new Map(types.map((t) => [own.get(t)!.get(field), t]));
    if (byValue.size !== types.length || byValue.has(undefined)) continue;
    written.forEach((w, i) => {
      const type = w.tags.has(field) ? byValue.get(w.tags.get(field)) : undefined;
      if (type && !places.has(type)) places.set(type, i);
    });
  }
  // One left on each side belong together; more than one have no order.
  let unplaced = types.filter((t) => !places.has(t));
  const taken = new Set(places.values());
  const left = written.flatMap((_, i) => (taken.has(i) ? [] : [i]));
  if (unplaced.length === 1 && left.length === 1) {
    places.set(unplaced[0], left[0]);
    unplaced = [];
  }
  const place = (t: ts.Type): number => places.get(t) ?? left[0] ?? written.length;
  const members = [...types].sort((a, b) => place(a) - place(b));
  return {
    members: members.map((type) => {
      const w = written[place(type)];
      return { type, name: w?.type === type ? w.name : undefined };
    }),
    unplaced,
  };
}

/** The name in `All<T>`, `Shapes.All` or `import("./shapes").All`. */
function referencedName(node: ts.TypeNode): ts.EntityName | undefined {
  if (ts.isTypeReferenceNode(node)) return node.typeName;
  return ts.isImportTypeNode(node) && !node.isTypeOf ? node.qualifier : undefined;
}

/** The type alias that a reference names, through imports. */
function aliasNamedBy(
  checker: ts.TypeChecker,
  node: ts.TypeNode
): ts.TypeAliasDeclaration | undefined {
  const name = referencedName(node);
  if (!name || isSyntheticNode(node)) return undefined;
  let symbol = checker.getSymbolAtLocation(name);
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
    repeats ??= sameTag(checker, field.name, tags[repeated], first, members[repeated]);
  }
  return {
    problem: repeats ?? missing ?? "its members have no string-literal field in common",
  };
}

/** Why `field` doesn't tell two members apart, and, with `differ`, why that matters. */
export function sameTag(
  checker: ts.TypeChecker,
  field: string,
  tag: string,
  first: ts.Type,
  second: ts.Type,
  differ = false
): string {
  return (
    `\`${field}\` is ${JSON.stringify(tag)} in both ` +
    `${memberName(checker, first)} and ${memberName(checker, second)}` +
    (differ ? `, ${difference(checker, first, second)}` : "")
  );
}

/** How two members that need different code differ. */
function difference(checker: ts.TypeChecker, first: ts.Type, second: ts.Type): string {
  for (const [has, lacks] of [
    [second, first],
    [first, second],
  ]) {
    const field = has
      .getProperties()
      .find((p) => !(p.flags & ts.SymbolFlags.Method) && !lacks.getProperty(p.name));
    if (field) {
      return `and only ${memberName(checker, has)} has \`${checker.symbolToString(field)}\``;
    }
  }
  return "which differ in their fields or their instances";
}

/**
 * The string-literal fields of all `members`, the one that divides them into
 * the most groups first, for a union that {@link unionDiscriminant} finds
 * nothing for. Code that switches on one must be right for every member of a
 * group. `optional`: a value may lack the field, though its type doesn't say
 * so without `strictNullChecks`; left out when `required`.
 */
export function sharedDiscriminants(
  checker: ts.TypeChecker,
  members: readonly ts.Type[],
  required = true
): Array<Discriminant & { readonly optional: boolean }> {
  const found: Array<Discriminant & { readonly optional: boolean }> = [];
  for (const field of members[0]?.getProperties() ?? []) {
    const tags = members.map((m) => stringLiteralField(checker, m, field, required));
    if (tags.includes(undefined)) continue;
    const optional = members.some(
      (m) => (m.getProperty(field.name)!.flags & ts.SymbolFlags.Optional) !== 0
    );
    found.push({ name: field.name, tags: tags as string[], optional });
  }
  const groups = (d: Discriminant): number => new Set(d.tags).size;
  return found.sort((a, b) => groups(b) - groups(a));
}

/** The value of `field` in `member` when it is a (`required`) string literal there. */
function stringLiteralField(
  checker: ts.TypeChecker,
  member: ts.Type,
  field: ts.Symbol,
  required = true
): string | undefined {
  // A `unique symbol` key or a `#private` name isn't read as `value.name`.
  if (/^__[@#]/.test(field.escapedName as string)) return undefined;
  const own = member.getProperty(field.name);
  if (!own || (required && own.flags & ts.SymbolFlags.Optional)) return undefined;
  const type = checker.getTypeOfSymbol(own);
  return type.isStringLiteral() ? type.value : undefined;
}

function memberName(checker: ts.TypeChecker, type: ts.Type): string {
  const text = checker.typeToString(type);
  return text.startsWith("{") ? `\`${text}\`` : text;
}
