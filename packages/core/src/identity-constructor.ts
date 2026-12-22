/**
 * Does a constructor's declared signature say that it returns its argument as
 * it is? Asked of a constructor with no body to read: an ambient declaration,
 * or one in a published `.d.ts`.
 *
 * Leaving a constructor call in place is always right at run time, so the
 * answer is yes only when the signature proves it: every declaration takes one
 * argument, returns the opaque type itself, and the argument's type is
 * assignable to the type's representation. `Meters(s: string)` on
 * `@opaque number` has to convert, so its calls stay calls. A conversion
 * within one type (`Meters(n: number)` that rounds) can't be seen here.
 *
 * Comparisons are the checker's: assignability, and symbol identity after
 * alias resolution. Names in the tag are resolved where the type is declared.
 * Nothing here makes a type to write: declared types are only read.
 */

import * as ts from "typescript";
import { canonicalSymbol } from "./type-node-scope.js";
import { parseTypeText } from "./underlying-type.js";

/**
 * @param declarations the function's declarations (its overloads)
 * @param opaque the `@opaque` declaration the constructor is for
 * @param underlyingTypeText the representation its tag declares
 */
export function signatureProvesIdentity(
  declarations: readonly ts.FunctionDeclaration[],
  opaque: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  underlyingTypeText: string,
  checker: ts.TypeChecker
): boolean {
  const representation = parseTypeText(underlyingTypeText);
  const opaqueSymbol = checker.getSymbolAtLocation(opaque.name);
  if (!representation || !opaqueSymbol || declarations.length === 0) return false;
  return declarations.every((declaration) => {
    const [parameter, ...rest] = declaration.parameters;
    if (!parameter?.type || rest.length > 0 || parameter.dotDotDotToken) return false;
    // Left out, or `undefined`: the constructor has to supply something.
    if (parameter.questionToken) return false;
    const typeArguments = typeArgumentsOf(declaration.type, opaque, opaqueSymbol, checker);
    if (!typeArguments) return false;
    const proof = new Proof(checker, opaque, typeArguments);
    const argument = checker.getTypeAtLocation(parameter);
    return (
      proof.fitsAccessor(argument, declaration) ||
      proof.fits(argument, representation) ||
      proof.sameNode(representation, parameter.type)
    );
  });
}

/**
 * What the opaque type's parameters are in the return type `node`, when that
 * is a reference to the opaque type itself. Undefined for anything else, a
 * union with it (`Meters | null`, a constructor that validates) included.
 */
