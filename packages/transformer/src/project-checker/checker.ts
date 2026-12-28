/**
 * A type checker with TypeScript 6's methods that asks a project's TypeScript 7.1.
 * Macros call it as they call TypeScript 6's: with that version's nodes, and they
 * get objects in the shape of its types and symbols back.
 *
 * Where TypeScript 6 has no answer for a node (one that a macro made), this has the
 * same one. Whatever this can't answer is an error (`failure.ts`).
 */

import * as ts from "typescript";
import { isProjectSource, keepFor } from "@typesugar/core";
import type { Api, Node7, Signature7, Sync, Symbol7, Type7 } from "./api.js";
import { AskingAhead, calledFor } from "./ahead.js";
import { Failures } from "./failure.js";
import { Nodes } from "./nodes.js";
import { isLocalSymbol, Objects, refusingUnknown, sevenOf } from "./objects.js";
import { placeOfScope, whereToAsk } from "./one-place.js";
import { editedFiles } from "./open.js";
import { InTheSamePlace } from "./prefetch.js";
import { meaningIn } from "./printed-names.js";
import { Questions } from "./questions.js";
import { Scope } from "./scope.js";
import { TypeNodes } from "./type-nodes.js";

const { SymbolFlags } = ts;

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
  /** For `@typesugar/core`'s `symbolsAtLocations`: asks about them all in one message. */
  aboutToAskSymbolsAt(nodes: readonly ts.Node[]): void;
  /** 7.1 can't make a type. `@typesugar/core`'s `hasUnknownKeys` does without this one. */
  getIndexType: undefined;
  /** The same: `withoutShortCircuit` does without. */
  getNonOptionalType: undefined;
}

type Shape = Partial<ts.TypeChecker> & Internal;

/** Macros look at a declaration here and there in a library, and at most of a small one. */
const MOST_IN_A_LIBRARY = 256;

const isNeverNullish = ({ flags }: ts.Type): boolean =>
  (flags & (ts.TypeFlags.Object | ts.TypeFlags.String | ts.TypeFlags.Number)) !== 0;

/**
 * The checker of `program`, whose counterpart in 7 is `program7`. `asksAhead`: will it be asked
 * about most of a file, as macros ask, once it is asked about one node? `before`: the program that
 * an edit made this one of.
 */
