/**
 * What an `@opaque` type's declarations say about its representation, the type
 * its tag names: whether `value` reads it, the one value a constant can have,
 * and which constructors return their argument as it is.
 *
 * The two kinds of erasure have opposite defaults:
 *
 * - **A constructor call or a constant** left as written is always right, so
 *   one is erased only when nothing else can be meant. A `.d.ts` has no body to
 *   read, and no signature says what a function does (`Some<A>(a: A)` can test,
 *   copy or record its argument), so there the author says it, with
 *   `@opaque-identity`.
 * - **A read of `value`** left as written gives `undefined`, unless the value
 *   has such a member. So it is erased, unless the representation is known to
 *   have a `value` of its own that the type can be of.
 *
 * What a tag's type means is TypeScript's to say (`representation-probe.ts`).
 * Only a tag that can be read at a glance ({@link plainParts}) is answered
 * here, so that most projects don't pay for the question.
 */

import * as ts from "typescript";
import {
  askNullish,
  askOnlyValue,
  askValue,
  type NullishPart,
  type ValueAccessor,
} from "./representation-probe.js";
import { typeInTag } from "./tag-type.js";
import { canonicalSymbol } from "./type-node-scope.js";
import {
  forEachTypeWithin,
  getTypeRewriteDeclarations,
  getTypeRewriteForType,
} from "./type-rewrite-registry.js";

/** On a constructor of an `@opaque` type: its author's word that it only returns its argument. */
export const OPAQUE_IDENTITY_TAG = "opaque-identity";

type OpaqueDeclaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;

const PLAIN: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.BigIntKeyword,
  ts.SyntaxKind.SymbolKeyword,
  ts.SyntaxKind.UndefinedKeyword,
  ts.SyntaxKind.LiteralType,
]);

/**
 * The members of a type that is a primitive, a literal, a type parameter of
 * `opaque`'s without a constraint, or a union of those, as text. None has a
 * `value`. Undefined for any other: this doesn't work out what types mean.
 */
function plainParts(
  node: ts.TypeNode,
  textOf: (n: ts.Node) => string,
  opaque: OpaqueDeclaration
): string[] | undefined {
  const parts = ts.isUnionTypeNode(node) ? [...node.types] : [node];
  const isPlain = (n: ts.TypeNode): boolean =>
    PLAIN.has(n.kind) ||
    (opaque.typeParameters?.some((p) => !p.constraint && p.name.text === textOf(n)) ?? false);
  return parts.every(isPlain) ? parts.map(textOf) : undefined;
}

/**
 * What reading `value` of `opaque` gives; undefined when it has no such
 * property. Decided on the declaration, so `Box<{ value: number }>` on
 * `@opaque A` is read like any other Box.
 */
export function valueAccessorOf(
  opaque: ts.InterfaceDeclaration,
  underlyingTypeText: string,
  program: ts.Program
): ValueAccessor | undefined {
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(opaque.name);
  if (!symbol) return undefined;
  // Its own or inherited (`interface Km extends HasValue<number>`).
  const property = checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(symbol), "value");
  if (!property || property.flags & ts.SymbolFlags.Method) return undefined;
  const tag = typeInTag(underlyingTypeText);
  if (!tag) return { reads: "representation", problem: "unknown" };
  const written = opaque.members.find(
    (m): m is ts.PropertySignature =>
      ts.isPropertySignature(m) && checker.getSymbolAtLocation(m.name) === property
  )?.type;
  const parts = written && plainParts(tag.node, tag.textOf, opaque);
  const declared = parts && plainParts(written, (n) => n.getText(), opaque);
  if (parts?.some((t) => declared?.includes(t))) return { reads: "representation" };
  return askValue(program, opaque, tag.text);
}

/**
 * The one value that a constant of a `.d.ts` can have by its type, as a
 * literal: `null` for `Option<never>` on `A | null`. Undefined when the type
 * allows more than one or an object, or isn't the opaque type itself.
 */
export function onlyValueOf(
  constant: ts.VariableDeclaration,
  opaque: OpaqueDeclaration,
  underlyingTypeText: string,
  program: ts.Program
): string | undefined {
  const tag = typeInTag(underlyingTypeText);
  const args = constant.type && typeArgumentsOf(constant.type, opaque, program.getTypeChecker());
  if (!tag || !args) return undefined;
  const parts = plainParts(tag.node, tag.textOf, opaque);
  if (!parts) return askOnlyValue(program, opaque, tag.text, constant);
  const values = new Set<string>();
  for (const part of parts) {
    const { flags = 0 } =
      args[opaque.typeParameters?.findIndex((p) => p.name.text === part) ?? -1] ?? {};
    if (part === "null" || flags & ts.TypeFlags.Null) values.add("null");
    else if (part === "undefined" || flags & ts.TypeFlags.Undefined) values.add("undefined");
    else if (!(flags & ts.TypeFlags.Never)) return undefined;
  }
  return values.size === 1 ? [...values][0] : undefined;
}