function typeArgumentsOf(
  node: ts.TypeNode | undefined,
  opaque: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
  opaqueSymbol: ts.Symbol,
  checker: ts.TypeChecker
): ReadonlyMap<ts.Symbol, ts.Type> | undefined {
  while (node && ts.isParenthesizedTypeNode(node)) node = node.type;
  if (!node || !ts.isTypeReferenceNode(node)) return undefined;
  const named = checker.getSymbolAtLocation(node.typeName);
  if (!named || canonicalSymbol(checker, named) !== canonicalSymbol(checker, opaqueSymbol)) {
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

class Proof {
  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly opaque: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
    /** The opaque type's own parameters, as the constructor's return type fills them. */
    private readonly typeArguments: ReadonlyMap<ts.Symbol, ts.Type>
  ) {}

  /** Is `argument` assignable to the `value` accessor, which reads the representation? */
  fitsAccessor(argument: ts.Type, declaration: ts.FunctionDeclaration): boolean {
    if (!ts.isInterfaceDeclaration(this.opaque) || !declaration.type) return false;
    const value = this.checker.getTypeFromTypeNode(declaration.type).getProperty("value");
    if (!value || !value.declarations?.some(ts.isPropertySignature)) return false;
    return this.assignable(argument, this.checker.getTypeOfSymbolAtLocation(value, declaration));
  }

  /**
   * Is `argument` assignable to `representation`? The tag's type has no
   * positions and is in no program, so the checker can't be asked for its
   * type: it is taken apart down to what the checker can answer for.
   */
  fits(argument: ts.Type, representation: ts.TypeNode): boolean {
    const { checker } = this;
    if (ts.isParenthesizedTypeNode(representation)) return this.fits(argument, representation.type);
    if (ts.isUnionTypeNode(representation)) {
      const fitsOne = (t: ts.Type): boolean => representation.types.some((m) => this.fits(t, m));
      return fitsOne(argument) || (argument.isUnion() && argument.types.every(fitsOne));
    }
    if (ts.isTypeOperatorNode(representation)) {
      return (
        representation.operator === ts.SyntaxKind.ReadonlyKeyword &&
        ts.isArrayTypeNode(representation.type) &&
        this.fitsArray(argument, representation.type.elementType, true)
      );
    }
    if (ts.isArrayTypeNode(representation)) {
      return this.fitsArray(argument, representation.elementType, false);
    }
    const primitive = this.primitive(representation);
    if (primitive) return this.assignable(argument, primitive);
    if (!ts.isTypeReferenceNode(representation)) return false;

    const symbol = this.resolve(representation.typeName);
    if (!symbol) return false;
    const own = this.typeArguments.get(symbol);
    if (own) return this.assignable(argument, own);
    const args = representation.typeArguments;
    if (!args) {
      // A generic named without arguments takes its defaults: not worked out here.
      const generic = symbol.declarations?.some(
        (d) =>
          (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassLike(d)) &&
          (d.typeParameters?.length ?? 0) > 0
      );
      return !generic && this.assignable(argument, checker.getDeclaredTypeOfSymbol(symbol));
    }
    // `Map<K, V>`: the same generic, each argument fitting.
    const [name, given] = argument.aliasSymbol
      ? [argument.aliasSymbol, argument.aliasTypeArguments ?? []]
      : [argument.getSymbol(), this.referenceArguments(argument)];
    return (
      name !== undefined &&
      canonicalSymbol(checker, name) === symbol &&
      given.length === args.length &&
      given.every((t, i) => this.fits(t, args[i]!))
    );
  }

  /**
   * Is `written` the tag's type `tag`, spelled the same way: the same syntax,
   * with every name meaning the same declaration? For the types `fits` doesn't
   * take apart (object literals, function types).
   */
  sameNode(tag: ts.Node, written: ts.Node, bound: ReadonlySet<string> = new Set()): boolean {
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
        if (written.typeName.text !== (tag.typeName as ts.Identifier).text) return false;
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
    if (ts.isTypeOperatorNode(tag) && tag.operator !== (written as ts.TypeOperatorNode).operator) {
      return false;
    }
    const tagChildren = childrenOf(tag);
    const writtenChildren = childrenOf(written);
    const inner = new Set(bound);
    for (const c of tagChildren) if (ts.isTypeParameterDeclaration(c)) inner.add(c.name.text);
    return (
      tagChildren.length === writtenChildren.length &&
      tagChildren.every((c, i) => this.sameNode(c, writtenChildren[i]!, inner))
    );
  }

  private fitsArray(argument: ts.Type, element: ts.TypeNode, readonly: boolean): boolean {
    if (!this.checker.isArrayType(argument)) return false;
    // A ReadonlyArray is not an Array: `readonly string[]` on `string[]` was copied.
    const mutable = this.global("Array");
    if (!readonly && argument.getSymbol() !== mutable) return false;
    const [given] = this.referenceArguments(argument);
    return given !== undefined && this.fits(given, element);
  }

  private referenceArguments(type: ts.Type): readonly ts.Type[] {
    const reference =
      (type.flags & ts.TypeFlags.Object) !== 0 &&
      ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
    return reference ? this.checker.getTypeArguments(type as ts.TypeReference) : [];
  }

  /** `any` is assignable to everything, so it proves nothing about anything narrower. */
  private assignable(argument: ts.Type, target: ts.Type): boolean {
    const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
    if (argument.flags & ts.TypeFlags.Any && !(target.flags & open)) return false;
    return this.checker.isTypeAssignableTo(argument, target);
  }

  private resolve(name: ts.EntityName): ts.Symbol | undefined {
    if (!ts.isIdentifier(name)) return undefined;
    const own = this.opaque.typeParameters?.find((p) => p.name.text === name.text);
    const symbol = own
      ? this.checker.getSymbolAtLocation(own.name)
      : this.checker.resolveName(name.text, this.opaque, ts.SymbolFlags.Type, false);
    return symbol && canonicalSymbol(this.checker, symbol);
  }

  private global(name: string): ts.Symbol | undefined {
    return this.checker.resolveName(name, undefined, ts.SymbolFlags.Type, false);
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

function childrenOf(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  ts.forEachChild(node, (c) => {
    // A function type's parameter names mean nothing to its type.
    if (!(ts.isParameter(node) && c === node.name && ts.isIdentifier(c))) out.push(c);
  });
  return out;
}
