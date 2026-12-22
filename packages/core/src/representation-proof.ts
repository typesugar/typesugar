/**
 * What an `@opaque` type's declarations prove about its representation, the
 * type its tag names. An erasure is made only where the value is proven to be
 * the same at run time; leaving the code as written is always right.
 *
 * - A constructor with no body to read (an ambient declaration, or one in a
 *   published `.d.ts`): does its signature leave it anything else to do than
 *   return its argument?
 * - The `value` accessor: is its declared type the representation?
 * - A constant with no initializer to read: does its type allow one value only?
 *
 * `Some<A>(a: A)` knows nothing about what it is given, so there is nothing to
 * convert or check. `Meters(n: number)` can round, clamp or refuse its number,
 * and a `.d.ts` doesn't say whether it does: its calls stay calls.
 *
 * Comparisons are the checker's: type identity and assignability, and symbol
 * identity after alias resolution. Names in the tag are resolved where the
 * type is declared. Nothing here makes a type to write: declared types are
 * only read.
 */

import * as ts from "typescript";
import { canonicalSymbol } from "./type-node-scope.js";
import { parseTypeText } from "./underlying-type.js";

type OpaqueDeclaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;

/**
 * Does the signature leave the constructor nothing to do but return its
 * argument? Every declaration has to take one argument, of a type parameter of
 * its own that nothing constrains, and return the opaque type over it, whose
 * representation is that parameter or a union with it.
 *
 * @param declarations the function's declarations (its overloads)
 * @param opaque the `@opaque` declaration the constructor is for
 * @param underlyingTypeText the representation its tag declares
 */
export function signatureProvesIdentity(
  declarations: readonly ts.FunctionDeclaration[],
  opaque: OpaqueDeclaration,
  underlyingTypeText: string,
  checker: ts.TypeChecker
): boolean {
  const representation = parseTypeText(underlyingTypeText);
  if (!representation || declarations.length === 0) return false;
  return declarations.every((declaration) => {
    const [parameter, ...rest] = declaration.parameters;
    if (!parameter?.type || rest.length > 0) return false;
    if (parameter.dotDotDotToken || parameter.questionToken) return false;
    // As written: without strictNullChecks, `T | null` is `T` to the checker.
    let written = parameter.type;
    while (ts.isParenthesizedTypeNode(written)) written = written.type;
    if (!ts.isTypeReferenceNode(written)) return false;
    const named = checker.getSymbolAtLocation(written.typeName);
    const own = declaration.typeParameters?.find(
      (t) => named !== undefined && checker.getSymbolAtLocation(t.name) === named
    );
    if (!own || own.constraint) return false;
    const argument = checker.getTypeFromTypeNode(written);
    const typeArguments = typeArgumentsOf(declaration.type, opaque, checker);
    return (
      typeArguments !== undefined &&
      new Proof(checker, opaque, typeArguments).hasMember(representation, argument)
    );
  });
}

/**
 * Is `member`, a property of the interface `opaque`, declared with the type of
 * the representation? Reading it is then reading the value itself.
 */
export function readsRepresentation(
  member: ts.PropertySignature,
  opaque: ts.InterfaceDeclaration,
  underlyingTypeText: string,
  checker: ts.TypeChecker
): boolean {
  const representation = parseTypeText(underlyingTypeText);
  const symbol = checker.getSymbolAtLocation(member.name);
  if (!representation || !member.type || !symbol) return false;
  const own = new Map<ts.Symbol, ts.Type>();
  for (const p of opaque.typeParameters ?? []) {
    const symbol = checker.getSymbolAtLocation(p.name);
    if (symbol) own.set(symbol, checker.getDeclaredTypeOfSymbol(symbol));
  }
  const type = checker.getTypeOfSymbol(symbol);
  // `value: Tree` on `@opaque Tree`, where a Tree has a `value: Tree` of its
  // own: either could be meant, so the read stays.
  const isItsOwn = parts(type).some((t) => {
    const inner = checker.getPropertyOfType(t, "value");
    return inner !== undefined && sameType(checker, checker.getTypeOfSymbol(inner), type);
  });
  if (isItsOwn) return false;
  const proof = new Proof(checker, opaque, own);
  return (
    (!member.questionToken && proof.sameNode(representation, member.type)) ||
    // `value?: A` reads as `A | undefined`.
    (proof.isAsNullish(member.type, representation, member.questionToken !== undefined) &&
      proof.equals(type, representation))
  );
}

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
  const representation = parseTypeText(underlyingTypeText);
  const typeArguments = typeArgumentsOf(type, opaque, checker);
  if (!representation || !typeArguments) return undefined;
  const values = new Proof(checker, opaque, typeArguments).valuesOf(representation);
  return values?.size === 1 ? [...values][0] : undefined;
}