export function createChecker(
  program: ts.Program,
  api: Api,
  program7: Sync.Program,
  failures: Failures,
  { asksAhead = true, before }: { asksAhead?: boolean; before?: ts.Program } = {}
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

  /** The most nodes in a place of a file that are asked about together. */
  const mostIn = (file: ts.SourceFile): number =>
    !asksAhead ? 0 : isProjectSource(program, file) ? Infinity : MOST_IN_A_LIBRARY;
  const inTheSamePlace = new InTheSamePlace(
    api,
    seven,
    nodes,
    questions,
    mostIn,
    (symbols, types) => {
      ahead.names(symbols);
      ahead.types(types);
    },
    before ? editedFiles(before, program) : []
  );
  const counterpart = (node: ts.Node | undefined): Node7 | undefined => nodes.of(node);

  /** A question about a node; undefined for a node that 7 can't know. */
  const at = <T>(method: Method, node: ts.Node): T | undefined => {
    const written = ts.getParseTreeNode(node);
    const node7 = written && counterpart(whereToAsk(method, written));
    if (!node7) return undefined;
    inTheSamePlace.beforeAsking(method, written, node7);
    return ask<T>(method, node7);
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
      get declaration() {
        const { declaration } = info;
        return declaration && (nodes.from(declaration) as ts.IndexSignatureDeclaration);
      },
    };

  const predicates = new Map<Sync.TypePredicate, ts.TypePredicate>();
  const predicates7 = new Map<ts.TypePredicate, Sync.TypePredicate>();

  const properties = new Properties(
    program,
    ask,
    () => objects,
    () => scope.scriptFile(),
    (type) => questions.has("getPropertiesOfType", [sevenOf(type)])
  );

  /** `SymbolFlags.All` is every bit in TypeScript 6, and every flag there is in 7. */
  const known = (meaning: ts.SymbolFlags) => meaning & (api.sync.SymbolFlags.All as number);

  const refuse = (what: string, value: unknown) => {
    if (value !== undefined) throw failures.record(`it can't be asked for ${what}`);
  };

  const checker: Shape = {
    // Of a node
    getSymbolAtLocation(node) {
      const written = ts.getParseTreeNode(node);
      if (!written || !ts.isSourceFile(written)) return symbolAt("getSymbolAtLocation", node);
      // Not by its node, for which 7 would send the whole file's syntax.
      const isKnown = program.getSourceFile(written.fileName) === written;
      return isKnown ? objects.symbol(ask("getSymbolOfSourceFile", written.fileName)) : undefined;
    },
    aboutToAskSymbolsAt(asked) {
      const method = "getSymbolAtLocation";
      const written = asked.flatMap((node) => ts.getParseTreeNode(node) ?? []);
      const unknown = inTheSamePlace.unknownAmong(
        method,
        written.filter((node) => !ts.isSourceFile(node))
      );
      if (unknown.length === 0) return;
      const symbols = questions.send(method, () => seven.getSymbolAtLocation(unknown));
      unknown.forEach((node7, i) => questions.give(method, [node7], symbols[i]));
    },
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
      const node7 = counterpart(location && placeOfScope(name, location));
      return objects.symbol(ask("resolveName", name, known(meaning), node7, !!excludeGlobals));
    },

    // Of a symbol
    getTypeOfSymbolAtLocation(symbol, node) {
      const node7 = counterpart(node);
      return node7 ? objects.type(of("getTypeOfSymbolAtLocation", symbol, node7))! : errorType();
    },
    getTypeOfSymbol(symbol) {
      if (isLocalSymbol(symbol)) return errorType();
      return objects.type(of("getTypeOfSymbol", symbol))!;
    },
    getDeclaredTypeOfSymbol: (symbol) =>
      isLocalSymbol(symbol) ? errorType() : objects.type(of("getDeclaredTypeOfSymbol", symbol))!,
    getAliasedSymbol(symbol) {
      return objects.symbol(of("getAliasedSymbol", symbol));
    },
    getImmediateAliasedSymbol(symbol) {
      return objects.symbol(of("getImmediateAliasedSymbol", symbol));
    },
    getExportSymbolOfSymbol: symbolOf(
      "getExportSymbolOfSymbol"
    ) as ts.TypeChecker["getExportSymbolOfSymbol"],
    getMergedSymbol: symbolOf("getMergedSymbol") as ts.TypeChecker["getMergedSymbol"],
    getExportsOfModule(symbol) {
      const symbols = of<readonly Symbol7[]>("getExportsOfModule", symbol);
      ahead.exports(symbols);
      return objects.symbols(symbols);
    },
    tryGetMemberInModuleExports: (name, symbol) =>
      objects.symbol(of("getMemberInModuleExports", symbol, name)),
    getFullyQualifiedName: (symbol) => of("getFullyQualifiedName", symbol),
    getRootSymbols: (symbol) => objects.symbols(of("getRootSymbols", symbol)),
    isUndefinedSymbol: (symbol) => of("isUndefinedSymbol", symbol),
    isUnknownSymbol: (symbol) => of("isUnknownSymbol", symbol),
    isArgumentsSymbol: (symbol) => of("isArgumentsSymbol", symbol),
    getAmbientModules: () => objects.symbols(ask("getAmbientModules")),

    // Of a type
    getPropertiesOfType(type) {
      const symbols = of<readonly Symbol7[]>("getPropertiesOfType", type);
      ahead.propertiesOfType(symbols);
      return objects.symbols(symbols);
    },
    getPropertyOfType: (type, name) => properties.named(type, name),
    getPrivateIdentifierPropertyOfType(type, name, node) {
      const node7 = counterpart(node);
      return node7 && objects.symbol(of("getPrivateIdentifierPropertyOfType", type, name, node7));
    },
    getTypeOfPropertyOfType: (type, name) =>
      objects.type(of("getTypeOfPropertyOfType", type, name)),
    getAugmentedPropertiesOfType: (type) => type.getApparentProperties(),
    getSignaturesOfType(type, kind) {
      const target = calledFor(type);
      if (target !== type && checker.getSignaturesOfType!(target, kind).length === 0) {
        return [];
      }
      return of<readonly Signature7[]>("getSignaturesOfType", type, kind).map(
        (signature) => objects.signature(signature)!
      );
    },
    getIndexInfosOfType(type) {
      const infos = of<readonly Sync.IndexInfo[]>("getIndexInfosOfType", type);
      return infos.map((info) => indexInfo(info)!);
    },
    getIndexInfoOfType: (type, kind) => indexInfo(of("getIndexInfoOfType", type, kind)),
    getIndexTypeOfType: (type, kind) => objects.type(of("getIndexTypeOfType", type, kind)),
    getBaseTypes: (type) => objects.types(of("getBaseTypes", type)) as ts.BaseType[],
    getBaseTypeOfLiteralType: typeOf(
      "getBaseTypeOfLiteralType"
    ) as ts.TypeChecker["getBaseTypeOfLiteralType"],
    getWidenedType: typeOf("getWidenedType") as ts.TypeChecker["getWidenedType"],
    getAwaitedType: typeOf("getAwaitedType"),
    getNonNullableType: (type) =>
      isNeverNullish(type) ? type : typeOf("getNonNullableType")(type)!,
    getNullableType: (type, flags) => objects.type(of<Type7>("getNullableType", type, flags)),
    getApparentType: typeOf("getApparentType") as ts.TypeChecker["getApparentType"],
    getBaseConstraintOfType: typeOf("getBaseConstraintOfType"),
    getDefaultFromTypeParameter: typeOf("getDefaultFromTypeParameter"),
    getTypeArguments: (type) => objects.types(of("getTypeArguments", type)),
    isArrayType(type) {
      // `T[]` is a reference to `Array`: one question for all of them.
      const { target } = type as ts.TypeReference;
      return target !== undefined && of("isArrayType", target);
    },
    isTupleType(type) {
      // `[A, B]` is a reference to a tuple type, which is told by its flags.
      const { target } = type as ts.TypeReference;
      return target !== undefined && (target.objectFlags & ts.ObjectFlags.Tuple) !== 0;
    },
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
          meaningIn(type, enclosing, flags, checker as ts.TypeChecker, failures)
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
      const meaning = meaningIn(signature, enclosing, flags, checker as ts.TypeChecker, failures);
      return node && typeNodes.convert(node, flags, meaning);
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
    getNonOptionalType: undefined,
  };

  Object.setPrototypeOf(
    checker,
    refusingUnknown("type checker", () => failures)
  );
  const objects = new Objects(
    { checker: checker as ts.TypeChecker, nodes, questions, failures },
    api.sync
  );
  const ahead = new AskingAhead(api, seven, questions, objects);
  const scope = new Scope(program, api, seven, nodes, objects, questions, failures);
  return checker as ts.TypeChecker;
}

