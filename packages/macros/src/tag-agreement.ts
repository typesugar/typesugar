/**
 * Whether an `@impl` tag names the type of the constant it is on (PEP-073).
 *
 * The tag is comment text, so the checker has no type for it. It is walked
 * beside the constant's type, and each name in it is resolved where the
 * constant is declared and compared as a declaration, never as text (CLAUDE.md
 * "Deciding what a type is"). An alias is followed into its declaration.
 *
 * Only what is known to differ is refused. For syntax that isn't followed here,
 * such as a conditional type, the answer is "unknown", which stops no build.
 */

import * as ts from "typescript";
import { resolveModuleInProgram } from "@typesugar/core";
import { mentions, typeclassArguments } from "./type-arguments.js";
import type { TypeclassRef } from "./typeclass-identity.js";
import { nullsHidden } from "./union-members.js";

/** "nothing": the type isn't a typeclass applied to something, so the tag decides alone. */
export type TagAgreement = "agrees" | "differs" | "unknown" | "nothing";

/** Undefined for "can't tell". */
type Answer = boolean | undefined;

const all = (answers: readonly Answer[]): Answer =>
  answers.includes(false) ? false : answers.includes(undefined) ? undefined : true;
const any = (answers: readonly Answer[]): Answer =>
  answers.includes(true) ? true : answers.includes(undefined) ? undefined : false;

const KEYWORDS: ReadonlyMap<ts.SyntaxKind, ts.TypeFlags> = new Map([
  [ts.SyntaxKind.StringKeyword, ts.TypeFlags.String],
  [ts.SyntaxKind.NumberKeyword, ts.TypeFlags.Number],
  [ts.SyntaxKind.BooleanKeyword, ts.TypeFlags.Boolean],
  [ts.SyntaxKind.BigIntKeyword, ts.TypeFlags.BigInt],
  [ts.SyntaxKind.SymbolKeyword, ts.TypeFlags.ESSymbol],
  [ts.SyntaxKind.UnknownKeyword, ts.TypeFlags.Unknown],
  [ts.SyntaxKind.AnyKeyword, ts.TypeFlags.Any],
  [ts.SyntaxKind.UndefinedKeyword, ts.TypeFlags.Undefined],
  [ts.SyntaxKind.NeverKeyword, ts.TypeFlags.Never],
  [ts.SyntaxKind.VoidKeyword, ts.TypeFlags.Void],
  [ts.SyntaxKind.ObjectKeyword, ts.TypeFlags.NonPrimitive],
]);

/** Where a written type is read: the tag, or an alias with what its parameters stand for. */
interface Scope {
  /** The parsed tag. Its names mean what they mean at `node`. */
  readonly tag?: ts.SourceFile;
  readonly node: ts.Node;
  readonly bound?: ReadonlyMap<ts.Symbol, Written>;
}
interface Written {
  readonly node: ts.TypeNode;
  readonly scope: Scope;
}
/** A member of a written union; an enum's and `boolean`'s are types already. */
type Member = Written | { readonly type: ts.Type };

/**
 * Does the tag's text name `type`, the type of the constant `at`? `typeclass`
 * is what the tag's typeclass name means there.
 */
export function tagAgreement(
  program: ts.Program,
  tag: string,
  typeclass: TypeclassRef,
  type: ts.Type,
  at: ts.Node
): TagAgreement {
  const checker = program.getTypeChecker();
  const applied = argumentsFor(checker, type, typeclass);
  if (applied.length === 0) return isAppliedTypeclass(checker, type) ? "differs" : "nothing";
  const { file, said } = parsedTag(tag);
  if (!ts.isTypeReferenceNode(said) && !ts.isImportTypeNode(said)) return "unknown";
  const given = said.typeArguments ?? [];
  const reader = new TagReader(program, checker);
  const answer = any(
    applied.map((args) => {
      if (!args) return undefined;
      if (given.length > args.length) return false;
      return all(given.map((n, i) => reader.names(n, args[i], { tag: file, node: at })));
    })
  );
  return answer === undefined ? "unknown" : answer ? "agrees" : "differs";
}

/** The text of a tag, parsed to read the names in it. No code is made from it. */
function parsedTag(text: string): { file: ts.SourceFile; said: ts.TypeNode } {
  const file = ts.createSourceFile("tag.ts", `type X = ${text}`, ts.ScriptTarget.Latest, true);
  return { file, said: (file.statements[0] as ts.TypeAliasDeclaration).type };
}

