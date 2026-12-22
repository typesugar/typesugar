/**
 * What an `@opaque` type's declarations say about its representation, the type
 * its tag names: which members it has, whether `value` reads it, and which
 * constructors return their argument as it is.
 *
 * The two kinds of erasure have opposite defaults:
 *
 * - **A constructor call or a constant** left as written is always right, so
 *   one is erased only when nothing else can be meant. A `.d.ts` has no body to
 *   read, and no signature says what a function does (`Some<A>(a: A)` can test,
 *   copy or record its argument), so there the author says it, with
 *   `@opaque-identity`.
 * - **A read of `value`** left as written gives `undefined`, unless the value
 *   has such a member. So it is erased, unless the representation declares a
 *   `value` of its own that the type can be of.
 *
 * The tag's type is text. Parsed, it has no positions and is in no program, so
 * the checker can't be asked for its type: it is taken apart down to names,
 * which the checker resolves where the type is declared (symbol identity, never
 * a comparison of names). Nothing here makes a type to write.
 */

import * as ts from "typescript";
import { canonicalSymbol } from "./type-node-scope.js";
import { parseTypeText } from "./underlying-type.js";

/** On a constructor of an `@opaque` type: its author's word that it only returns its argument. */
export const OPAQUE_IDENTITY_TAG = "opaque-identity";

type OpaqueDeclaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;

// ---------------------------------------------------------------------------
// What a type node of the tag stands for
// ---------------------------------------------------------------------------

/** Where a type node is read: what its names mean, and what its type parameters stand for. */
export interface RepresentationScope {
  readonly declaration: ts.Node;
  /** What the declaration's type parameter `i` is here; undefined when that isn't known. */
  argument(i: number): Meaning | undefined;
}

/** A type of the checker's, or a node of the tag's with where it is read. */
export type Meaning =
  | { readonly type: ts.Type }
  | { readonly node: ts.TypeNode; readonly scope: RepresentationScope };

/** How deep types are taken apart. Past it nothing is known. */
const MAX_DEPTH = 20;

/**
 * Follows `node` through parentheses, `readonly`, type parameters and aliases
 * to a type of the checker's or to a node with parts of its own. Undefined for
 * a name that means nothing where it is read.
 */
function meaningOf(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  scope: RepresentationScope
): Meaning | undefined {
  for (let step = 0; step < MAX_DEPTH; step++) {
    if (ts.isParenthesizedTypeNode(node)) {
      node = node.type;
      continue;
    }
    if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
      node = node.type;
      continue;
    }
    if (ts.isTypeQueryNode(node)) {
      const symbol = resolveName(checker, node.exprName, scope.declaration, ts.SymbolFlags.Value);
      return symbol && { type: checker.getTypeOfSymbol(symbol) };
    }
    if (ts.isIndexedAccessTypeNode(node)) {
      const { indexType } = node;
      const object = meaningOf(checker, node.objectType, scope);
      if (!object || !ts.isLiteralTypeNode(indexType)) return undefined;
      const { literal } = indexType;
      if (!ts.isStringLiteral(literal) && !ts.isNumericLiteral(literal)) return undefined;
      const [member] = membersOf(checker, object, literal.text);
      return member;
    }
    if (!ts.isTypeReferenceNode(node)) {
      const type = keywordOrLiteral(checker, node);
      return type ? { type } : { node, scope };
    }
    const index = parameterIndex(node, scope);
    if (index >= 0) return scope.argument(index);
    // The names the tag uses mean what they do at the declaration.
    const symbol = resolveName(checker, node.typeName, scope.declaration, ts.SymbolFlags.Type);
    if (!symbol) return undefined;
    const alias = symbol.declarations?.find(ts.isTypeAliasDeclaration);
    if (!alias?.typeParameters || !node.typeArguments) {
      return { type: checker.getDeclaredTypeOfSymbol(symbol) };
    }
    // `Readonly<Point>`: the alias's own type, over its arguments.
    const args = node.typeArguments;
    const outer = scope;
    scope = {
      declaration: alias,
      argument: (i) => args[i] && meaningOf(checker, args[i], outer),
    };
    node = alias.type;
  }
  return undefined;
}

