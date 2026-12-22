/**
 * Instance-method sugar: `receiver.method(args)` -> `Companion.method(receiver, ...args)`
 * for a typeclass method (e.g. a derived `p.equals(q)` -> `Point.Eq.equals(p, q)`).
 *
 * Ported from the legacy `@typesugar/transformer` pipeline (PEP-056 Wave 1) --
 * the one capability transformer-core never had, which is why the browser
 * playground could never rewrite `.equals()`-style sugar (PEP-052's own
 * "Implementation status" section names this gap explicitly).
 *
 * @see PEP-056 Wave 1
 */

import * as ts from "typescript";

import {
  resolveInstance,
  getMethodCandidates,
  getOpMapForTypeclass,
  derivedTypeclassesOf,
  type ResolvedInstance,
} from "@typesugar/macros";

import {
  KNOWN_GLOBALS,
  MacroContextImpl,
  globalResolutionScope,
  isInOptedOutScope,
  isSyntheticNode,
  preserveSourceMap,
  cloneWithoutComments,
  appliedDeriveTagNames,
  TypeclassRefSet,
  sameTypeclassRef,
  type TypeclassRef,
} from "@typesugar/core";

import {
  inferSugaredExpressionType,
  type ResolveMacroFn,
  type ResolveExtensionFn,
} from "./rewriting.js";
import type { VisitFn } from "./transformer-utils.js";

// Built-in container/global types whose native methods (map/filter/then/...) must
// never be hijacked by typeclass instance-method sugar -- rewriting `arr.map(fn)`
// into a typeclass call is always wrong; native usage stays a plain method call.
// Names of GLOBAL types: see isBuiltinMethodReceiver for how a type is compared.
const BUILTIN_METHOD_RECEIVER_NAMES: ReadonlySet<string> = new Set([
  "Array",
  "ReadonlyArray",
  "Promise",
  "Map",
  "ReadonlyMap",
  "Set",
  "ReadonlySet",
  "WeakMap",
  "WeakSet",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Date",
  "RegExp",
  "Iterator",
  "AsyncIterator",
  "Generator",
  "AsyncGenerator",
]);

/**
 * Is `type` one of the built-in container types above? The name only counts
 * for a symbol of the global scope, so a user module's own `Generator` is not
 * one. Nor is a user's alias for one (`type Ids = number[]`): an instance
 * written for the alias is meant for its method syntax.
 */
function isBuiltinMethodReceiver(type: ts.Type): boolean {
  const symbol = type.aliasSymbol ? undefined : type.getSymbol();
  if (!symbol || !BUILTIN_METHOD_RECEIVER_NAMES.has(symbol.name)) return false;
  return (symbol.declarations ?? []).some(
    ({ parent }) =>
      (ts.isSourceFile(parent) && !ts.isExternalModule(parent)) ||
      (ts.isModuleBlock(parent) && (parent.parent.flags & ts.NodeFlags.GlobalAugmentation) !== 0)
  );
}

/** A resolved typeclass instance to emit as the method-sugar rewrite target. */
interface MethodSugarInstance {
  /**
   * The value to call: an instance (`eqPoint`) or a companion path
   * (`Point.Eq`, `Geo.Point.Eq`). Its first segment is the name
   * `sourceModule` exports, or a name in scope at the call without one.
   */
  reference: string;
  /** The specifier to import the first segment from. */
  sourceModule?: string;
  /** The file declaring a companion's type, when it is not the current one. */
  declaringFile?: string;
  /** Why this file can't name the companion: reported instead of a rewrite. */
  unreachable?: string;
}