/** Which of `null` and `undefined` a value can be. */
export interface Nullish {
  readonly null: boolean;
  readonly undefined: boolean;
}

/**
 * `declared`: which of `null` and `undefined` `type` says a value can be.
 * `erased`: which one of its values can be at run time all the same, as an
 * `@opaque` or `@adt` type is represented by it: `null` for `None` in an
 * `Option<User>`, on `@opaque A | null`. A type parameter that isn't known yet
 * says nothing.
 */
export function nullishOf(
  program: ts.Program,
  type: ts.Type
): { readonly declared: Nullish; readonly erased: Nullish } {
  const checker = program.getTypeChecker();
  const declared = { null: false, undefined: false };
  const erased = { null: false, undefined: false };
  const add = (to: typeof declared, t: ts.Type): void => {
    if (t.flags & ts.TypeFlags.Null) to.null = true;
    if (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) to.undefined = true;
  };
  const walk = (type: ts.Type, to: typeof declared, depth: number): void =>
    forEachTypeWithin(checker, type, (t) => {
      add(to, t);
      const variant = t.symbol && nullVariantsOf(program).get(canonicalSymbol(checker, t.symbol));
      if (variant) {
        erased[variant] = true;
        return true;
      }
      const parts = depth < 20 ? nullishPartsOf(program, t) : undefined;
      if (!parts) return false;
      const args =
        (t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
          ? checker.getTypeArguments(t as ts.TypeReference)
          : (t.aliasTypeArguments ?? []);
      for (const part of parts) {
        if (typeof part !== "number") erased[part] = true;
        else if (args[part]) walk(args[part], erased, depth + 1);
      }
      return true;
    });
  walk(type, declared, 0);
  return { declared, erased };
}

const nullVariants = new WeakMap<ts.Program, ReadonlyMap<ts.Symbol, "null" | "undefined">>();

/**
 * The variants of `@adt` types that are `null` at run time (`@adt { Leaf: null }`),
 * by the symbol the union names. A union of the type with another has lost the
 * type's own name, and is known by its variants.
 */
function nullVariantsOf(program: ts.Program): ReadonlyMap<ts.Symbol, "null" | "undefined"> {
  let known = nullVariants.get(program);
  if (known) return known;
  const checker = program.getTypeChecker();
  const found = new Map<ts.Symbol, "null" | "undefined">();
  for (const [declaration, entry] of getTypeRewriteDeclarations(program)) {
    if (!ts.isTypeAliasDeclaration(declaration) || !ts.isUnionTypeNode(declaration.type)) continue;
    for (const variant of declaration.type.types) {
      if (!ts.isTypeReferenceNode(variant)) continue;
      const symbol = checker.getSymbolAtLocation(variant.typeName);
      const rewrite = entry.constructors?.get(variant.typeName.getText());
      if (!symbol || rewrite?.kind !== "constant") continue;
      const { value } = rewrite;
      if (value === "null" || value === "undefined") {
        found.set(canonicalSymbol(checker, symbol), value);
      }
    }
  }
  nullVariants.set(program, (known = found));
  return known;
}

/** By declaration: asking TypeScript costs a program. */
const nullishParts = new WeakMap<ts.Program, WeakMap<ts.Node, readonly NullishPart[]>>();

/** Of a type that is erased: what its representation can be. Undefined for any other type. */
function nullishPartsOf(program: ts.Program, type: ts.Type): readonly NullishPart[] | undefined {
  const found = getTypeRewriteForType(program, type);
  const declaration = found?.symbol.declarations?.find(
    (d): d is OpaqueDeclaration => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)
  );
  const tag = found && typeInTag(found.entry.underlyingTypeText);
  if (!declaration || !tag) return undefined;
  let known = nullishParts.get(program);
  if (!known) nullishParts.set(program, (known = new WeakMap()));
  const cached = known.get(declaration);
  if (cached) return cached;
  const parameters = declaration.typeParameters?.map((p) => p.name.text) ?? [];
  const partOf = (text: string): NullishPart[] => {
    if (text === "null" || text === "undefined") return [text];
    const parameter = parameters.indexOf(text);
    return parameter >= 0 ? [parameter] : [];
  };
  // An `@adt` type's is a union of its variants, with `null` for one that is `null`.
  const written = ts.isUnionTypeNode(tag.node) ? [...tag.node.types] : [tag.node];
  const plain = ts.isTypeAliasDeclaration(declaration)
    ? written.map(tag.textOf)
    : plainParts(tag.node, tag.textOf, declaration);
  let parts: readonly NullishPart[] = [];
  if (plain) parts = plain.flatMap(partOf);
  else if (ts.isInterfaceDeclaration(declaration)) {
    parts = askNullish(program, declaration, tag.text) ?? [];
  }
  known.set(declaration, parts);
  return parts;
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