/** Does `written`, a type in the tag of the constant `at`, name `type`? Undefined for "can't tell". */
export function isNamedInTag(
  program: ts.Program,
  written: string,
  type: ts.Type,
  at: ts.Node
): boolean | undefined {
  const { file, said } = parsedTag(written);
  const reader = new TagReader(program, program.getTypeChecker());
  return reader.names(said, type, { tag: file, node: at });
}

/**
 * What `type` applies `typeclass` to, itself or by what it extends: `number`
 * for `Semigroup` in `Monoid<number>`, which is a `Semigroup<number>` too. An
 * interface can extend `Eq<P>` and `Eq<Q>`, so there may be several. Undefined
 * stands for one that can't be read: an interface that extends `Ord<A[]>`.
 */
export function argumentsFor(
  checker: ts.TypeChecker,
  type: ts.Type,
  typeclass: TypeclassRef
): readonly (readonly ts.Type[] | undefined)[] {
  const own = typeclassArguments(checker, type, typeclass);
  if (own.length > 0) return [own];
  const { target = type } = type as ts.TypeReference;
  if (!target.isClassOrInterface()) return [];
  const given = argumentsOf(checker, type);
  // In terms of the parameters of `type`, which stand for what it is applied to.
  const fill = (t: ts.Type): ts.Type | undefined => {
    const i = target.typeParameters?.findIndex((p) => p === t) ?? -1;
    if (i >= 0) return given[i];
    return mentions(checker, t, ts.TypeFlags.TypeParameter) ? undefined : t;
  };
  return checker
    .getBaseTypes(target)
    .flatMap((base) => argumentsFor(checker, base, typeclass))
    .map((found) => {
      const filled = found?.map(fill);
      return filled?.every((t) => t !== undefined) ? filled : undefined;
    });
}

function isAppliedTypeclass(checker: ts.TypeChecker, type: ts.Type): boolean {
  return (
    argumentsOf(checker, type).length > 0 &&
    !!type.symbol?.declarations?.some((d) =>
      ts.getJSDocTags(d).some((tag) => tag.tagName.text === "typeclass")
    )
  );
}

function argumentsOf(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  const isReference = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
  return type.flags & ts.TypeFlags.Object && isReference
    ? checker.getTypeArguments(type as ts.TypeReference)
    : [];
}

/** `ts.TypeFlags.Primitive`, which TypeScript keeps to itself. */
const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Null;

const membersOf = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

function bare(node: ts.TypeNode): ts.TypeNode {
  return ts.isParenthesizedTypeNode(node) ? bare(node.type) : node;
}