/**
 * Resolve `receiver.method(args)` as a typeclass instance method and rewrite it
 * to the companion call `Companion.method(receiver, ...args)`.
 *
 * Maps the method name to the typeclass(es) declaring it, then looks up an
 * instance for the receiver's type. Ambiguity (two typeclasses with the same
 * method, both with an instance for the type) is an error -- the user should
 * call the companion form to disambiguate.
 *
 * Gated on activation, mirroring `tryRewriteTypeclassOperator`: method sugar
 * only rewrites if the using file activated the declaring typeclass's method
 * syntax -- either by importing a `@syntax-methods <TC>` (or
 * `@syntax-operators <TC>`, tier 3 superset of tier 2) marker module, or by
 * defining the typeclass in this file ("you don't import what you define").
 * No activation -> the call stays a plain, unrewritten method call (a native
 * TS compile error if the type has no such method, same as without typesugar).
 *
 * Called from the same call-expression dispatch site as
 * `tryRewriteExtensionMethod` and `tryRewriteOpaqueMethodCall` (all three
 * rewrite `receiver.method(args)`), as the LAST resort once both have been
 * exhausted -- mirroring the legacy pipeline's precedence, where the type
 * rewrite registry (opaque erasure) and a native/extension method both took
 * priority over typeclass method sugar. Since this function is a sibling
 * dispatcher rather than nested inside `tryRewriteExtensionMethod` the way
 * legacy nested it, it independently re-checks the guards legacy's shared
 * call chain applied before ever reaching method-sugar resolution: an
 * opted-out scope, an expression-macro receiver, an unreliable receiver type,
 * and a receiver that already has a *native* property/method of this name
 * (unless an extension forces the rewrite, e.g. an interface augmentation
 * with no real implementation).
 */