/** Which of the scope's type parameters `node` is, or -1. */
function parameterIndex(node: ts.TypeReferenceNode, scope: RepresentationScope): number {
  const { typeName } = node;
  const { typeParameters } = scope.declaration as ts.InterfaceDeclaration;
  return ts.isIdentifier(typeName)
    ? (typeParameters ?? []).findIndex((p) => p.name.text === typeName.text)
    : -1;
}

/** The declaration `name` means at `location`; for `a.b`, `b` of the module or namespace `a`. */
function resolveName(
  checker: ts.TypeChecker,
  name: ts.EntityName,
  location: ts.Node,
  meaning: ts.SymbolFlags
): ts.Symbol | undefined {
  let symbol: ts.Symbol | undefined;
  if (ts.isIdentifier(name)) {
    symbol = checker.resolveName(name.text, location, meaning, false);
  } else {
    const container = resolveName(checker, name.left, location, ts.SymbolFlags.Namespace);
    symbol =
      container &&
      checker
        .getExportsOfModule(container)
        .find((s) => s.name === name.right.text && canonicalSymbol(checker, s).flags & meaning);
  }
  return symbol && canonicalSymbol(checker, symbol);
}

function keywordOrLiteral(checker: ts.TypeChecker, node: ts.TypeNode): ts.Type | undefined {
  switch (node.kind) {
    case ts.SyntaxKind.NumberKeyword:
      return checker.getNumberType();
    case ts.SyntaxKind.StringKeyword:
      return checker.getStringType();
    case ts.SyntaxKind.BooleanKeyword:
      return checker.getBooleanType();
    case ts.SyntaxKind.BigIntKeyword:
      return checker.getBigIntType();
    case ts.SyntaxKind.SymbolKeyword:
      return checker.getESSymbolType();
    case ts.SyntaxKind.UndefinedKeyword:
    case ts.SyntaxKind.VoidKeyword:
      return checker.getUndefinedType();
    case ts.SyntaxKind.UnknownKeyword:
      return checker.getUnknownType();
    case ts.SyntaxKind.AnyKeyword:
      return checker.getAnyType();
    case ts.SyntaxKind.NeverKeyword:
      return checker.getNeverType();
  }
  if (!ts.isLiteralTypeNode(node)) return undefined;
  const { literal } = node;
  if (literal.kind === ts.SyntaxKind.NullKeyword) return checker.getNullType();
  if (literal.kind === ts.SyntaxKind.TrueKeyword) return checker.getTrueType();
  if (literal.kind === ts.SyntaxKind.FalseKeyword) return checker.getFalseType();
  if (ts.isStringLiteralLike(literal)) return checker.getStringLiteralType(literal.text);
  if (ts.isNumericLiteral(literal)) return checker.getNumberLiteralType(Number(literal.text));
  if (ts.isPrefixUnaryExpression(literal) && ts.isNumericLiteral(literal.operand)) {
    return checker.getNumberLiteralType(-Number(literal.operand.text));
  }
  return ts.isBigIntLiteral(literal) ? checker.getBigIntType() : undefined;
}

// ---------------------------------------------------------------------------
// Does it have a member?
// ---------------------------------------------------------------------------

/**
 * Has a value of the type a property of this name? `"open"`: any name may be
 * one (`any`, an index signature), and the type declares none of this name.
 * Undefined: the type couldn't be read.
 */
export type HasMember = boolean | "open" | undefined;

function nameOf(name: ts.PropertyName | ts.BindingName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)
    ? name.expression.text
    : undefined;
}

function typeHasMember(checker: ts.TypeChecker, type: ts.Type, name: string): HasMember {
  if (type.flags & ts.TypeFlags.Any) return "open";
  if (checker.getPropertyOfType(type, name)) return true;
  return checker.getIndexInfosOfType(type).some((i) => i.keyType === checker.getStringType())
    ? "open"
    : false;
}

/** The answer for a union: every member has it, or one is known not to. */
function inEvery(parts: readonly HasMember[]): HasMember {
  if (parts.includes(false)) return false;
  return parts.includes(undefined) ? undefined : parts.includes("open") ? "open" : true;
}

/** The answer for an intersection: one part has it. */
function inSome(parts: readonly HasMember[]): HasMember {
  if (parts.includes(true)) return true;
  return parts.includes(undefined) ? undefined : parts.includes("open") ? "open" : false;
}

