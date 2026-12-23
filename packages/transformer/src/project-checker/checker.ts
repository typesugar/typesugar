/**
 * A type checker with TypeScript 6's methods that asks a project's TypeScript 7.1.
 * Macros call it as they call TypeScript 6's: with that version's nodes, and they
 * get objects in the shape of its types and symbols back.
 *
 * Where TypeScript 6 has no answer for a node (one that a macro made), this has the
 * same one. Whatever this can't answer is an error (`failure.ts`).
 */

import * as ts from "typescript";
import type { Api, Node7, Signature7, Sync, Symbol7, Type7 } from "./api.js";
import { Failures } from "./failure.js";
import { Nodes } from "./nodes.js";
import { Objects, refusingUnknown, sevenOf } from "./objects.js";
import { prefetch } from "./prefetch.js";
import { Questions } from "./questions.js";
import { Scope } from "./scope.js";
import { TypeNodes, type Meaning } from "./type-nodes.js";

const { SymbolFlags, TypeFlags } = ts;

/** Methods that TypeScript 6 has for its own use, which its objects or typesugar call. */
interface Internal {
  getTypeOfPropertyOfType(type: ts.Type, name: string): ts.Type | undefined;
  getParameterType(signature: ts.Signature, index: number): ts.Type;
  tryGetMemberInModuleExports(name: string, module: ts.Symbol): ts.Symbol | undefined;
  getTypeArgumentsForResolvedSignature(signature: ts.Signature): readonly ts.Type[] | undefined;
  typePredicateToString(
    predicate: ts.TypePredicate,
    enclosing?: ts.Node,
    flags?: ts.TypeFormatFlags
  ): string;
  createArrayType(element: ts.Type): ts.Type;
  /** 7.1 can't make a type. `@typesugar/core`'s `mappedTypeKeys` does without this one. */
  getIndexType: undefined;
}

type Shape = Partial<ts.TypeChecker> & Internal;