export function tryResolveTypeclassMethod(
  ctx: MacroContextImpl,
  verbose: boolean,
  visit: VisitFn,
  resolveMacroFromSymbol: ResolveMacroFn,
  resolveExtensionFromImports: ResolveExtensionFn,
  node: ts.CallExpression
): ts.Expression | undefined {
  // Skip synthetic nodes (from macro-generated code) -- the type checker can
  // throw on nodes whose symbols lack initialized links.
  if (isSyntheticNode(node)) {
    return undefined;
  }

  if (isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "extensions")) {
    return undefined;
  }

  const propAccess = node.expression as ts.PropertyAccessExpression;
  const methodName = propAccess.name.text;
  const receiver = propAccess.expression;

  // A call receiver that is itself an expression-macro invocation
  // (`someMacro(...).method(...)`) is never typeclass method sugar.
  if (ts.isCallExpression(receiver) && ts.isIdentifier(receiver.expression)) {
    const calleeName = receiver.expression.text;
    const calleeMacro = resolveMacroFromSymbol(receiver.expression, calleeName, "expression");
    if (calleeMacro) {
      return undefined;
    }
  }

  let receiverType = ctx.typeChecker.getTypeAtLocation(receiver);
  // `const c = p.clone(); c.equals(p)`: `c` is typed from a call the checker
  // could not type (an error type). Recover it from the sugar it initialises
  // from (docs start #3).
  if (!ctx.isTypeReliable(receiverType)) {
    receiverType =
      inferSugaredExpressionType(ctx, resolveExtensionFromImports, receiver, 0) ?? receiverType;
  }
  if (!ctx.isTypeReliable(receiverType)) {
    return undefined;
  }

  // If the receiver's type NATIVELY declares this method, leave the call alone
  // -- unless an in-scope extension forces the rewrite (e.g. the interface was
  // augmented to satisfy the type checker but has no real implementation).
  // Mirrors the equivalent guard in `tryRewriteExtensionMethod`; recomputed
  // here rather than shared because this function runs as an independent
  // sibling dispatcher, not nested inside that one.
  const existingProp = receiverType.getProperty(methodName);
  let forceRewrite = false;
  if (existingProp) {
    const potentialExt = resolveExtensionFromImports(node, methodName, receiverType);
    if (potentialExt) {
      const receiverText = ts.isIdentifier(receiver) ? receiver.text : null;
      const isSameObject = receiverText && potentialExt.qualifier === receiverText;
      if (!isSameObject) {
        forceRewrite = true;
      }
    }
  }
  if (existingProp && !forceRewrite) {
    return undefined;
  }

  const sfn = ctx.sourceFile.fileName;
  const activatedMethods = globalResolutionScope.getActivatedMethodSyntax(sfn);
  const definedTcs = globalResolutionScope.getDefinedTypeclasses(sfn);
  const activatedForMethods =
    definedTcs.size === 0
      ? activatedMethods
      : new TypeclassRefSet([...activatedMethods, ...definedTcs]);
  if (activatedForMethods.size === 0) return undefined;

  const candidates = getMethodCandidates(ctx.program, activatedForMethods, methodName);
  if (candidates.length === 0) return undefined;

  const views = receiverViews(ctx, receiver, receiverType);
  const typeName = ctx.typeChecker.typeToString(views[0].type);

  let matched: MethodSugarInstance | undefined;
  let matchedTc: TypeclassRef | undefined;
  let isStatic = false;
  for (const { typeclass } of candidates) {
    // Resolve the instance purely from scope (PEP-052): an imported/local
    // `@impl`/`@instance` value, or a `@derive(TC)` companion on the receiver's
    // type. No process-global instance registry.
    let inst: MethodSugarInstance | undefined;
    for (const view of views) {
      if (isBuiltinMethodReceiver(view.type)) continue;
      // A literal receiver -- `(7).show()`, `const n = 3; n.show()`,
      // `"s".show()` -- is typed as its literal type (`7`), which no
      // `@impl Show<number>` is declared for: retry with its base type
      // (`number`), widened by the checker, never by its printed text ("7").
      for (const type of new Set([view.type, widenLiteralType(ctx.typeChecker, view.type)])) {
        inst = resolveMethodSugarInstance(ctx, node, type, typeclass);
        if (inst) break;
      }
      if (inst) {
        isStatic = view.isStatic;
        break;
      }
    }
    if (inst) {
      if (matched) {
        ctx.reportError(
          node,
          `Ambiguous method '${methodName}' for type '${typeName}': both ` +
            `${matchedTc?.name} and ${typeclass.name} provide it. Use the companion form ` +
            `(e.g. ${typeName}.${typeclass.name}.${methodName}(...)) to disambiguate.`
        );
        return undefined;
      }
      matched = inst;
      matchedTc = typeclass;
    }
  }

  if (!matched) return undefined;

  const factory = ctx.factory;

  const instName = matched.reference;
  const importName = instName.split(".")[0];

  if (matched.unreachable) {
    ctx.reportError(
      node,
      `typesugar cannot rewrite '.${methodName}()' to '${instName}.${methodName}(...)': ` +
        matched.unreachable
    );
    return undefined;
  }

  // `ctx.ensureImport` returns a bare identifier WITHOUT registering an import
  // for any name in KNOWN_GLOBALS (File, Request, Response, Worker, Map, ...),
  // so a user companion with such a name would silently bind to the runtime
  // global. Only proceed when this file itself already binds the name to the
  // right declaration (an import of it, or a local declaration).
  if (matched.sourceModule && KNOWN_GLOBALS.has(importName)) {
    if (!fileBindsName(ctx, node, importName, matched.declaringFile)) {
      ctx.reportError(
        node,
        `typesugar cannot rewrite '.${methodName}()' to '${instName}.${methodName}(...)': ` +
          `'${importName}' would resolve to the global '${importName}', not the one from ` +
          `'${matched.sourceModule}'. Import '${importName}' from '${matched.sourceModule}' explicitly.`
      );
      return undefined;
    }
  }

  // Imports the first segment if this file doesn't (as a value) already, under
  // an alias when its name is taken here.
  const instanceRef = matched.sourceModule
    ? ctx.ensureImport(importName, matched.sourceModule)
    : factory.createIdentifier(importName);
  const methodAccess = [...instName.split(".").slice(1), methodName].reduce<ts.Expression>(
    (base, name) => factory.createPropertyAccessExpression(base, name),
    instanceRef
  );

  // The receiver becomes the first argument; existing args follow. A static
  // receiver (the class itself) is not an argument. `super` is not an
  // expression: the object `super.equals(o)` calls the method on is `this`.
  const visitedArgs = node.arguments.map((a) => ts.visitNode(a, visit) as ts.Expression);
  const receiverArg = (): ts.Expression =>
    receiver.kind === ts.SyntaxKind.SuperKeyword
      ? factory.createThis()
      : cloneWithoutComments(ts.visitNode(receiver, visit) as ts.Expression);
  const rewritten = factory.createCallExpression(
    methodAccess,
    undefined,
    isStatic ? visitedArgs : [receiverArg(), ...visitedArgs]
  );

  if (verbose) {
    console.log(
      `[typesugar] Rewriting typeclass method: ${typeName}.${methodName}() -> ${instName}.${methodName}(...)`
    );
  }

  return preserveSourceMap(rewritten, node);
}