/** Has a value of `node`, a type of the tag's, a property `name`? */
export function representationHas(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  name: string,
  scope: RepresentationScope
): HasMember {
  return hasMember(checker, meaningOf(checker, node, scope), name, inEvery);
}

function hasMember(
  checker: ts.TypeChecker,
  meaning: Meaning | undefined,
  name: string,
  /** What a union's members make: {@link inEvery}, or {@link inSome} for "may it have one". */
  ofUnion: (parts: readonly HasMember[]) => HasMember,
  depth = 0
): HasMember {
  if (!meaning || depth > MAX_DEPTH) return undefined;
  if ("type" in meaning) {
    const { type } = meaning;
    return type.isUnion()
      ? ofUnion(type.types.map((t) => typeHasMember(checker, t, name)))
      : typeHasMember(checker, type, name);
  }
  const { node, scope } = meaning;
  const recur = (n: ts.TypeNode): HasMember =>
    hasMember(checker, meaningOf(checker, n, scope), name, ofUnion, depth + 1);
  const inGlobal = (global: string): HasMember => {
    const symbol = checker.resolveName(global, undefined, ts.SymbolFlags.Type, false);
    return symbol && typeHasMember(checker, checker.getDeclaredTypeOfSymbol(symbol), name);
  };
  if (ts.isUnionTypeNode(node)) return ofUnion(node.types.map(recur));
  if (ts.isIntersectionTypeNode(node)) return inSome(node.types.map(recur));
  if (ts.isConditionalTypeNode(node)) {
    const [yes, no] = [recur(node.trueType), recur(node.falseType)];
    return yes === no ? yes : undefined;
  }
  if (ts.isArrayTypeNode(node) || ts.isTupleTypeNode(node)) {
    return /^\d+$/.test(name) ? "open" : inGlobal("Array");
  }
  if (ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) return inGlobal("Function");
  if (ts.isTemplateLiteralTypeNode(node)) return inGlobal("String");
  if (node.kind === ts.SyntaxKind.ObjectKeyword) return inGlobal("Object");
  if (ts.isTypeOperatorNode(node)) {
    return node.operator === ts.SyntaxKind.KeyOfKeyword
      ? ofUnion([inGlobal("String"), inGlobal("Number"), inGlobal("Symbol")])
      : inGlobal("Symbol");
  }
  if (ts.isTypeLiteralNode(node)) {
    if (literalMember(node, name)) return true;
    return node.members.some(ts.isIndexSignatureDeclaration) ? "open" : false;
  }
  if (ts.isMappedTypeNode(node)) {
    const keys = node.typeParameter.constraint;
    if (node.nameType || !keys) return undefined;
    return isOverKeysOf(node)
      ? recur((keys as ts.TypeOperatorNode).type)
      : namesKey(checker, meaningOf(checker, keys, scope), name);
  }
  return undefined;
}

/** `{ [K in keyof T]: … }` */
function isOverKeysOf(node: ts.MappedTypeNode): boolean {
  const keys = node.typeParameter.constraint;
  return (
    keys !== undefined &&
    ts.isTypeOperatorNode(keys) &&
    keys.operator === ts.SyntaxKind.KeyOfKeyword
  );
}

function literalMember(node: ts.TypeLiteralNode, name: string): ts.TypeElement | undefined {
  return node.members.find((m) => m.name && nameOf(m.name as ts.PropertyName) === name);
}

/** Is `name` in the type of keys `keys`? */
function namesKey(
  checker: ts.TypeChecker,
  keys: Meaning | undefined,
  name: string,
  depth = 0
): HasMember {
  if (!keys || depth > MAX_DEPTH) return undefined;
  if ("type" in keys) {
    const { type } = keys;
    return inSome(
      (type.isUnion() ? type.types : [type]).map((t): HasMember => {
        if (t.isStringLiteral() || t.isNumberLiteral()) return String(t.value) === name;
        if (t.flags & ts.TypeFlags.String) return "open";
        return t.flags & (ts.TypeFlags.Number | ts.TypeFlags.ESSymbolLike) ? false : undefined;
      })
    );
  }
  const { node, scope } = keys;
  if (ts.isUnionTypeNode(node)) {
    return inSome(
      node.types.map((t) => namesKey(checker, meaningOf(checker, t, scope), name, depth + 1))
    );
  }
  return ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.KeyOfKeyword
    ? hasMember(checker, meaningOf(checker, node.type, scope), name, inSome, depth + 1)
    : undefined;
}