/** The names that every object, and every function, has. */
const FOR_ALL = ["Object", "Function", "CallableFunction", "NewableFunction"];

/** A type's properties. */
class Properties {
  private readonly lists = new Map<ts.Type, { first?: string; all?: Map<string, ts.Symbol> }>();
  private forAll: ReadonlySet<string> | undefined;

  constructor(
    private readonly program: ts.Program,
    private readonly ask: <T>(
      method:
        | "getPropertiesOfType"
        | "getPropertyOfType"
        | "resolveName"
        | "getDeclaredTypeOfSymbol",
      ...about: unknown[]
    ) => T,
    private readonly objects: () => Objects,
    private readonly script: () => ts.SourceFile | undefined,
    private readonly isKnown: (type: ts.Type) => boolean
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
    if (list.first === name && !this.isKnown(type)) return askFor();
    list.all ??= new Map(this.of(type).map((p) => [p.escapedName as string, p]));
    const escaped = ts.escapeLeadingUnderscores(name) as string;
    return list.all.get(escaped) ?? (this.namesForAll().has(escaped) ? askFor() : undefined);
  }

  /** After an edit they are the same, unless it changed something global. */
  private namesForAll(): ReadonlySet<string> {
    const script = this.script();
    return (this.forAll ??= keepFor(this.program)(
      "the names that every object has",
      script?.fileName ?? "",
      () => this.findNamesForAll(script)
    ));
  }

  private findNamesForAll(script: ts.SourceFile | undefined): Set<string> {
    const names = new Set<string>();
    const { checker, nodes } = this.objects().owner;
    const script7 = nodes.of(script);
    for (const name of FOR_ALL) {
      const symbol = this.ask<Symbol7>("resolveName", name, SymbolFlags.Interface, script7, false);
      if (!symbol) continue;
      const type = checker.getDeclaredTypeOfSymbol(this.objects().symbol(symbol));
      for (const property of this.of(type)) names.add(property.escapedName as string);
    }
    return names;
  }
}