/**
 * The type a typeclass method-sugar call (`p.clone()`) will have after its
 * rewrite, for a call the checker typed as an error: when exactly one
 * activated typeclass declaring `method` has an instance (or a `@derive`
 * companion) for the receiver, and that method's declared return type is the
 * typeclass's own type parameter (`clone(a: A): A`), the result is the type the
 * instance is for: the receiver's own, or for a class (`User.fromJson(json)`)
 * its instance type, by the same {@link receiverViews} as the rewrite. Anything
 * else (other return types, ambiguity) is not inferred.
 *
 * Quiet by design: it reports nothing, because the call it inspects is itself
 * rewritten (and diagnosed) on its own visit. Only original nodes reach the
 * checker (via {@link inferSugaredExpressionType}).
 */
export function inferMethodSugarCallType(
  ctx: MacroContextImpl,
  resolveExtensionFromImports: ResolveExtensionFn,
  call: ts.CallExpression,
  depth: number
): ts.Type | undefined {
  if (isSyntheticNode(call) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
  const methodName = call.expression.name.text;
  const receiver = call.expression.expression;
  const receiverType = inferSugaredExpressionType(
    ctx,
    resolveExtensionFromImports,
    receiver,
    depth + 1
  );
  if (!receiverType || !ctx.isTypeReliable(receiverType)) return undefined;
  if (receiverType.getProperty(methodName)) return undefined;

  const sfn = ctx.sourceFile.fileName;
  const activatedMethods = globalResolutionScope.getActivatedMethodSyntax(sfn);
  const definedTcs = globalResolutionScope.getDefinedTypeclasses(sfn);
  const activated =
    definedTcs.size === 0
      ? activatedMethods
      : new TypeclassRefSet([...activatedMethods, ...definedTcs]);
  if (activated.size === 0) return undefined;

  const views = receiverViews(ctx, receiver, receiverType).filter(
    (view) => !isBuiltinMethodReceiver(view.type)
  );
  let found: TypeclassRef | undefined;
  let result: ts.Type | undefined;
  for (const { typeclass } of getMethodCandidates(ctx.program, activated, methodName)) {
    const view = views.find((v) => hasInstance(ctx, v.type, typeclass));
    if (!view) continue;
    if (found) return undefined; // ambiguous: reported by the call's own rewrite
    found = typeclass;
    result = view.type;
  }
  if (!found) return undefined;

  const def = getOpMapForTypeclass(ctx.program, found)?.def;
  const method = def?.methods.find((m) => m.name === methodName);
  if (!def || !method || method.returnType !== def.typeParam) return undefined;
  return result;
}

/**
 * Would {@link resolveMethodSugarInstance} find an instance of `typeclass` for
 * `type`, or for the base type of a literal one? Reports nothing.
 */
function hasInstance(ctx: MacroContextImpl, type: ts.Type, typeclass: TypeclassRef): boolean {
  for (const candidate of new Set([type, widenLiteralType(ctx.typeChecker, type)])) {
    try {
      if (resolveInstance(ctx, typeclass, candidate)?.kind === "resolved") return true;
    } catch {
      // Quiet: the call's own rewrite reports a resolution failure.
    }
  }
  return (
    !isTypeValue(ctx.typeChecker, type) && typeDerivesTypeclass(ctx, type, typeclass) !== undefined
  );
}

/**
 * The base type of a literal type (`7` -> `number`, `"s"` -> `string`,
 * `true` -> `boolean`, an enum member -> its enum), or of a union of literals;
 * any other type is returned unchanged. Decided by the checker
 * (`getBaseTypeOfLiteralType`, keyed on type flags), not by printed text.
 */
function widenLiteralType(checker: ts.TypeChecker, t: ts.Type): ts.Type {
  const isLiteral = (m: ts.Type) => (m.flags & ts.TypeFlags.Literal) !== 0;
  if (!(t.isUnion() ? t.types.every(isLiteral) : isLiteral(t))) return t;
  return checker.getBaseTypeOfLiteralType(t);
}

/** A type to resolve the method's instance for. */
interface ReceiverView {
  type: ts.Type;
  /** The receiver only names the type, and is not passed as an argument. */
  isStatic: boolean;
}

/**
 * What `receiver.method()` can be a call on, in order. An ordinary value: its
 * own type. A class, or the companion namespace of an interface or type alias
 * (`User.fromJson(json)`): the instance type, whose instance the call goes to
 * without the receiver. The same value under another name (`const U = User`, a
 * parameter): an instance declared for the value's own type
 * (`@impl Members<typeof User>`), then the instance type.
 */
function receiverViews(
  ctx: MacroContextImpl,
  receiver: ts.Expression,
  receiverType: ts.Type
): ReceiverView[] {
  const checker = ctx.typeChecker;
  let named: ts.Symbol | undefined;
  if (
    (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver)) &&
    !isSyntheticNode(receiver)
  ) {
    named = checker.getSymbolAtLocation(receiver);
    if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
  }
  if (named && hasInstanceSide(named)) {
    return [{ type: checker.getDeclaredTypeOfSymbol(named), isStatic: true }];
  }

  const own: ReceiverView = { type: receiverType, isStatic: false };
  const sym = receiverType.getSymbol();
  // Dropping the receiver must not drop work it does (`load().fromJson(json)`).
  return sym &&
    hasInstanceSide(sym) &&
    isTypeValue(checker, receiverType) &&
    isPlainReference(receiver)
    ? [own, { type: checker.getDeclaredTypeOfSymbol(sym), isStatic: true }]
    : [own];
}