/** The checker of `program`, whose counterpart in 7 is `program7`. */
export function createChecker(
  program: ts.Program,
  api: Api,
  program7: Sync.Program,
  failures: Failures
): ts.TypeChecker {
  const seven = program7.getProject().checker;
  const nodes = new Nodes(program, program7, api.ast, failures);
  const questions = new Questions(failures);
  const typeNodes = new TypeNodes(api.ast, nodes, failures);

  type Method = Exclude<keyof typeof seven, "dispose">;
  /** Asks 7's method of that name. */
  const ask = <T>(method: Method, ...about: unknown[]): T =>
    questions.ask(method, about, () =>
      (seven[method] as unknown as (...of: unknown[]) => T)(...about)
    );

  const asked = new Set<ts.SourceFile>();
  /** 7's node, after the usual questions about a file that macros see for the first time. */
  const counterpart = (node: ts.Node | undefined): Node7 | undefined => {
    const node7 = nodes.of(node);
    if (!node7) return undefined;
    const file = ts.getParseTreeNode(node)!.getSourceFile();
    if (!asked.has(file)) {
      asked.add(file);
      if (!file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file)) {
        prefetch(file, api, seven, nodes, questions);
      }
    }
    return node7;
  };

  /** A question about a node; undefined for a node that 7 can't know. */
  const at = <T>(method: Method, node: ts.Node): T | undefined => {
    const node7 = counterpart(node);
    return node7 && ask<T>(method, node7);
  };
  const typeAt = (method: Method, node: ts.Node) => objects.type(at<Type7>(method, node));
  const symbolAt = (method: Method, node: ts.Node) => objects.symbol(at<Symbol7>(method, node));
  const signatureAt = (method: Method, node: ts.Node) =>
    objects.signature(at<Signature7>(method, node));

  type Any6 = ts.Type | ts.Symbol | ts.Signature;
  /** A question about a type, a symbol or a signature, and perhaps something plain. */
  const of = <T>(method: Method, object: Any6, ...rest: unknown[]): T =>
    ask(method, sevenOf(object), ...rest);
  const typeOf = (method: Method) => (object: Any6) => objects.type(of<Type7>(method, object));
  const symbolOf = (method: Method) => (object: Any6) =>
    objects.symbol(of<Symbol7>(method, object));
  const plain = (method: Method) => () => objects.type(ask<Type7>(method));

  /** TypeScript 6's type for a node it can't resolve: an `any` with another name. */
  let unresolved: ts.Type | undefined;
  const errorType = () => (unresolved ??= objects.typeNamed(ask<Type7>("getAnyType"), "error"));

  const indexInfo = (info: Sync.IndexInfo | undefined): ts.IndexInfo | undefined =>
    info && {
      keyType: objects.type(info.keyType),
      type: objects.type(info.valueType),
      isReadonly: info.isReadonly,
      declaration:
        info.declaration && (nodes.from(info.declaration) as ts.IndexSignatureDeclaration),
    };

  const predicates = new Map<Sync.TypePredicate, ts.TypePredicate>();
  const predicates7 = new Map<ts.TypePredicate, Sync.TypePredicate>();

  const properties = new Properties(
    ask,
    () => objects,
    () => scope.scriptFile()
  );

  /**
   * What a name in a printed type stands for. 7 doesn't say, so it is looked for among
   * the symbols that make up the type. One that isn't what the name means at `enclosing`
   * is returned before one that is: callers ask so as to find out whether they differ.
   */
  const meaningIn =
    (parts: () => readonly (ts.Type | ts.Symbol)[], enclosing: ts.Node | undefined): Meaning =>
    (name) => {
      const any = SymbolFlags.Type | SymbolFlags.Value | SymbolFlags.Namespace | SymbolFlags.Alias;
      const resolved = checker.resolveName!(name, enclosing, any, false);
      const target = (symbol: ts.Symbol) =>
        symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol!(symbol) : symbol;
      const here = resolved && target(resolved);
      for (const symbol of symbolsOf(parts(), checker as ts.TypeChecker)) {
        if (symbol.name === name && target(symbol) !== here) return symbol;
      }
      return resolved;
    };

  /** `SymbolFlags.All` is every bit in TypeScript 6, and every flag there is in 7. */
  const known = (meaning: ts.SymbolFlags) => meaning & (api.sync.SymbolFlags.All as number);

  const refuse = (what: string, value: unknown) => {
    if (value !== undefined) throw failures.record(`it can't be asked for ${what}`);
  };

  const checker: Shape = {
    // Of a node
    getSymbolAtLocation: (node) => symbolAt("getSymbolAtLocation", node),
    getTypeAtLocation: (node) => typeAt("getTypeAtLocation", node) ?? errorType(),
    getTypeFromTypeNode: (node) => typeAt("getTypeFromTypeNode", node) ?? errorType(),
    getResolvedSignature(node, candidates, argumentCount) {
      refuse("the candidates of a call", candidates ?? argumentCount);
      return signatureAt("getResolvedSignature", node);
    },
    getSignatureFromDeclaration: (node) => signatureAt("getSignatureFromDeclaration", node),
    getContextualType(node, flags?: unknown) {
      refuse("a contextual type with flags", flags || undefined);
      return typeAt("getContextualType", node);
    },
    getShorthandAssignmentValueSymbol: (node) =>
      node && symbolAt("getShorthandAssignmentValueSymbol", node),
    getExportSpecifierLocalTargetSymbol: (node) =>
      symbolAt("getExportSpecifierLocalTargetSymbol", node),
    getPropertySymbolOfDestructuringAssignment: (node) =>
      symbolAt("getPropertySymbolOfDestructuringAssignment", node),
    getConstantValue: (node) => at("getConstantValue", node),
    isImplementationOfOverload: (node) => at("isImplementationOfOverload", node),
    isOptionalParameter: (node) => at("isOptionalParameter", node) ?? false,
    getSymbolsInScope: (node, meaning) => scope.at(node, known(meaning)),
    resolveName(name, location, meaning, excludeGlobals) {
      const node7 = counterpart(location);
      return objects.symbol(ask("resolveName", name, known(meaning), node7, !!excludeGlobals));
    },

    // Of a symbol
    getTypeOfSymbolAtLocation(symbol, node) {
      const node7 = counterpart(node);
      return node7 ? objects.type(of("getTypeOfSymbolAtLocation", symbol, node7))! : errorType();
    },
    getTypeOfSymbol: typeOf("getTypeOfSymbol") as ts.TypeChecker["getTypeOfSymbol"],
    getDeclaredTypeOfSymbol: typeOf(
      "getDeclaredTypeOfSymbol"
    ) as ts.TypeChecker["getDeclaredTypeOfSymbol"],
    getAliasedSymbol: symbolOf("getAliasedSymbol") as ts.TypeChecker["getAliasedSymbol"],
    getImmediateAliasedSymbol: symbolOf("getImmediateAliasedSymbol"),
    getExportSymbolOfSymbol: symbolOf(
      "getExportSymbolOfSymbol"
    ) as ts.TypeChecker["getExportSymbolOfSymbol"],
    getMergedSymbol: symbolOf("getMergedSymbol") as ts.TypeChecker["getMergedSymbol"],
    getExportsOfModule: (symbol) => objects.symbols(of("getExportsOfModule", symbol)),
    tryGetMemberInModuleExports: (name, symbol) =>
      objects.symbol(of("getMemberInModuleExports", symbol, name)),
    getFullyQualifiedName: (symbol) => of("getFullyQualifiedName", symbol),
    getRootSymbols: (symbol) => objects.symbols(of("getRootSymbols", symbol)),
    isUndefinedSymbol: (symbol) => of("isUndefinedSymbol", symbol),
    isUnknownSymbol: (symbol) => of("isUnknownSymbol", symbol),
    isArgumentsSymbol: (symbol) => of("isArgumentsSymbol", symbol),
    getAmbientModules: () => objects.symbols(ask("getAmbientModules")),

    // Of a type
    getPropertiesOfType: (type) => properties.of(type),
    getPropertyOfType: (type, name) => properties.named(type, name),
    getPrivateIdentifierPropertyOfType(type, name, node) {
      const node7 = counterpart(node);
      return node7 && objects.symbol(of("getPrivateIdentifierPropertyOfType", type, name, node7));
    },
    getTypeOfPropertyOfType: (type, name) =>
      objects.type(of("getTypeOfPropertyOfType", type, name)),
    getAugmentedPropertiesOfType: (type) => type.getApparentProperties(),
    getSignaturesOfType: (type, kind) =>
      of<readonly Signature7[]>("getSignaturesOfType", type, kind).map(
        (signature) => objects.signature(signature)!
      ),
    getIndexInfosOfType: (type) =>
      of<readonly Sync.IndexInfo[]>("getIndexInfosOfType", type).map((info) => indexInfo(info)!),
    getIndexInfoOfType: (type, kind) => indexInfo(of("getIndexInfoOfType", type, kind)),
    getIndexTypeOfType: (type, kind) => objects.type(of("getIndexTypeOfType", type, kind)),
    getBaseTypes: (type) => objects.types(of("getBaseTypes", type)) as ts.BaseType[],
    getBaseTypeOfLiteralType: typeOf(
      "getBaseTypeOfLiteralType"
    ) as ts.TypeChecker["getBaseTypeOfLiteralType"],
    getWidenedType: typeOf("getWidenedType") as ts.TypeChecker["getWidenedType"],
    getAwaitedType: typeOf("getAwaitedType"),
    getNonNullableType: typeOf("getNonNullableType") as ts.TypeChecker["getNonNullableType"],
    getNullableType: (type, flags) => objects.type(of<Type7>("getNullableType", type, flags)),
    getApparentType: typeOf("getApparentType") as ts.TypeChecker["getApparentType"],
    getBaseConstraintOfType: typeOf("getBaseConstraintOfType"),
    getDefaultFromTypeParameter: typeOf("getDefaultFromTypeParameter"),
    getTypeArguments: (type) => objects.types(of("getTypeArguments", type)),
    isArrayType: (type) => of("isArrayType", type),
    isTupleType: (type) => of("isTupleType", type),
    isArrayLikeType: (type) => of("isArrayLikeType", type),
    isTypeAssignableTo: (source, target) =>
      source === target || of("isTypeAssignableTo", source, sevenOf(target)),

    // Of a signature
    getReturnTypeOfSignature: typeOf(
      "getReturnTypeOfSignature"
    ) as ts.TypeChecker["getReturnTypeOfSignature"],
    getParameterType: (signature, index) =>
      objects.type(of<Type7>("getParameterType", signature, index)),
    getTypeArgumentsForResolvedSignature(signature) {
      const types = of<readonly Type7[]>("getTypeArgumentsForResolvedSignature", signature);
      return types?.length ? objects.types(types) : undefined;
    },
    getTypePredicateOfSignature(signature) {
      const predicate7 = of<Sync.TypePredicate>("getTypePredicateOfSignature", signature);
      if (!predicate7) return undefined;
      let predicate = predicates.get(predicate7);
      if (!predicate) {
        const { kind, type, parameterName, parameterIndex } = predicate7;
        const parts = { kind, type: objects.type(type), parameterName, parameterIndex };
        predicate = parts as unknown as ts.TypePredicate;
        predicates.set(predicate7, predicate);
        predicates7.set(predicate, predicate7);
      }
      return predicate;
    },

    // Written out
    typeToString: (type, enclosing, flags) =>
      of("typeToString", type, counterpart(enclosing), flags),
    symbolToString: (symbol, enclosing, meaning, flags) =>
      of("symbolToString", symbol, counterpart(enclosing), meaning, flags),
    signatureToString(signature, enclosing, flags, kind) {
      refuse("a signature's text as another kind", kind);
      const text = of<string>("signatureToString", signature, counterpart(enclosing), flags);
      // TypeScript 6 writes a constructor's as a call, unless it is asked for the other kind.
      return text.startsWith("new ") ? text.slice("new ".length) : text;
    },
    typePredicateToString(predicate, enclosing, flags) {
      const predicate7 = predicates7.get(predicate);
      if (!predicate7) throw failures.record("it was given a type predicate it didn't make");
      return ask("typePredicateToString", predicate7, counterpart(enclosing), flags);
    },
    typeToTypeNode(type, enclosing, flags) {
      const node = of<Node7>("typeToTypeNode", type, counterpart(enclosing), flags);
      return (
        node &&
        (typeNodes.convert(
          node,
          flags,
          meaningIn(() => [type], enclosing)
        ) as ts.TypeNode)
      );
    },
    signatureToSignatureDeclaration: ((
      signature: ts.Signature,
      kind: ts.SyntaxKind,
      enclosing: ts.Node | undefined,
      flags: ts.NodeBuilderFlags | undefined
    ) => {
      const kind7 = nodes.kind7Of(kind);
      const node = of<Node7>(
        "signatureToSignatureDeclaration",
        signature,
        kind7,
        counterpart(enclosing),
        flags
      );
      const parts = () => {
        const { typeParameters = [], parameters } = signature;
        return [...typeParameters, ...parameters, signature.getReturnType()];
      };
      return node && typeNodes.convert(node, flags, meaningIn(parts, enclosing));
    }) as ts.TypeChecker["signatureToSignatureDeclaration"],

    // The same for every program
    getStringLiteralType: (value) =>
      objects.type(ask<Type7>("getStringLiteralType", value)) as never,
    getNumberLiteralType: (value) =>
      objects.type(ask<Type7>("getNumberLiteralType", value)) as never,
    ...Object.fromEntries(
      (
        [
          ...["getAnyType", "getStringType", "getNumberType", "getBooleanType", "getVoidType"],
          ...["getUndefinedType", "getNullType", "getNeverType", "getUnknownType"],
          ...["getBigIntType", "getESSymbolType", "getNonPrimitiveType"],
          ...["getFalseType", "getTrueType"],
        ] as Method[]
      ).map((method) => [method, plain(method)])
    ),

    createArrayType(element) {
      const text = checker.typeToString!(element);
      throw failures.record(`it can't make the type of an array of \`${text}\``);
    },
    getIndexType: undefined,
  };

  Object.setPrototypeOf(
    checker,
    refusingUnknown("type checker", () => failures)
  );
  const objects = new Objects(
    { checker: checker as ts.TypeChecker, nodes, questions, failures },
    api.sync
  );
  const scope = new Scope(program, api, seven, nodes, objects, questions);
  return checker as ts.TypeChecker;
}