/**
 * What the opaque type's parameters are in `node`, when that is a reference to
 * the opaque type itself. Undefined for anything else, a union with it
 * (`Meters | null`, a constructor that validates) included.
 */
function typeArgumentsOf(
  node: ts.TypeNode | undefined,
  opaque: OpaqueDeclaration,
  checker: ts.TypeChecker
): ReadonlyMap<ts.Symbol, ts.Type> | undefined {
  while (node && ts.isParenthesizedTypeNode(node)) node = node.type;
  if (!node || !ts.isTypeReferenceNode(node)) return undefined;
  const opaqueSymbol = checker.getSymbolAtLocation(opaque.name);
  const named = checker.getSymbolAtLocation(node.typeName);
  if (
    !opaqueSymbol ||
    !named ||
    canonicalSymbol(checker, named) !== canonicalSymbol(checker, opaqueSymbol)
  ) {
    return undefined;
  }
  const parameters = opaque.typeParameters ?? [];
  const args = node.typeArguments ?? [];
  if (parameters.length !== args.length) return undefined;
  const out = new Map<ts.Symbol, ts.Type>();
  parameters.forEach((p, i) => {
    const symbol = checker.getSymbolAtLocation(p.name);
    if (symbol) out.set(symbol, checker.getTypeFromTypeNode(args[i]!));
  });
  return out;
}

// ---------------------------------------------------------------------------
// Two types of the checker's
// ---------------------------------------------------------------------------

const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined;

/** How deep types are compared. Past it nothing is proven. */
const MAX_DEPTH = 6;

function parts(type: ts.Type): readonly ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

function isPrimitive(type: ts.Type): boolean {
  return parts(type).every((t) => t.flags & PRIMITIVE);
}

/** Does the checker drop `null` and `undefined` from declared types? */
function isLoose(checker: ts.TypeChecker): boolean {
  return checker.isTypeAssignableTo(checker.getNullType(), checker.getNumberType());
}

function referenceArguments(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  const reference =
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
  return reference ? checker.getTypeArguments(type as ts.TypeReference) : [];
}

function isInstance(type: ts.Type): boolean {
  return ((type.getSymbol()?.flags ?? 0) & ts.SymbolFlags.Class) !== 0;
}

/**
 * Are `a` and `b` the same type, however each is written? Assignable both
 * ways isn't enough: `{ n: number; unit?: string }` and `{ n: number }` are.
 * A `readonly` makes no difference to what is read.
 */
function sameType(checker: ts.TypeChecker, a: ts.Type, b: ts.Type, depth = 0): boolean {
  if (a === b) return true;
  if (depth > MAX_DEPTH) return false;
  const any = ts.TypeFlags.Any;
  if (a.flags & any || b.flags & any) return false;
  if (!checker.isTypeAssignableTo(a, b) || !checker.isTypeAssignableTo(b, a)) return false;
  if (isPrimitive(a) && isPrimitive(b)) return true;
  if (a.isUnion() || b.isUnion()) {
    const [left, right] = [parts(a), parts(b)];
    const isIn = (t: ts.Type, others: readonly ts.Type[]): boolean =>
      others.some((u) => sameType(checker, t, u, depth + 1));
    return left.every((t) => isIn(t, right)) && right.every((t) => isIn(t, left));
  }
  const object = ts.TypeFlags.Object;
  if (!(a.flags & object) || !(b.flags & object)) return false;
  const [argsA, argsB] = [referenceArguments(checker, a), referenceArguments(checker, b)];
  if (argsA.length > 0 || argsB.length > 0) {
    return (
      a.getSymbol() === b.getSymbol() &&
      argsA.length === argsB.length &&
      argsA.every((t, i) => sameType(checker, t, argsB[i]!, depth + 1))
    );
  }
  // Classes, functions and maps differ in more than their properties.
  const isPlain = (t: ts.Type): boolean =>
    !isInstance(t) &&
    t.getCallSignatures().length === 0 &&
    t.getConstructSignatures().length === 0 &&
    checker.getIndexInfosOfType(t).length === 0;
  if (!isPlain(a) || !isPlain(b)) return false;
  const [propsA, propsB] = [checker.getPropertiesOfType(a), checker.getPropertiesOfType(b)];
  const optional = ts.SymbolFlags.Optional;
  return (
    propsA.length === propsB.length &&
    propsA.length > 0 &&
    propsA.every((p) => {
      const q = checker.getPropertyOfType(b, p.name);
      return (
        q !== undefined &&
        (p.flags & optional) === (q.flags & optional) &&
        sameType(checker, checker.getTypeOfSymbol(p), checker.getTypeOfSymbol(q), depth + 1)
      );
    })
  );
}