/** Does `sym` declare a class, or an interface or type alias merged with a companion namespace? */
function hasInstanceSide(sym: ts.Symbol): boolean {
  const { Class, Interface, TypeAlias, ValueModule } = ts.SymbolFlags;
  return (
    (sym.flags & Class) !== 0 ||
    ((sym.flags & (Interface | TypeAlias)) !== 0 && (sym.flags & ValueModule) !== 0)
  );
}

/**
 * Is `type` the type of a type's VALUE side: a class constructor, an enum
 * object, or the companion namespace merged with an interface or type alias?
 */
function isTypeValue(checker: ts.TypeChecker, type: ts.Type): boolean {
  const sym = type.getSymbol();
  return (
    sym !== undefined &&
    (hasInstanceSide(sym) || (sym.flags & ts.SymbolFlags.Enum) !== 0) &&
    checker.getTypeOfSymbol(sym) === type
  );
}

/** An expression that only names a value. */
function isPlainReference(e: ts.Expression): boolean {
  return (
    ts.isIdentifier(e) ||
    e.kind === ts.SyntaxKind.ThisKeyword ||
    e.kind === ts.SyntaxKind.SuperKeyword ||
    (ts.isPropertyAccessExpression(e) && isPlainReference(e.expression))
  );
}

/**
 * Resolve an instance of `typeclass` for `receiverType`, as either a scope-based
 * `@impl`/`@instance` value or a `@derive(TC)` companion. The companion form is
 * emitted by convention as `<TypeName>.<TC>` (e.g. `Point.Eq`).
 */