/** The names that every object, and every function, has. */
const FOR_ALL = ["Object", "Function", "CallableFunction", "NewableFunction"];

/** A type's properties. */
class Properties {
  private readonly lists = new Map<ts.Type, { first?: string; all?: Map<string, ts.Symbol> }>();
  private forAll: Set<string> | undefined;

  constructor(
    private readonly ask: <T>(
      method:
        | "getPropertiesOfType"
        | "getPropertyOfType"
        | "resolveName"
        | "getDeclaredTypeOfSymbol",
      ...about: unknown[]
    ) => T,
    private readonly objects: () => Objects,
    private readonly script: () => ts.SourceFile | undefined
  ) {}

  of(type: ts.Type): ts.Symbol[] {
    return this.objects().symbols(this.ask("getPropertiesOfType", sevenOf(type)));
  }

  /**
   * One property. Macros that look for one often look for several, so the second
   * question about a type fetches them all. That list leaves out what every object
   * or function has (`toString`, `call`): 7 is asked about those by name.
   */
  named(type: ts.Type, name: string): ts.Symbol | undefined {
    const askFor = () =>
      this.objects().symbol(this.ask<Symbol7>("getPropertyOfType", sevenOf(type), name));
    let list = this.lists.get(type);
    if (!list) this.lists.set(type, (list = { first: name }));
    if (list.first === name) return askFor();
    list.all ??= new Map(this.of(type).map((p) => [p.escapedName as string, p]));
    const escaped = ts.escapeLeadingUnderscores(name) as string;
    return list.all.get(escaped) ?? (this.namesForAll().has(escaped) ? askFor() : undefined);
  }