// ---------------------------------------------------------------------------
// A type of the checker's and the tag's
// ---------------------------------------------------------------------------

type Nullish = "null" | "undefined";

/**
 * Compares types with the tag's. The tag's type has no positions and is in no
 * program, so the checker can't be asked for its type: it is taken apart down
 * to what the checker can answer for.
 */
class Proof {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly opaque: OpaqueDeclaration,
    /** What the opaque type's own parameters are here. */
    private readonly typeArguments: ReadonlyMap<ts.Symbol, ts.Type>
  ) {}

  /** Is `type`, a type parameter, the tag's type `tag` or a member of it? */
  hasMember(tag: ts.TypeNode, type: ts.Type): boolean {
    if (ts.isParenthesizedTypeNode(tag)) return this.hasMember(tag.type, type);
    if (ts.isUnionTypeNode(tag)) return tag.types.some((t) => this.hasMember(t, type));
    return this.typeOf(tag) === type;
  }

  /** Is `type` the tag's type `tag`? See {@link sameType}. */
  equals(type: ts.Type, tag: ts.TypeNode): boolean {
    const { checker } = this;
    if (ts.isParenthesizedTypeNode(tag)) return this.equals(type, tag.type);
    if (ts.isUnionTypeNode(tag)) return this.equalsUnion(parts(type), tag.types);
    if (ts.isTypeOperatorNode(tag)) {
      return (
        tag.operator === ts.SyntaxKind.ReadonlyKeyword &&
        ts.isArrayTypeNode(tag.type) &&
        this.equalsArray(type, tag.type.elementType)
      );
    }
    if (ts.isArrayTypeNode(tag)) return this.equalsArray(type, tag.elementType);
    if (ts.isTypeLiteralNode(tag)) return this.equalsObject(type, tag);
    if (ts.isFunctionTypeNode(tag)) return this.equalsFunction(type, tag);
    const target = this.typeOf(tag);
    if (target) return sameType(checker, type, target);
    if (!ts.isTypeReferenceNode(tag)) return false;

    // `Map<K, V>`: the same generic, with the same arguments.
    const symbol = this.resolve(tag.typeName);
    const args = tag.typeArguments;
    if (!symbol || !args) return false;
    const [name, given] = type.aliasSymbol
      ? [type.aliasSymbol, type.aliasTypeArguments ?? []]
      : [type.getSymbol(), referenceArguments(checker, type)];
    return (
      name !== undefined &&
      canonicalSymbol(checker, name) === symbol &&
      given.length === args.length &&
      given.every((t, i) => this.equals(t, args[i]!))
    );
  }

  /**
   * Is `written` the tag's type `tag`, spelled the same way: the same syntax,
   * with every name meaning the same declaration? For the types `equals`
   * doesn't take apart (mapped and conditional types, `Record<"a", T>`).
   */
  sameNode(
    tag: ts.Node,
    written: ts.Node,
    /** The type parameters declared on the way here (`<A>(a: A) => A`), with what `written` calls each. */
    bound: ReadonlyMap<string, string> = new Map()
  ): boolean {
    while (ts.isParenthesizedTypeNode(tag)) tag = tag.type;
    while (ts.isParenthesizedTypeNode(written)) written = written.type;
    if (ts.isTypeReferenceNode(tag)) {
      const local = ts.isIdentifier(tag.typeName) && bound.has(tag.typeName.text);
      const symbol = local ? undefined : this.resolve(tag.typeName);
      const own = symbol && this.typeArguments.get(symbol);
      if (own) {
        return ts.isTypeNode(written) && this.checker.getTypeFromTypeNode(written) === own;
      }
      if (!ts.isTypeReferenceNode(written)) return false;
      if (local) {
        if (!ts.isIdentifier(written.typeName)) return false;
        const calledThere = bound.get((tag.typeName as ts.Identifier).text);
        if (written.typeName.text !== calledThere) return false;
      } else {
        const named = this.checker.getSymbolAtLocation(written.typeName);
        if (!symbol || !named || canonicalSymbol(this.checker, named) !== symbol) return false;
      }
      const tagArgs = tag.typeArguments ?? [];
      const writtenArgs = written.typeArguments ?? [];
      return (
        tagArgs.length === writtenArgs.length &&
        tagArgs.every((t, i) => this.sameNode(t, writtenArgs[i]!, bound))
      );
    }
    if (tag.kind !== written.kind) return false;
    // Names looked up some other way (`typeof x`, `import("m").T`): not compared.
    if (ts.isTypeQueryNode(tag) || ts.isImportTypeNode(tag)) return false;
    if (ts.isIdentifier(tag)) return tag.text === (written as ts.Identifier).text;
    if (ts.isLiteralExpression(tag)) return tag.text === (written as ts.LiteralExpression).text;
    if (ts.isPrefixUnaryExpression(tag)) {
      if (tag.operator !== (written as ts.PrefixUnaryExpression).operator) return false;
    }
    if (ts.isTypeOperatorNode(tag) && tag.operator !== (written as ts.TypeOperatorNode).operator) {
      return false;
    }
    const tagChildren = childrenOf(tag);
    const writtenChildren = childrenOf(written);
    if (tagChildren.length !== writtenChildren.length) return false;
    const inner = new Map(bound);
    tagChildren.forEach((c, i) => {
      const there = writtenChildren[i]!;
      if (ts.isTypeParameterDeclaration(c) && ts.isTypeParameterDeclaration(there)) {
        inner.set(c.name.text, there.name.text);
      }
    });
    return tagChildren.every((c, i) => this.sameNode(c, writtenChildren[i]!, inner));
  }

  /**
   * Can a member of type `written` be `null` and `undefined` where the tag's
   * type can? Without `strictNullChecks` the checker's types don't say: it is
   * read from the type as written.
   */
  isAsNullish(written: ts.TypeNode, tag: ts.TypeNode, isOptional: boolean): boolean {
    if (!isLoose(this.checker)) return true;
    const given = new Set<Nullish>(isOptional ? ["undefined"] : []);
    this.collectNullish(written, given);
    const declared = nullishOf(tag);
    return given.size === declared.size && [...given].every((n) => declared.has(n));
  }

  /** Adds the `null` and `undefined` a value of `node` can be to `out`. */
  private collectNullish(
    node: ts.TypeNode,
    out: Set<Nullish>,
    seen: Set<ts.Symbol> = new Set()
  ): void {
    while (ts.isParenthesizedTypeNode(node)) node = node.type;
    const nullish = nullishKeyword(node);
    if (nullish) {
      out.add(nullish);
    } else if (ts.isUnionTypeNode(node)) {
      for (const t of node.types) this.collectNullish(t, out, seen);
    } else if (ts.isTypeReferenceNode(node)) {
      const named = this.checker.getSymbolAtLocation(node.typeName);
      const symbol = named && canonicalSymbol(this.checker, named);
      const alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
      if (!symbol || !alias || seen.has(symbol)) return;
      seen.add(symbol);
      this.collectNullish(alias.type, out, seen);
    }
  }

  /** The values a type can have, as literals; undefined when there is no end to them. */
  valuesOf(tag: ts.TypeNode): ReadonlySet<string> | undefined {
    if (ts.isParenthesizedTypeNode(tag)) return this.valuesOf(tag.type);
    const out = new Set<string>();
    if (ts.isUnionTypeNode(tag)) {
      for (const member of tag.types) {
        const values = this.valuesOf(member);
        if (!values) return undefined;
        for (const v of values) out.add(v);
      }
      return out;
    }
    const type = this.typeOf(tag);
    if (!type) return undefined;
    for (const t of parts(type)) {
      if (t.flags & ts.TypeFlags.Never) continue;
      if (t.flags & ts.TypeFlags.Null) out.add("null");
      else if (t.flags & ts.TypeFlags.Undefined) out.add("undefined");
      else return undefined;
    }
    return out;
  }

  /** The type of a keyword, a literal or a name without arguments. */
  private typeOf(tag: ts.TypeNode): ts.Type | undefined {
    const primitive = this.primitive(tag);
    if (primitive) return primitive;
    if (!ts.isTypeReferenceNode(tag) || tag.typeArguments) return undefined;
    const symbol = this.resolve(tag.typeName);
    if (!symbol) return undefined;
    const own = this.typeArguments.get(symbol);
    if (own) return own;
    // A generic named without arguments takes its defaults: not worked out here.
    const generic = symbol.declarations?.some(
      (d) =>
        (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassLike(d)) &&
        (d.typeParameters?.length ?? 0) > 0
    );
    return generic ? undefined : this.checker.getDeclaredTypeOfSymbol(symbol);
  }

  /** Do the `types` of a union make up what the `members` of the tag's do? */
  private equalsUnion(types: readonly ts.Type[], members: readonly ts.TypeNode[]): boolean {
    const { checker } = this;
    const left = new Set(types);
    for (const member of members) {
      // Without strictNullChecks neither is in the checker's type: see isAsNullish.
      if (nullishKeyword(member) && isLoose(checker)) continue;
      const target = this.typeOf(member);
      const matched =
        target && isPrimitive(target)
          ? types.filter((t) => checker.isTypeAssignableTo(t, target))
          : types.filter((t) => this.equals(t, member));
      // `boolean` is two types.
      const isWhole = (target ? parts(target) : []).every(
        (p) => !isPrimitive(p) || types.some((t) => checker.isTypeAssignableTo(p, t))
      );
      if (matched.length === 0 || !isWhole) return false;
      for (const t of matched) left.delete(t);
    }
    return left.size === 0;
  }

  private equalsArray(type: ts.Type, element: ts.TypeNode): boolean {
    if (!this.checker.isArrayType(type)) return false;
    const [given] = referenceArguments(this.checker, type);
    return given !== undefined && this.equals(given, element);
  }

  private equalsObject(type: ts.Type, tag: ts.TypeLiteralNode): boolean {
    const { checker } = this;
    if (!(type.flags & ts.TypeFlags.Object) || isInstance(type)) return false;
    if (checker.isArrayType(type) || checker.isTupleType(type)) return false;
    if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) {
      return false;
    }
    if (checker.getIndexInfosOfType(type).length > 0) return false;
    if (checker.getPropertiesOfType(type).length !== tag.members.length) return false;
    return tag.members.every((member) => {
      if (!ts.isPropertySignature(member) || !member.type) return false;
      if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) return false;
      const property = checker.getPropertyOfType(type, member.name.text);
      if (!property) return false;
      const isOptional = (property.flags & ts.SymbolFlags.Optional) !== 0;
      if (isOptional !== (member.questionToken !== undefined)) return false;
      const own = checker.getTypeOfSymbol(property);
      if (!isOptional) return this.equals(own, member.type);
      const declared = ts.isUnionTypeNode(member.type) ? member.type.types : [member.type];
      const given = parts(own).filter((t) => !(t.flags & ts.TypeFlags.Undefined));
      return this.equalsUnion(
        given,
        declared.filter((t) => nullishKeyword(t) !== "undefined")
      );
    });
  }

  private equalsFunction(type: ts.Type, tag: ts.FunctionTypeNode): boolean {
    const { checker } = this;
    if (tag.typeParameters) return false;
    const [signature, ...others] = type.getCallSignatures();
    if (!signature || others.length > 0 || type.getConstructSignatures().length > 0) return false;
    if (checker.getPropertiesOfType(type).length > 0 || signature.typeParameters) return false;
    const { parameters } = signature;
    return (
      parameters.length === tag.parameters.length &&
      tag.parameters.every((p, i) => {
        const given = parameters[i]!.valueDeclaration;
        if (p.questionToken || p.dotDotDotToken || !p.type) return false;
        if (!given || !ts.isParameter(given)) return false;
        if (given.questionToken || given.dotDotDotToken || given.initializer) return false;
        return this.equals(checker.getTypeOfSymbol(parameters[i]!), p.type);
      }) &&
      this.equals(signature.getReturnType(), tag.type)
    );
  }

  private resolve(name: ts.EntityName): ts.Symbol | undefined {
    if (!ts.isIdentifier(name)) return undefined;
    const own = this.opaque.typeParameters?.find((p) => p.name.text === name.text);
    const symbol = own
      ? this.checker.getSymbolAtLocation(own.name)
      : this.checker.resolveName(name.text, this.opaque, ts.SymbolFlags.Type, false);
    return symbol && canonicalSymbol(this.checker, symbol);
  }

  private primitive(node: ts.TypeNode): ts.Type | undefined {
    const { checker } = this;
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
    if (ts.isStringLiteral(literal)) return checker.getStringLiteralType(literal.text);
    if (ts.isNumericLiteral(literal)) return checker.getNumberLiteralType(Number(literal.text));
    return undefined;
  }
}

function nullishKeyword(node: ts.TypeNode): Nullish | undefined {
  if (node.kind === ts.SyntaxKind.UndefinedKeyword) return "undefined";
  return ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword
    ? "null"
    : undefined;
}

/** `null` and `undefined` as members of the type `tag`. */
function nullishOf(tag: ts.TypeNode): ReadonlySet<Nullish> {
  while (ts.isParenthesizedTypeNode(tag)) tag = tag.type;
  const members = ts.isUnionTypeNode(tag) ? tag.types : [tag];
  return new Set(members.map(nullishKeyword).filter((n) => n !== undefined));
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