function resolveMethodSugarInstance(
  ctx: MacroContextImpl,
  /** The sugared call: where an ambiguity or resolver failure is reported. */
  callNode: ts.CallExpression,
  receiverType: ts.Type,
  /** The typeclass by identity (PEP-060 item 13); its name for messages and `@derive`. */
  typeclass: TypeclassRef
): MethodSugarInstance | undefined {
  const tcName = typeclass.name;
  const typeName = ctx.typeChecker.typeToString(receiverType);

  // 1. Scope-based @impl/@instance resolution.
  try {
    const r = resolveInstance(ctx, typeclass, receiverType);
    if (r && r.kind === "resolved") {
      const companion = companionOfInstance(ctx, r, receiverType, typeclass);
      const reference = companion && companionReference(ctx, callNode, companion);
      if (reference) return reference;
      return {
        reference: r.exportName,
        sourceModule: r.source !== "local-scope" ? r.importSpecifier : undefined,
      };
    }
    if (r && r.kind === "ambiguous") {
      // Two distinct in-scope instances for the same typeclass/type -- surface it
      // rather than silently falling through to a companion or no-op.
      ctx.reportError(
        callNode,
        `Ambiguous ${tcName} instance for '${typeName}': ` +
          `${r.candidates.map((c) => c.exportName).join(", ")}. ` +
          `Import exactly one to disambiguate.`
      );
      return undefined;
    }
  } catch (error) {
    // Fall through to companion detection, but leave a visible trace.
    ctx.reportWarning(
      callNode,
      `typesugar could not resolve a ${tcName} instance for '${typeName}' (${error}); ` +
        `only a @derive(${tcName}) companion will be considered for method sugar.`
    );
  }

  // 2. Derived companion: the receiver's type is declared with a `@derive`
  // of this typeclass, by identity (PEP-060 item 13); the companion member
  // is the derive's name as written there. The companion's instance is for the
  // type, not for its value side.
  if (isTypeValue(ctx.typeChecker, receiverType)) return undefined;
  const companion = typeDerivesTypeclass(ctx, receiverType, typeclass);
  return companion && companionReference(ctx, callNode, companion);
}

/** A `@derive` companion: the member (`Eq`) of the companion of the type `decl` declares. */
interface DerivedCompanion {
  decl: ts.Declaration;
  member: string;
}

/**
 * The `@derive` companion a resolved instance is, or undefined for a declared
 * instance. The scanner records a companion's type declaration as its origin;
 * one synthesized earlier in this pass has no origin, and is looked up on the
 * receiver's own declaration if the instance is for that very type, not for
 * another of the same shape.
 */
function companionOfInstance(
  ctx: MacroContextImpl,
  resolved: ResolvedInstance,
  receiverType: ts.Type,
  typeclass: TypeclassRef
): DerivedCompanion | undefined {
  const { origin, exportName } = resolved;
  if (resolved.binding || !exportName.includes(".")) return undefined;
  if (!origin) {
    return resolved.sameTypeIdentity
      ? typeDerivesTypeclass(ctx, receiverType, typeclass)
      : undefined;
  }
  if (
    !ts.isInterfaceDeclaration(origin) &&
    !ts.isTypeAliasDeclaration(origin) &&
    !ts.isClassDeclaration(origin)
  ) {
    return undefined;
  }
  return { decl: origin, member: exportName.slice(exportName.lastIndexOf(".") + 1) };
}

/**
 * How code at `at` names a companion: from the type's declaration outwards
 * through its namespaces, to a name in scope at `at` or one that a module this
 * file imports exports. Decided by declaration, never by the type's printed
 * name, which drops namespaces and is not the name a module exports it by
 * (`export default`, `export { Point as Pt }`).
 *
 * Reads only the user's own declarations and imports, never anything
 * synthesized in this pass.
 */