/** What the member `name` is, for each part of the type that has one, where that can be read. */
function membersOf(
  checker: ts.TypeChecker,
  meaning: Meaning | undefined,
  name: string,
  depth = 0
): Meaning[] {
  if (!meaning || depth > MAX_DEPTH) return [];
  if ("type" in meaning) {
    const { type } = meaning;
    return (type.isUnion() ? type.types : [type]).flatMap((t) => {
      const property = checker.getPropertyOfType(t, name);
      return property ? [{ type: checker.getTypeOfSymbol(property) }] : [];
    });
  }
  const { node, scope } = meaning;
  if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
    return node.types.flatMap((t) =>
      membersOf(checker, meaningOf(checker, t, scope), name, depth + 1)
    );
  }
  if (!ts.isTypeLiteralNode(node)) return [];
  const member = literalMember(node, name);
  const type = member && ts.isPropertySignature(member) ? member.type : undefined;
  const found = type && meaningOf(checker, type, scope);
  return found ? [found] : [];
}

// ---------------------------------------------------------------------------
// Can a type be the tag's?
// ---------------------------------------------------------------------------

const KINDS = [
  ts.TypeFlags.StringLike,
  ts.TypeFlags.NumberLike,
  ts.TypeFlags.BigIntLike,
  ts.TypeFlags.BooleanLike,
  ts.TypeFlags.ESSymbolLike,
  ts.TypeFlags.Null,
  ts.TypeFlags.Undefined | ts.TypeFlags.Void,
];
/** Objects and functions. */
const OBJECT = 1 << KINDS.length;
const ANY_KIND = (OBJECT << 1) - 1;

/** The kinds of value a type has, as bits: primitives by {@link KINDS}, and {@link OBJECT}. */
function kindsOfType(checker: ts.TypeChecker, type: ts.Type): number {
  if (type.isUnion()) return type.types.reduce((k, t) => k | kindsOfType(checker, t), 0);
  if (type.isIntersection()) return ofIntersection(type.types.map((t) => kindsOfType(checker, t)));
  const primitive = KINDS.findIndex((flags) => type.flags & flags);
  if (primitive >= 0) return 1 << primitive;
  if (type.flags & ts.TypeFlags.Never) return 0;
  if (type.flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)) return OBJECT;
  const constraint = checker.getBaseConstraintOfType(type);
  return constraint && constraint !== type && !(constraint.flags & ts.TypeFlags.Unknown)
    ? kindsOfType(checker, constraint)
    : ANY_KIND;
}

/** `string & { __brand: "Email" }` is a string. */
function ofIntersection(parts: readonly number[]): number {
  const primitive = parts.filter((k) => (k & OBJECT) === 0);
  return (primitive.length > 0 ? primitive : parts).reduce((a, b) => a & b, ANY_KIND);
}