  private namesForAll(): ReadonlySet<string> {
    if (this.forAll) return this.forAll;
    const names = new Set<string>();
    const { checker, nodes } = this.objects().owner;
    const script = nodes.of(this.script());
    for (const name of FOR_ALL) {
      const symbol = this.ask<Symbol7>("resolveName", name, SymbolFlags.Interface, script, false);
      if (!symbol) continue;
      const type = checker.getDeclaredTypeOfSymbol(this.objects().symbol(symbol));
      for (const property of this.of(type)) names.add(property.escapedName as string);
    }
    return (this.forAll = names);
  }
}

/** The symbols of the types that a printed type names, from the outside in. */
function* symbolsOf(
  parts: readonly (ts.Type | ts.Symbol)[],
  checker: ts.TypeChecker
): Iterable<ts.Symbol> {
  const seen = new Set<ts.Type>();
  const queue: ts.Type[] = [];
  const add = (type: ts.Type | undefined) => {
    if (type && !seen.has(type)) {
      seen.add(type);
      queue.push(type);
    }
  };
  for (const part of parts) {
    if ("escapedName" in part && "getDeclarations" in part)
      add(checker.getTypeOfSymbol(part as ts.Symbol));
    else add(part as ts.Type);
  }
  for (const type of queue) {
    if (type.aliasSymbol) {
      yield type.aliasSymbol;
      type.aliasTypeArguments?.forEach(add);
    }
    const { symbol } = type as { symbol?: ts.Symbol };
    if (symbol) {
      yield symbol;
      // `A.B` starts with `A`.
      for (let at = parentOf(symbol); at; at = parentOf(at)) yield at;
    }
    if (type.flags & TypeFlags.UnionOrIntersection) (type as ts.UnionType).types.forEach(add);
    if (type.isTypeParameter()) {
      add(type.getConstraint());
      add(type.getDefault());
    }
    if (type.flags & TypeFlags.IndexedAccess) {
      add((type as ts.IndexedAccessType).objectType);
      add((type as ts.IndexedAccessType).indexType);
    }
    if (type.flags & TypeFlags.Index) add((type as ts.IndexType).type);
    if (type.flags & TypeFlags.Conditional) {
      const { checkType, extendsType, resolvedTrueType, resolvedFalseType } =
        type as ts.ConditionalType;
      [checkType, extendsType, resolvedTrueType, resolvedFalseType].forEach(add);
    }
    if (!(type.flags & TypeFlags.Object)) continue;
    const { objectFlags } = type as ts.ObjectType;
    if (objectFlags & ts.ObjectFlags.Reference) {
      checker.getTypeArguments(type as ts.TypeReference).forEach(add);
    } else if (objectFlags & ts.ObjectFlags.Anonymous) {
      // Written out member by member.
      for (const property of type.getProperties()) add(checker.getTypeOfSymbol(property));
      for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
        signature.parameters.forEach((p) => add(checker.getTypeOfSymbol(p)));
        add(signature.getReturnType());
      }
    }
  }
}

const parentOf = (symbol: ts.Symbol): ts.Symbol | undefined =>
  (symbol as { parent?: ts.Symbol }).parent;