function companionReference(
  ctx: MacroContextImpl,
  at: ts.Node,
  { decl, member }: DerivedCompanion
): MethodSugarInstance | undefined {
  const checker = ctx.typeChecker;
  const declName = ts.getNameOfDeclaration(decl);
  if (!declName || !ts.isIdentifier(declName)) return undefined;

  const path = [declName.text, member];
  const unreachable = (why: string, fix: string): MethodSugarInstance => ({
    reference: path.join("."),
    unreachable: `${why} ${fix}, or call the companion's method directly where it is in scope.`,
  });

  // The outermost declaration the path has to start from.
  let root: ts.Node = decl;
  for (;;) {
    const parent = root.parent;
    const namespace = ts.isModuleBlock(parent) ? parent.parent : parent;
    if (
      !ts.isModuleDeclaration(namespace) ||
      !ts.isIdentifier(namespace.name) ||
      namespace.flags & ts.NodeFlags.GlobalAugmentation ||
      ts.findAncestor(at, (n) => n === namespace)
    ) {
      break;
    }
    const name = exportedNameOf(checker, checker.getSymbolAtLocation(namespace.name), root);
    if (name === undefined) {
      return unreachable(
        `'${path[0]}' is not exported from the namespace '${namespace.name.text}'.`,
        "Export it"
      );
    }
    path[0] = name;
    path.unshift(namespace.name.text);
    root = namespace;
  }

  const declFile = decl.getSourceFile();
  if (declFile.fileName === ctx.sourceFile.fileName) return { reference: path.join(".") };

  const { imported, importsDeclaringModule } = importableNameOf(ctx, root);
  if (!imported) {
    return importsDeclaringModule
      ? unreachable(
          `'${path[0]}' is declared in '${declFile.fileName}', which does not export it.`,
          `Export '${path[0]}' from that module`
        )
      : unreachable(
          `'${path[0]}' is declared in '${declFile.fileName}', which this file does not import.`,
          `Import '${path[0]}' from that module`
        );
  }
  return {
    reference: [imported.name, ...path.slice(1)].join("."),
    sourceModule: imported.specifier,
    declaringFile: declFile.fileName,
  };
}

interface ImportableName {
  /** An import that names the value: the exported name and the module. */
  imported?: { name: string; specifier: string };
  importsDeclaringModule: boolean;
}

/** One answer per declaration and pass: it depends on the file's imports alone. */
const importableNames = new WeakMap<MacroContextImpl, Map<ts.Node, ImportableName>>();

/** How `ctx`'s file can import what `declaration`, at another file's top level, declares. */
function importableNameOf(ctx: MacroContextImpl, declaration: ts.Node): ImportableName {
  let known = importableNames.get(ctx);
  if (!known) importableNames.set(ctx, (known = new Map()));
  const cached = known.get(declaration);
  if (cached) return cached;

  const result: ImportableName = { importsDeclaringModule: false };
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const moduleSymbol = ctx.typeChecker.getSymbolAtLocation(stmt.moduleSpecifier);
    const declaresIt = moduleSymbol?.declarations?.includes(declaration.getSourceFile()) ?? false;
    result.importsDeclaringModule ||= declaresIt;
    // The declaring module before one that re-exports from it.
    if (result.imported && !declaresIt) continue;
    const name = exportedNameOf(ctx.typeChecker, moduleSymbol, declaration);
    if (name !== undefined) result.imported = { name, specifier: stmt.moduleSpecifier.text };
  }
  known.set(declaration, result);
  return result;
}

/**
 * The name under which `container` (a module or namespace) exports the value
 * side of what `declaration` declares; a real name before `default`.
 */
function exportedNameOf(
  checker: ts.TypeChecker,
  container: ts.Symbol | undefined,
  declaration: ts.Node
): string | undefined {
  if (!container) return undefined;
  // `export default interface Point`: the companion is a namespace beside it,
  // which can't be a default export. Its module exports it by its own name, and
  // a module that re-exports the default doesn't export it.
  if (
    ts.isInterfaceDeclaration(declaration) &&
    ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Default
  ) {
    const isItsModule = container.declarations?.some((d) => d === declaration.parent);
    return isItsModule ? declaration.name.text : undefined;
  }
  const names = checker
    .getExportsOfModule(container)
    .filter((e) => {
      // In a declaration file `export { type Point }` says what declaration
      // emit saw, before the companion existed; the JavaScript may export it.
      if (
        e.declarations?.some(
          (d) => ts.isTypeOnlyExportDeclaration(d) && !d.getSourceFile().isDeclarationFile
        )
      ) {
        return false;
      }
      const target = e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e;
      return target.declarations?.some((d) => d === declaration);
    })
    .map((e) => e.name);
  return names.find((n) => n !== "default") ?? names[0];
}

/**
 * Does the receiver's type declaration carry a `@derive`/`@deriving` (decorator
 * or JSDoc tag) of `typeclass`, meaning a `<Type>.<member>` companion will
 * exist? Returns the member, the derive's name as written. Which typeclass
 * each derive names is resolved at the declaration and compared by identity
 * (`derivedTypeclassesOf`), never by spelling.
 */