class TagReader {
  constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker
  ) {
    this.hidesNulls = nullsHidden({ typeChecker: checker });
  }
  /** `T | null` is `T` to the checker, without `strictNullChecks`. */
  private readonly hidesNulls: boolean;

  /** Does `written` name `type`? */
  names(written: ts.TypeNode, type: ts.Type, scope: Scope): Answer {
    const { checker } = this;
    const node = bare(written);
    const keyword = KEYWORDS.get(node.kind);
    // `any` is no type to compare with: it was written to say nothing, or is
    // what the checker gives for a name that it can't resolve.
    if (type.flags & ts.TypeFlags.Any) return keyword === ts.TypeFlags.Any || undefined;
    if (keyword !== undefined) return (type.flags & keyword) !== 0;
    if (ts.isLiteralTypeNode(node)) return this.isLiteral(node, type);
    if (ts.isArrayTypeNode(node)) return this.isArrayOf(node.elementType, "Array", type, scope);
    if (ts.isTupleTypeNode(node)) return this.isTuple(node, false, type, scope);
    if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword) {
      const of = bare(node.type);
      if (ts.isTupleTypeNode(of)) return this.isTuple(of, true, type, scope);
      return ts.isArrayTypeNode(of)
        ? this.isArrayOf(of.elementType, "ReadonlyArray", type, scope)
        : undefined;
    }
    if (ts.isUnionTypeNode(node)) return this.sameMembers(this.opened(node, scope), type);
    if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node)) {
      return this.isReference(node, type, scope);
    }
    // A shape or a function makes a type without a name, so it isn't an
    // interface, a class or a primitive. A mapped type over an array or a
    // primitive is one again.
    const isNamed = !!(
      (type.symbol?.flags ?? 0) &
      (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)
    );
    if (ts.isTypeLiteralNode(node) || ts.isFunctionTypeNode(node)) {
      return isNamed || type.flags & PRIMITIVE ? false : undefined;
    }
    if (ts.isMappedTypeNode(node)) {
      return isNamed && !checker.isArrayType(type) && !checker.isTupleType(type)
        ? false
        : undefined;
    }
    return undefined;
  }

  /** By its value: `"a"`, `'a'` and `` `a` `` are one type, and so are `16` and `0x10`. */
  private isLiteral({ literal }: ts.LiteralTypeNode, type: ts.Type): boolean {
    const { checker } = this;
    if (literal.kind === ts.SyntaxKind.NullKeyword) return (type.flags & ts.TypeFlags.Null) !== 0;
    if (literal.kind === ts.SyntaxKind.TrueKeyword)
      return isSameLiteral(checker.getTrueType(), type);
    if (literal.kind === ts.SyntaxKind.FalseKeyword) {
      return isSameLiteral(checker.getFalseType(), type);
    }
    if (ts.isStringLiteralLike(literal))
      return type.isStringLiteral() && type.value === literal.text;
    const isNegative = ts.isPrefixUnaryExpression(literal);
    const number = isNegative ? literal.operand : literal;
    if (ts.isNumericLiteral(number)) {
      return type.isNumberLiteral() && type.value === Number(number.text) * (isNegative ? -1 : 1);
    }
    if (!ts.isBigIntLiteral(number) || !(type.flags & ts.TypeFlags.BigIntLiteral)) return false;
    const { negative, base10Value } = (type as ts.BigIntLiteralType).value;
    const value = BigInt(base10Value) * (negative ? -1n : 1n);
    return value === BigInt(number.text.replace(/n$/, "")) * (isNegative ? -1n : 1n);
  }

  private isArrayOf(element: ts.TypeNode, name: string, type: ts.Type, scope: Scope): Answer {
    // `isArrayType` says that the declaration is TypeScript's own; its name tells the two apart.
    if (!this.checker.isArrayType(type) || type.symbol.name !== name) return false;
    return this.names(element, argumentsOf(this.checker, type)[0], scope);
  }

  private isTuple(
    node: ts.TupleTypeNode,
    isReadonly: boolean,
    type: ts.Type,
    scope: Scope
  ): Answer {
    if (!this.checker.isTupleType(type)) return false;
    const { elementFlags, readonly } = (type as ts.TupleTypeReference).target;
    if (readonly !== isReadonly) return false;
    const isRest = (e: ts.TypeNode) =>
      ts.isRestTypeNode(e) || (ts.isNamedTupleMember(e) && !!e.dotDotDotToken);
    if (node.elements.some(isRest)) return undefined;
    const types = argumentsOf(this.checker, type);
    if (types.length !== node.elements.length) return false;
    return all(
      node.elements.map((e, i) => {
        const isOptional =
          ts.isOptionalTypeNode(e) || (ts.isNamedTupleMember(e) && !!e.questionToken);
        const flag = isOptional ? ts.ElementFlags.Optional : ts.ElementFlags.Required;
        if (!(elementFlags[i] & flag)) return false;
        const of = ts.isNamedTupleMember(e) || ts.isOptionalTypeNode(e) ? e.type : e;
        return isOptional ? this.isOptional(of, types[i], scope) : this.names(of, types[i], scope);
      })
    );
  }

  /** The type of an optional element, which has an `undefined` that the tag doesn't write. */
  private isOptional(node: ts.TypeNode, type: ts.Type, scope: Scope): Answer {
    const rest = membersOf(type).filter((t) => !(t.flags & ts.TypeFlags.Undefined));
    const written = this.opened(node, scope).filter(
      (m) => !("node" in m) || m.node.kind !== ts.SyntaxKind.UndefinedKeyword
    );
    return any([this.names(node, type, scope), this.sameMembers(written, rest)]);
  }

  /** The members of a written union, with the unions among them opened as the checker does. */
  private opened(written: ts.TypeNode, scope: Scope): Member[] {
    const node = bare(written);
    if (ts.isUnionTypeNode(node)) return node.types.flatMap((n) => this.opened(n, scope));
    if (node.kind === ts.SyntaxKind.BooleanKeyword) {
      return [this.checker.getFalseType(), this.checker.getTrueType()].map((type) => ({ type }));
    }
    if (!ts.isTypeReferenceNode(node)) return [{ node, scope }];
    const symbol = this.symbolOf(node, scope);
    const bound = symbol && scope.bound?.get(symbol);
    if (bound) return this.opened(bound.node, bound.scope);
    if (symbol && symbol.flags & ts.SymbolFlags.Enum) {
      return membersOf(this.checker.getDeclaredTypeOfSymbol(symbol)).map((type) => ({ type }));
    }
    const alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
    const inside = alias ? this.opened(alias.type, this.inAlias(alias, node, scope)) : [];
    return inside.length > 1 ? inside : [{ node, scope }];
  }

  /**
   * Both have the same members, in any order. `string | "a"` is `string` to
   * the checker, so a literal may be missing there, and so may `never`. Without
   * `strictNullChecks`, so may `null` and `undefined`.
   */
  private sameMembers(written: readonly Member[], type: ts.Type | readonly ts.Type[]): Answer {
    const types = "flags" in type ? membersOf(type) : type;
    const absorbs =
      ts.TypeFlags.String |
      ts.TypeFlags.Number |
      ts.TypeFlags.BigInt |
      ts.TypeFlags.Any |
      ts.TypeFlags.Unknown;
    const isAbsorbed = (m: Member) =>
      "node" in m &&
      (m.node.kind === ts.SyntaxKind.NeverKeyword ||
        (this.hidesNulls && isNothing(m.node)) ||
        (ts.isLiteralTypeNode(m.node) && types.some((t) => t.flags & absorbs)));
    const is = (m: Member, t: ts.Type): Answer =>
      "node" in m ? this.names(m.node, t, m.scope) : isSameLiteral(m.type, t);
    return all([
      ...written.map((m) => isAbsorbed(m) || any(types.map((t) => is(m, t)))),
      ...types.map((t) => any(written.map((m) => is(m, t)))),
    ]);
  }

  private isReference(
    node: ts.TypeReferenceNode | ts.ImportTypeNode,
    type: ts.Type,
    scope: Scope
  ): Answer {
    const { checker } = this;
    const symbol = this.symbolOf(node, scope);
    const bound = symbol && scope.bound?.get(symbol);
    if (bound) return this.names(bound.node, type, bound.scope);
    // A name that isn't a type here names nothing that `type` could be, unless
    // it is from a module that this program can't resolve.
    if (!symbol) {
      return ts.isImportTypeNode(node) && !this.moduleOf(node, scope) ? undefined : false;
    }
    if (!symbol.declarations) return undefined;
    const given = node.typeArguments ?? [];
    const fit = (args: readonly ts.Type[]): Answer =>
      all(given.map((n, i) => !!args[i] && this.names(n, args[i], scope)));
    const aliasArgs = type.aliasTypeArguments ?? [];
    if (type.aliasSymbol === symbol && given.length === aliasArgs.length && fit(aliasArgs)) {
      return true;
    }
    if (type.symbol && (type.symbol === symbol || this.resultOf(type.symbol) === symbol)) {
      // A type in a generic function has that function's parameters too, first, and no name gives them.
      const { outerTypeParameters = [], localTypeParameters: own = [] } =
        (type as Partial<ts.TypeReference>).target ?? {};
      const args = argumentsOf(checker, type).slice(outerTypeParameters.length);
      const areLeftOut = own
        .slice(given.length)
        .map((p, i) => this.canLeaveOut(p, args[given.length + i]));
      return all([fit(args), ...areLeftOut]);
    }
    if (given.length === 0 && symbol.flags & ts.SymbolFlags.Type) {
      if (isSameLiteral(checker.getDeclaredTypeOfSymbol(symbol), type)) return true;
    }
    const alias = symbol.declarations.find(ts.isTypeAliasDeclaration);
    return alias ? this.names(alias.type, type, this.inAlias(alias, node, scope)) : false;
  }

  /**
   * What a tag says by leaving out an argument: the default, or, without one,
   * any type. So `FlatMap<Box>` names `FlatMap<Box<unknown>>`, and `Eq<Box>`
   * doesn't name `Eq<Box<number>>`, which can't compare every `Box`.
   */
  private canLeaveOut(parameter: ts.TypeParameter, type: ts.Type): boolean {
    const decl = parameter.symbol.declarations?.find(ts.isTypeParameterDeclaration);
    const said = decl?.default ?? decl?.constraint;
    if (said && this.checker.getTypeFromTypeNode(said) === type) return true;
    const isAny = (type.flags & ts.TypeFlags.Any) !== 0;
    return isAny || (!decl?.default && (type.flags & ts.TypeFlags.Unknown) !== 0);
  }

  /**
   * The type that a type function makes: `Option`, for
   * `OptionF { _: Option<this["__kind__"]> }`. TypeScript can't write
   * `Functor<Option>`, so that tag and `Functor<OptionF>` name one instance.
   */
  private resultOf(symbol: ts.Symbol): ts.Symbol | undefined {
    const result = symbol.members?.get(ts.escapeLeadingUnderscores("_"))?.declarations?.[0];
    if (!result || !ts.isPropertySignature(result) || !result.type) return undefined;
    return ts.isTypeReferenceNode(result.type)
      ? this.unalias(this.checker.getSymbolAtLocation(result.type.typeName))
      : this.checker.getTypeFromTypeNode(result.type).symbol;
  }

  private inAlias(
    alias: ts.TypeAliasDeclaration,
    node: ts.TypeReferenceNode | ts.ImportTypeNode,
    scope: Scope
  ): Scope {
    const bound = new Map<ts.Symbol, Written>();
    alias.typeParameters?.forEach((p, i) => {
      const symbol = this.checker.getSymbolAtLocation(p.name);
      const given = node.typeArguments?.[i];
      const written = given ?? p.default;
      if (!symbol || !written) return;
      bound.set(symbol, { node: written, scope: given ? scope : { node: alias, bound } });
    });
    return { node: alias, bound };
  }

  private unalias(symbol: ts.Symbol | undefined): ts.Symbol | undefined {
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? this.checker.getAliasedSymbol(symbol)
      : symbol;
  }

  /** The module of `import("...")` in a tag. */
  private moduleOf({ argument }: ts.ImportTypeNode, scope: Scope): ts.Symbol | undefined {
    if (!ts.isLiteralTypeNode(argument) || !ts.isStringLiteral(argument.literal)) return undefined;
    const from = scope.node.getSourceFile();
    const file = resolveModuleInProgram(this.program, argument.literal.text, from);
    return file && this.checker.getSymbolAtLocation(file);
  }

  /** What a type name means: one of the tag at the constant, one of the program where it is. */
  private symbolOf(
    node: ts.TypeReferenceNode | ts.ImportTypeNode,
    scope: Scope
  ): ts.Symbol | undefined {
    const { checker } = this;
    if (node.getSourceFile() !== scope.tag) {
      const name = ts.isImportTypeNode(node) ? node.qualifier : node.typeName;
      return this.unalias(name && checker.getSymbolAtLocation(name));
    }
    const member = (module: ts.Symbol | undefined, name: string) =>
      this.unalias(module && checker.getExportsOfModule(module).find((e) => e.name === name));
    if (ts.isImportTypeNode(node)) {
      const names = node.qualifier?.getText().split(".") ?? [];
      return names.reduce(member, this.moduleOf(node, scope));
    }
    const [first, ...rest] = node.typeName.getText().split(".");
    // `resolveName`, as the checker reads a name: for an exported declaration
    // of the file, `getSymbolsInScope` lists a stand-in without its type.
    const meaning = rest.length > 0 ? ts.SymbolFlags.Namespace : ts.SymbolFlags.Type;
    return rest.reduce(
      member,
      this.unalias(checker.resolveName(first, scope.node, meaning, false))
    );
  }
}

/** Is `node` `null` or `undefined`? */
function isNothing(node: ts.TypeNode): boolean {
  return (
    node.kind === ts.SyntaxKind.UndefinedKeyword ||
    (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword)
  );
}

/** One type, though a literal of an enum or a `const` can have a fresh and a regular object. */
export function isSameLiteral(a: ts.Type, b: ts.Type): boolean {
  const regular = (t: ts.Type) => (t as Partial<ts.FreshableType>).regularType ?? t;
  return regular(a) === regular(b);
}