function kindsOf(checker: ts.TypeChecker, meaning: Meaning | undefined, depth = 0): number {
  if (!meaning || depth > MAX_DEPTH) return ANY_KIND;
  if ("type" in meaning) return kindsOfType(checker, meaning.type);
  const { node, scope } = meaning;
  const recur = (n: ts.TypeNode): number =>
    kindsOf(checker, meaningOf(checker, n, scope), depth + 1);
  const kind = (flags: ts.TypeFlags): number => 1 << KINDS.indexOf(flags);
  if (ts.isUnionTypeNode(node)) return node.types.reduce((k, t) => k | recur(t), 0);
  if (ts.isIntersectionTypeNode(node)) return ofIntersection(node.types.map(recur));
  if (ts.isTemplateLiteralTypeNode(node)) return kind(ts.TypeFlags.StringLike);
  if (ts.isTypeOperatorNode(node)) {
    const symbol = kind(ts.TypeFlags.ESSymbolLike);
    return node.operator === ts.SyntaxKind.KeyOfKeyword
      ? symbol | kind(ts.TypeFlags.StringLike) | kind(ts.TypeFlags.NumberLike)
      : symbol;
  }
  // `Partial<T>` of a string is a string; a mapped type over other keys is an object.
  const isObject =
    (ts.isMappedTypeNode(node) && !isOverKeysOf(node)) ||
    ts.isArrayTypeNode(node) ||
    ts.isTupleTypeNode(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isFunctionTypeNode(node) ||
    ts.isConstructorTypeNode(node) ||
    node.kind === ts.SyntaxKind.ObjectKeyword;
  return isObject ? OBJECT : ANY_KIND;
}

/**
 * Can a value of the tag's type `tag` be read as `type`? False only when it is
 * certain that none can: they have no kind of value in common, or the object
 * `type` needs a property that the tag's doesn't have. Two spellings of a type
 * (`Map` and `ReadonlyMap`, a labelled tuple) are never told apart.
 */
function canBeReadAs(
  checker: ts.TypeChecker,
  tag: Meaning | undefined,
  type: ts.Type,
  depth = 0
): boolean {
  if (!tag || depth > 4 || type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  if ("node" in tag && ts.isUnionTypeNode(tag.node)) {
    const { node, scope } = tag;
    return node.types.some((t) =>
      canBeReadAs(checker, meaningOf(checker, t, scope), type, depth + 1)
    );
  }
  if ("type" in tag) {
    if (checker.isTypeAssignableTo(tag.type, type)) return true;
    if (tag.type.isUnion()) {
      return tag.type.types.some((t) => canBeReadAs(checker, { type: t }, type, depth + 1));
    }
  }
  const [given, wanted] = [kindsOf(checker, tag), kindsOfType(checker, type)];
  const common = given & wanted;
  if (common & ~OBJECT) return true;
  // `Iterable<string>` of a string.
  const primitives = [
    checker.getStringType(),
    checker.getNumberType(),
    checker.getBigIntType(),
    checker.getBooleanType(),
    checker.getESSymbolType(),
  ];
  if (primitives.some((p, i) => given & (1 << i) && checker.isTypeAssignableTo(p, type))) {
    return true;
  }
  if (!(common & OBJECT)) return false;
  return (type.isUnion() ? type.types : [type]).some((t) => {
    if (!(t.flags & ts.TypeFlags.Object)) return (kindsOfType(checker, t) & OBJECT) !== 0;
    return checker.getPropertiesOfType(t).every((p) => {
      // A symbol's name, or a private one's.
      if (p.flags & ts.SymbolFlags.Optional || /^__[@#]/.test(String(p.escapedName))) return true;
      if (hasMember(checker, tag, p.name, inSome) === false) return false;
      const own = membersOf(checker, tag, p.name);
      const read = checker.getTypeOfSymbol(p);
      return own.length === 0 || own.some((m) => canBeReadAs(checker, m, read, depth + 1));
    });
  });
}

// ---------------------------------------------------------------------------
// The `value` accessor
// ---------------------------------------------------------------------------

/**
 * What reading `value` of an `@opaque` type gives. `reads`:
 *
 * - `"representation"`: the value itself (`m.value` is `m`), and the read is erased;
 * - `"member"`: a member that the representation has (`value: number` on
 *   `@opaque { value: number; currency: string }`), and the read stays.
 *
 * A read stays only when the representation is known to have the member: left
 * where there is none, it gives `undefined`. `problem` is what to report at
 * the declaration:
 *
 * - `"mismatch"`: its declared type is neither the representation's nor the
 *   member's (`value: number` on `@opaque string`);
 * - `"unknown"`: the tag's type can't be read, and may have such a member.
 *
 * Undefined when the type has no such property. Decided on the declaration, so
 * `Box<{ value: number }>` on `@opaque A` is read like any other Box.
 */
export interface ValueAccessor {
  readonly reads: "representation" | "member";
  readonly problem?: "mismatch" | "unknown";
}

export function valueAccessorOf(
  opaque: ts.InterfaceDeclaration,
  underlyingTypeText: string,
  checker: ts.TypeChecker
): ValueAccessor | undefined {
  const symbol = checker.getSymbolAtLocation(opaque.name);
  if (!symbol) return undefined;
  // Its own or inherited (`interface Km extends HasValue<number>`).
  const property = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(symbol), "value");
  if (!property || property.flags & ts.SymbolFlags.Method) return undefined;
  const declared = checker.getTypeOfSymbol(property);
  const tag = parseTypeText(underlyingTypeText);
  if (!tag) return { reads: "representation", problem: "unknown" };

  const scope = ownScope(opaque, checker);
  const representation = meaningOf(checker, tag, scope);
  const has = hasMember(checker, representation, "value", inSome);
  const isTag = canBeReadAs(checker, representation, declared);
  const written = opaque.members.find(
    (m): m is ts.PropertySignature =>
      ts.isPropertySignature(m) && checker.getSymbolAtLocation(m.name) === property
  )?.type;
  const isWrittenAsTag = written !== undefined && isSameNode(checker, tag, written, opaque);
  switch (has) {
    case false:
      return { reads: "representation", problem: isTag ? undefined : "mismatch" };
    case "open":
      return { reads: isTag ? "representation" : "member" };
    case undefined:
      return { reads: "representation", problem: isWrittenAsTag ? undefined : "unknown" };
  }
  const members = membersOf(checker, representation, "value");
  const isMember =
    members.length === 0 || members.some((member) => canBeReadAs(checker, member, declared));
  if (!isMember)
    return isTag ? { reads: "representation" } : { reads: "member", problem: "mismatch" };
  // Either could be meant. Its own `value`, unless the type is written as the
  // tag is and that isn't the member's type too (`Tree`, with a `value: Tree`).
  const isMembersType = members.some((m) => "type" in m && m.type === declared);
  return { reads: isTag && isWrittenAsTag && !isMembersType ? "representation" : "member" };
}

function ownScope(opaque: OpaqueDeclaration, checker: ts.TypeChecker): RepresentationScope {
  return {
    declaration: opaque,
    argument: (i) => {
      const symbol = checker.getSymbolAtLocation(opaque.typeParameters![i]!.name);
      return symbol && { type: checker.getDeclaredTypeOfSymbol(symbol) };
    },
  };
}

/**
 * Is `written` the tag's type `tag`, spelled the same way: the same syntax,
 * with every name meaning the same declaration?
 */
function isSameNode(
  checker: ts.TypeChecker,
  tag: ts.Node,
  written: ts.Node,
  opaque: ts.InterfaceDeclaration,
  /** The type parameters declared on the way here (`<A>(a: A) => A`), with what `written` calls each. */
  bound: ReadonlyMap<string, string> = new Map()
): boolean {
  while (ts.isParenthesizedTypeNode(tag)) tag = tag.type;
  while (ts.isParenthesizedTypeNode(written)) written = written.type;
  if (tag.kind !== written.kind) return false;
  if (ts.isTypeReferenceNode(tag) && ts.isTypeReferenceNode(written)) {
    const name = ts.isIdentifier(tag.typeName) ? tag.typeName.text : undefined;
    const calledThere = name === undefined ? undefined : bound.get(name);
    if (calledThere !== undefined) {
      if (!ts.isIdentifier(written.typeName) || written.typeName.text !== calledThere) return false;
    } else {
      const meant = resolveName(checker, tag.typeName, opaque, ts.SymbolFlags.Type);
      const named = checker.getSymbolAtLocation(written.typeName);
      if (!meant || !named || canonicalSymbol(checker, named) !== meant) return false;
    }
    const [tagArgs, writtenArgs] = [tag.typeArguments ?? [], written.typeArguments ?? []];
    return (
      tagArgs.length === writtenArgs.length &&
      tagArgs.every((t, i) => isSameNode(checker, t, writtenArgs[i]!, opaque, bound))
    );
  }
  // `typeof x` and `import("m").T` too: both are read in the same place.
  if (ts.isIdentifier(tag)) return tag.text === (written as ts.Identifier).text;
  if (ts.isLiteralExpression(tag)) return tag.text === (written as ts.LiteralExpression).text;
  if (ts.isPrefixUnaryExpression(tag)) {
    if (tag.operator !== (written as ts.PrefixUnaryExpression).operator) return false;
  }
  if (ts.isTypeOperatorNode(tag) && tag.operator !== (written as ts.TypeOperatorNode).operator) {
    return false;
  }
  const [tagChildren, writtenChildren] = [childrenOf(tag), childrenOf(written)];
  if (tagChildren.length !== writtenChildren.length) return false;
  const inner = new Map(bound);
  tagChildren.forEach((c, i) => {
    const there = writtenChildren[i]!;
    if (ts.isTypeParameterDeclaration(c) && ts.isTypeParameterDeclaration(there)) {
      inner.set(c.name.text, there.name.text);
    }
  });
  return tagChildren.every((c, i) => isSameNode(checker, c, writtenChildren[i]!, opaque, inner));
}

function childrenOf(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  ts.forEachChild(node, (c) => {
    // The names of a function type's parameters mean nothing to it.
    const isName =
      (ts.isParameter(node) && c === node.name && ts.isIdentifier(c)) ||
      (ts.isTypeParameterDeclaration(node) && c === node.name);
    if (!isName) out.push(c);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Constants of a .d.ts
// ---------------------------------------------------------------------------

/**
 * The one value that a constant declared as `type` can have, as a literal:
 * `null` for `Option<never>` on `A | null`. Undefined when the type allows
 * more than one, or an object.
 */
export function onlyValueOf(
  type: ts.TypeNode,
  opaque: OpaqueDeclaration,
  underlyingTypeText: string,
  checker: ts.TypeChecker
): string | undefined {
  const tag = parseTypeText(underlyingTypeText);
  const args = typeArgumentsOf(type, opaque, checker);
  if (!tag || !args) return undefined;
  const values = new Set<string>();
  const isFinite = (meaning: Meaning | undefined, depth = 0): boolean => {
    if (!meaning || depth > MAX_DEPTH) return false;
    if ("node" in meaning) {
      const { node, scope } = meaning;
      return (
        ts.isUnionTypeNode(node) &&
        node.types.every((t) => isFinite(meaningOf(checker, t, scope), depth + 1))
      );
    }
    return (meaning.type.isUnion() ? meaning.type.types : [meaning.type]).every((t) => {
      if (t.flags & ts.TypeFlags.Null) values.add("null");
      else if (t.flags & ts.TypeFlags.Undefined) values.add("undefined");
      else return (t.flags & ts.TypeFlags.Never) !== 0;
      return true;
    });
  };
  const scope = { declaration: opaque, argument: (i: number) => args[i] && { type: args[i] } };
  return isFinite(meaningOf(checker, tag, scope)) && values.size === 1 ? [...values][0] : undefined;
}

/**
 * The type arguments of `node`, when that is a reference to the opaque type
 * itself. Undefined for anything else, a union with it included.
 */
function typeArgumentsOf(
  node: ts.TypeNode,
  opaque: OpaqueDeclaration,
  checker: ts.TypeChecker
): readonly ts.Type[] | undefined {
  while (ts.isParenthesizedTypeNode(node)) node = node.type;
  if (!ts.isTypeReferenceNode(node)) return undefined;
  const opaqueSymbol = checker.getSymbolAtLocation(opaque.name);
  const named = checker.getSymbolAtLocation(node.typeName);
  if (
    !opaqueSymbol ||
    !named ||
    canonicalSymbol(checker, named) !== canonicalSymbol(checker, opaqueSymbol)
  ) {
    return undefined;
  }
  const args = node.typeArguments ?? [];
  return args.length === (opaque.typeParameters?.length ?? 0)
    ? args.map((a) => checker.getTypeFromTypeNode(a))
    : undefined;
}

// ---------------------------------------------------------------------------
// Constructors that return their argument
// ---------------------------------------------------------------------------

/**
 * Does the function's body do nothing but return its only parameter, casts
 * aside? A call can be replaced by its argument only then: one that validates
 * (`if (n < 0) throw …`), converts (`parseFloat(s) as unknown as Meters`) or
 * has a default has work to do.
 */
export function returnsItsParameter(
  implementation: ts.FunctionDeclaration,
  checker: ts.TypeChecker
): boolean {
  const [parameter, ...others] = implementation.parameters;
  const [statement, ...more] = implementation.body?.statements ?? [];
  if (!parameter || others.length > 0 || !statement || more.length > 0) return false;
  if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken || parameter.initializer) {
    return false;
  }
  // An `async` function returns a promise, a generator an iterator.
  if (implementation.asteriskToken || implementation.modifiers?.some(isAsync)) return false;
  if (!ts.isReturnStatement(statement) || !statement.expression) return false;
  const value = withoutCasts(statement.expression);
  return (
    ts.isIdentifier(value) &&
    checker.getSymbolAtLocation(value) === checker.getSymbolAtLocation(parameter.name)
  );
}

function isAsync(modifier: ts.ModifierLike): boolean {
  return modifier.kind === ts.SyntaxKind.AsyncKeyword;
}

/** `e` without the parentheses and type assertions around it. */
export function withoutCasts(e: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAssertionExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}