function typeDerivesTypeclass(
  ctx: MacroContextImpl,
  receiverType: ts.Type,
  typeclass: TypeclassRef
): DerivedCompanion | undefined {
  // Both: an object type's alias is where its `@derive` is, not its literal.
  const decls = [receiverType.getSymbol(), receiverType.aliasSymbol].flatMap(
    (sym) => sym?.getDeclarations() ?? []
  );
  for (const decl of decls) {
    const names: string[] = [];
    // Decorator form: `@derive(Eq) class P {}`
    if (ts.canHaveDecorators(decl)) {
      for (const dec of ts.getDecorators(decl) ?? []) {
        names.push(...deriveDecoratorArgs(ctx, dec.expression));
      }
    }
    // JSDoc form: `/** @derive(Eq) */`, read by the parser the derive macro
    // uses: the tag's list, not prose after it, and not a tag in prose or a
    // fenced example. Only a derive that applies (audit F23).
    for (const tag of ts.getJSDocTags(decl)) {
      const name = tag.tagName.text;
      if (name !== "derive" && name !== "deriving") continue;
      names.push(...appliedDeriveTagNames(tag));
    }
    if (names.length === 0) continue;
    const match = derivedTypeclassesOf(
      ctx.typeChecker,
      decl,
      ctx.program,
      (name, error) =>
        ctx.reportWarning(
          decl,
          `typesugar could not resolve the typeclass '${name}' of a @derive with the type ` +
            `checker (${error instanceof Error ? error.message : String(error)}); its companion ` +
            `is not used for method sugar.`
        ),
      names
    ).find((d) => sameTypeclassRef(d.typeclass, typeclass));
    if (match) return { decl, member: match.name };
  }
  return undefined;
}

/** The identifier arguments of a decorator expression `derive(Eq, ...)`; none for another decorator. */
function deriveDecoratorArgs(ctx: MacroContextImpl, expr: ts.Expression): string[] {
  if (!ts.isCallExpression(expr)) return [];
  const callee = expr.expression;
  if (!ts.isIdentifier(callee)) return [];
  // Match the local text, but also resolve through an alias import
  // (`import { derive as d }`) to the original `derive`/`deriving` export.
  let calleeName: string | undefined = callee.text;
  if (calleeName !== "derive" && calleeName !== "deriving") {
    if (isSyntheticNode(callee)) return [];
    let sym = ctx.typeChecker.getSymbolAtLocation(callee);
    if (sym && sym.flags & ts.SymbolFlags.Alias) {
      try {
        sym = ctx.typeChecker.getAliasedSymbol(sym);
      } catch (error) {
        ctx.reportWarning(
          expr,
          `typesugar could not resolve the import alias '${callee.text}' (${error}); ` +
            `not treating it as @derive.`
        );
        return [];
      }
    }
    calleeName = sym?.getName();
  }
  if (calleeName !== "derive" && calleeName !== "deriving") return [];
  return expr.arguments.filter(ts.isIdentifier).map((a) => a.text);
}

/**
 * Does the current file itself bind `name` at `location` -- through an import
 * or a local declaration, not a lib/ambient global -- and (when
 * `expectedFile` is given) does that binding resolve to a declaration in
 * `expectedFile`?
 */
function fileBindsName(
  ctx: MacroContextImpl,
  location: ts.Node,
  name: string,
  expectedFile: string | undefined
): boolean {
  const checker = ctx.typeChecker;
  try {
    const at = isSyntheticNode(location) ? ctx.sourceFile : location;
    const sym = checker
      .getSymbolsInScope(at, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .find((s) => s.getName() === name);
    if (!sym) return false;
    const boundHere = (sym.getDeclarations() ?? []).some(
      (d) => d.getSourceFile().fileName === ctx.sourceFile.fileName
    );
    if (!boundHere) return false;
    if (!expectedFile) return true;
    const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    return (target.getDeclarations() ?? []).some(
      (d) => d.getSourceFile().fileName === expectedFile
    );
  } catch (error) {
    ctx.reportWarning(
      location,
      `typesugar could not check which '${name}' is in scope (${error}); skipping method sugar.`
    );
    return false;
  }
}
