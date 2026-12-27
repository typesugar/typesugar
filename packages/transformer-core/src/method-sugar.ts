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
  bestMethods,
  hasMethodInstance,
  instanceForMethod,
  getMethodCandidates,
  isBuiltinMethodReceiver,
  isExportedAsType,
  methodInstanceReference,
  previousMethod,
  receiverTypes,
  reportNearInstance,
  reportAmbiguousMethod,
  reportMethodChange,
  reportOnlyForWhole,
  reportOtherUse,
  isExtendFallbackCall,
  typeclassesOfMethod,
  writtenInstance,
  getTypeclassesDeclaringMethod,
  getOpMapForTypeclass,
  derivedTypeclassesOf,
  type MethodCall,
  type MethodInstance,
  type MethodTypeclasses,
  type RewrittenCall,
  isSameType,
  type Match,
} from "@typesugar/macros";

import {
  KNOWN_GLOBALS,
  MacroContextImpl,
  globalResolutionScope,
  isInOptedOutScope,
  isSyntheticNode,
  preserveSourceMap,
  cloneWithoutComments,
  TypeclassRefSet,
  sameTypeclassRef,
  type MacroDefinition,
  type OfferedMethod,
  type TypeclassRef,
} from "@typesugar/core";

import { startsMacroChain } from "./import-resolution.js";
import { chainsOf } from "./optional-chain.js";
import {
  receiverTypeAt,
  sugaredReceiverTypeOf,
  typeOfExpression,
  type ResolveMacroFn,
  type ResolveExtensionFn,
} from "./rewriting.js";
import type { VisitFn } from "./transformer-utils.js";
import { writtenCallsOf } from "./written-calls.js";

/** A `@derive` companion to emit as the method-sugar rewrite target. */
interface CompanionPath {
  /**
   * The value to call: a companion path (`Point.Eq`, `Geo.Point.Eq`). Its
   * first segment is the name `sourceModule` exports, or a name in scope at
   * the call without one.
   */
  reference: string;
  /** The specifier to import the first segment from. */
  sourceModule?: string;
  /** The file declaring a companion's type, when it is not the current one. */
  declaringFile?: string;
  /** Why this file can't name the companion: reported instead of a rewrite. */
  unreachable?: string;
}

interface MethodSugarInstance extends CompanionPath {
  typeclass: TypeclassRef;
  match: NonNullable<MethodInstance["match"]>;
}

/**
 * Resolve `receiver.method(args)` as a typeclass instance method and rewrite it
 * to the companion call `Companion.method(receiver, ...args)`.
 *
 * Maps the method name to the typeclass(es) declaring it, then looks up an
 * instance for the receiver's type. Of several, the best match and then the
 * nearest is called; two that tie are an error, which says how to choose.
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
  // For errors: the call as written. A new one starts before its comments and line breaks.
  const at = ts.getParseTreeNode(node, ts.isCallExpression) ?? node;

  // The call of a macro that takes the whole chain (`match(x).case(p)`) is never
  // typeclass method sugar.
  const resolve = (callee: ts.Expression, name: string): MacroDefinition | undefined =>
    resolveMacroFromSymbol(callee, name, "expression");
  if (startsMacroChain(ctx, receiver, resolve)) return undefined;

  let receiverType = receiverTypeAt(ctx, node as MethodCall);
  // `const c = p.clone(); c.equals(p)`: `c` is typed from a call the checker
  // could not type (an error type). Recover it from the sugar it initialises
  // from (docs start #3).
  if (!ctx.isTypeReliable(receiverType)) {
    receiverType =
      sugaredReceiverTypeOf(ctx, resolveExtensionFromImports, node as MethodCall).type ??
      receiverType;
  }
  if (!ctx.isTypeReliable(receiverType)) {
    return undefined;
  }

  // `extend(x).m()` with no instance above it and no extension. It asks for an
  // instance, whatever is activated and whatever members `x` has.
  const isExtend = isExtendFallbackCall(node);

  // If the receiver's type NATIVELY declares this method, leave the call alone
  // -- unless an in-scope extension forces the rewrite (e.g. the interface was
  // augmented to satisfy the type checker but has no real implementation).
  // Mirrors the equivalent guard in `tryRewriteExtensionMethod`; recomputed
  // here rather than shared because this function runs as an independent
  // sibling dispatcher, not nested inside that one.
  const existingProp = receiverType.getProperty(methodName);
  const imported = resolveExtensionFromImports(node, methodName, receiverType);
  const ext =
    ts.isIdentifier(receiver) && imported?.qualifier === receiver.text ? undefined : imported;
  if (existingProp && !ext && !isExtend) return undefined;
  /** An import of an instance offers the method, whatever is activated. */
  const offers = ext?.offers;

  const active = activeMethodTypeclasses(ctx);
  if (active.size === 0 && !isExtend && !offers) return undefined;

  const views = receiverViews(ctx, receiver, receiverType, offers);
  const typeclassesFor = (type: ts.Type): MethodTypeclasses =>
    isExtend
      ? {
          typeclasses: getTypeclassesDeclaringMethod(ctx.program, methodName).map(
            (c) => c.typeclass
          ),
        }
      : typeclassesOfMethod(ctx, methodName, type, offers, active);
  const typeclasses = [
    ...new TypeclassRefSet(
      views.flatMap(({ type }) => {
        const { typeclasses: own, inheriting = [] } = typeclassesFor(type);
        return [...own, ...inheriting];
      })
    ),
  ];
  if (typeclasses.length === 0) return undefined;
  const candidates = typeclasses.map((typeclass) => ({ typeclass }));

  const typeName = ctx.typeChecker.typeToString(views[0].type);
  const value = { type: receiverType, expression: receiver };
  const chosen = chosenInstances(ctx, node, methodName, views, typeclassesFor);
  const [matched, ...tied] = chosen?.instances ?? [];
  if (chosen && tied.length > 0) {
    const named = [matched, ...tied].map((one) => ({
      typeclass: one.typeclass,
      name: "result" in one ? writtenInstance(one) : one.unreachable ? undefined : one.reference,
    }));
    reportAmbiguousMethod(ctx, at, methodName, chosen.view.type, named, isExtend);
    return undefined;
  }

  const types = views
    .map((v) => v.type)
    .filter((t) => isExtend || offers || !isBuiltinMethodReceiver(t));
  // remove-in 0.7.0: this and its calls, with TS9054
  const reportChange = (): void => {
    // `extend` has done it.
    if (isExtend) return;
    reportOtherUse(ctx, at, node, {
      text: `${methodName}()`,
      // An import that only offers the method did nothing in 0.5.
      candidates: getMethodCandidates(ctx.program, active, methodName),
      // A generic function's own instance is for operators only.
      types: types
        .filter((t) => !(t.flags & ts.TypeFlags.TypeParameter))
        .flatMap((t) => [...new Set([t, widenLiteralType(ctx.typeChecker, t)])]),
      isLeft: !matched,
    });
  };
  if (!chosen) {
    const use = isExtend ? `extend(...).${methodName}()` : `'.${methodName}()'`;
    reportChange();
    if (!reportOnlyForWhole(ctx, typeclasses, value, at)) {
      reportNearInstance(ctx, at, `${use} on '${typeName}'`, candidates, types);
    }
    return undefined;
  }

  const factory = ctx.factory;
  let instance: ts.Expression | undefined;
  if ("result" in matched) {
    const previous = previousMethod(ctx, methodName, receiverType, offers, active);
    instance = methodInstanceReference(ctx, matched, node, previous);
  } else {
    reportChange();
    instance = companionExpression(ctx, node, methodName, matched);
  }
  if (!instance) return undefined;
  const methodAccess = factory.createPropertyAccessExpression(instance, methodName);

  // The receiver becomes the first argument; existing args follow. A static
  // receiver (the class itself) is not an argument. `super` is not an
  // expression: the object `super.equals(o)` calls the method on is `this`.
  if (!chosen.view.isStatic) {
    chainsOf(ctx).keep(node, typeOfExpression(ctx, resolveExtensionFromImports));
  }
  const visitedArgs = node.arguments.map((a) => ts.visitNode(a, visit) as ts.Expression);
  const receiverArg = (): ts.Expression =>
    receiver.kind === ts.SyntaxKind.SuperKeyword
      ? factory.createThis()
      : cloneWithoutComments(ts.visitNode(receiver, visit) as ts.Expression);
  const rewritten = factory.createCallExpression(
    methodAccess,
    undefined,
    chosen.view.isStatic ? visitedArgs : [receiverArg(), ...visitedArgs]
  );

  if (verbose) {
    console.log(
      `[typesugar] Rewriting typeclass method: ${typeName}.${methodName}() -> ` +
        `${matched.typeclass.name}<${typeName}>.${methodName}(...)`
    );
  }

  return preserveSourceMap(rewritten, node);
}

// remove-in 0.7.0: this, with TS9054
/** TS9054 for a method call that is written as the call of an instance's: `near.join(a, b)`, for `a.join(b)`. */
export function reportWrittenMethod(ctx: MacroContextImpl, node: ts.CallExpression): void {
  const { expression: callee, arguments: args } = node;
  const { offered } = writtenCallsOf(ctx.sourceFile) ?? {};
  if (!offered?.size || isSyntheticNode(node) || !ts.isPropertyAccessExpression(callee)) return;
  const offers = offered.get(callee.name.getStart(ctx.sourceFile));
  if (!offers) return;
  const [value] = args;
  const receiver = { type: ctx.typeChecker.getTypeAtLocation(value), expression: value };
  const active = activeMethodTypeclasses(ctx);
  const previous = previousMethod(ctx, callee.name.text, receiver.type, offers, active);
  // The value is where the call starts in the source.
  const { text: method } = callee.name;
  const typeclasses = typeclassesOfMethod(ctx, method, receiver.type, offers, active);
  reportMethodChange(ctx, typeclasses, receiver, method, value, previous);
}

/** The code for the companion `matched`, or undefined after an error that says why there is none. */
function companionExpression(
  ctx: MacroContextImpl,
  node: ts.CallExpression,
  methodName: string,
  { reference, sourceModule, declaringFile, unreachable }: CompanionPath
): ts.Expression | undefined {
  const at = ts.getParseTreeNode(node, ts.isCallExpression) ?? node;
  const [importName, ...path] = reference.split(".");
  if (unreachable) {
    ctx.reportError(
      at,
      `typesugar cannot rewrite '.${methodName}()' to '${reference}.${methodName}(...)': ` +
        unreachable
    );
    return undefined;
  }

  // `ctx.ensureImport` returns a bare identifier WITHOUT registering an import
  // for any name in KNOWN_GLOBALS (File, Request, Response, Worker, Map, ...),
  // so a user companion with such a name would silently bind to the runtime
  // global. Only proceed when this file itself already binds the name to the
  // right declaration (an import of it, or a local declaration).
  if (sourceModule && KNOWN_GLOBALS.has(importName)) {
    if (!fileBindsName(ctx, node, importName, declaringFile)) {
      ctx.reportError(
        at,
        `typesugar cannot rewrite '.${methodName}()' to '${reference}.${methodName}(...)': ` +
          `'${importName}' would resolve to the global '${importName}', not the one from ` +
          `'${sourceModule}'. Import '${importName}' from '${sourceModule}' explicitly.`
      );
      return undefined;
    }
  }

  // Imports the first segment if this file doesn't (as a value) already, under
  // an alias when its name is taken here.
  const { factory } = ctx;
  const root = sourceModule
    ? ctx.ensureImport(importName, sourceModule)
    : factory.createIdentifier(importName);
  return path.reduce<ts.Expression>(
    (base, name) => factory.createPropertyAccessExpression(base, name),
    root
  );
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
 * `call` is a node of the program, and `receiverType` the type of its receiver,
 * recovered when that is sugar too ({@link sugaredReceiverTypeOf}). Quiet
 * by design: it reports nothing, because the call it inspects is itself
 * rewritten (and diagnosed) on its own visit.
 */
export function rewrittenSugarCall(
  ctx: MacroContextImpl,
  call: MethodCall,
  receiverType: ts.Type
): RewrittenCall | undefined {
  const methodName = call.expression.name.text;
  const receiver = call.expression.expression;
  if (receiverType.getProperty(methodName)) return undefined;

  const active = activeMethodTypeclasses(ctx);
  if (active.size === 0) return undefined;

  const views = receiverViews(ctx, receiver, receiverType);
  const chosen = chosenInstances(ctx, call, methodName, views, (type) =>
    typeclassesOfMethod(ctx, methodName, type, undefined, active)
  );
  if (!chosen) return undefined;
  const [instance, another] = chosen.instances;
  // An error, which the call's own rewrite reports.
  if (another || ("result" in instance && !hasMethodInstance(instance))) return undefined;
  return { type: returnedByMethod(ctx, instance.typeclass, methodName, chosen.view.type) };
}

/** What a method of `typeclass` returns, for the type of its instance: known where it is that type (`clone(a: A): A`). */
export function returnedByMethod(
  ctx: MacroContextImpl,
  typeclass: TypeclassRef,
  methodName: string,
  type: ts.Type | undefined
): ts.Type | undefined {
  const def = getOpMapForTypeclass(ctx.program, typeclass)?.def;
  const method = def?.methods.find((m) => m.name === methodName);
  return def && method?.returnType === def.typeParam ? type : undefined;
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

/** The typeclasses whose methods the file has without an import of an instance: those with active syntax, and its own. */
function activeMethodTypeclasses({ sourceFile: { fileName } }: MacroContextImpl): TypeclassRefSet {
  const active = globalResolutionScope.getActivatedMethodSyntax(fileName);
  const own = globalResolutionScope.getDefinedTypeclasses(fileName);
  return own.size === 0 ? active : new TypeclassRefSet([...active, ...own]);
}

/** A type to resolve the method's instance for. */
interface ReceiverView {
  type: ts.Type;
  /** The receiver only names the type, and is not passed as an argument. */
  isStatic: boolean;
}

/**
 * What `receiver.method()` can be a call on, in order. An ordinary value: its
 * own type, then the one that it is narrowed from. A class, or the companion namespace of an interface or type alias
 * (`User.fromJson(json)`): the instance type, whose instance the call goes to
 * without the receiver. The same value under another name (`const U = User`, a
 * parameter): an instance declared for the value's own type
 * (`@impl Members<typeof User>`), then the instance type. An import that `offers`
 * the method does so for the value.
 */
function receiverViews(
  ctx: MacroContextImpl,
  receiver: ts.Expression,
  receiverType: ts.Type,
  offers?: OfferedMethod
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
    const instance = { type: checker.getDeclaredTypeOfSymbol(named), isStatic: true };
    return offers ? [{ type: receiverType, isStatic: false }, instance] : [instance];
  }

  const [own, ...declared] = receiverTypes(ctx, { type: receiverType, expression: receiver }).map(
    (type): ReceiverView => ({ type, isStatic: false })
  );
  const sym = receiverType.getSymbol();
  // Dropping the receiver must not drop work it does (`load().fromJson(json)`).
  return sym &&
    hasInstanceSide(sym) &&
    isTypeValue(checker, receiverType) &&
    isPlainReference(receiver)
    ? [own, { type: checker.getDeclaredTypeOfSymbol(sym), isStatic: true }]
    : [own, ...declared];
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

/** The instances that the call is of, for the first of the `views` that has any: several if they tie. */
function chosenInstances(
  ctx: MacroContextImpl,
  call: ts.CallExpression,
  method: string,
  views: readonly ReceiverView[],
  typeclassesFor: (type: ts.Type) => MethodTypeclasses
):
  | { view: ReceiverView; instances: readonly (MethodInstance | MethodSugarInstance)[] }
  | undefined {
  for (const view of views) {
    const { typeclasses, inheriting = [] } = typeclassesFor(view.type);
    for (const some of [typeclasses, inheriting]) {
      const all = some.flatMap(
        (tc): MethodInstance | MethodSugarInstance | [] =>
          findMethodInstance(ctx, tc, view.type, call) ??
          derivedMethodInstance(ctx, call, view.type, tc) ??
          []
      );
      if (all.length > 0) return { view, instances: bestMethods(ctx, all, method) };
    }
  }
  return undefined;
}

/** The instance that `summon` gives for the type, or undefined with a warning if the lookup fails. */
function findMethodInstance(
  ctx: MacroContextImpl,
  typeclass: TypeclassRef,
  type: ts.Type,
  call: ts.CallExpression
): MethodInstance | undefined {
  try {
    return instanceForMethod(ctx, typeclass, type, call);
  } catch (error) {
    ctx.reportWarning(
      call,
      `typesugar could not resolve a ${typeclass.name} instance for '${ctx.typeChecker.typeToString(type)}' ` +
        `(${error}); only a @derive(${typeclass.name}) companion will be considered for method sugar.`
    );
    return undefined;
  }
}

/**
 * The companion of a receiver whose type is declared with a `@derive` of
 * `typeclass`, by identity (PEP-060 item 13), where `summon` finds none: this
 * file has no name for it ({@link companionReference} says why), or the call
 * is above the derive. The companion's instance is for the type, not for its
 * value side.
 */
function derivedMethodInstance(
  ctx: MacroContextImpl,
  call: ts.CallExpression,
  type: ts.Type,
  typeclass: TypeclassRef
): MethodSugarInstance | undefined {
  if (isTypeValue(ctx.typeChecker, type)) return undefined;
  const companion = typeDerivesTypeclass(ctx, type, typeclass);
  const path = companion && companionReference(ctx, call, companion);
  if (!path) return undefined;
  const match: Match = {
    fit: 3,
    forType: type,
    isAlsoFor: (other) => isSameType(ctx.typeChecker, type, other),
    place: 1,
    identity: companion.decl,
  };
  return { typeclass, match, ...path };
}

/** A `@derive` companion: the member (`Eq`) of the companion of the type `decl` declares. */
interface DerivedCompanion {
  decl: ts.Declaration;
  member: string;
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
): CompanionPath | undefined {
  const checker = ctx.typeChecker;
  const declName = ts.getNameOfDeclaration(decl);
  if (!declName || !ts.isIdentifier(declName)) return undefined;

  const path = [declName.text, member];
  const unreachable = (why: string, fix: string): CompanionPath => ({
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

  const { imported, importsDeclaringModule, isTypeOnly } = importableNameOf(ctx, root);
  if (!imported) {
    if (isTypeOnly) {
      return unreachable(
        `the modules that this file imports export '${path[0]}' as a type only, so its companion ` +
          `can't be imported.`,
        `Export it with 'export { ${path[0]} }', not 'export type'`
      );
    }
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
  /** An import exports the type, and not its value. */
  isTypeOnly: boolean;
}

/** One answer per declaration and pass: it depends on the file's imports alone. */
const importableNames = new WeakMap<MacroContextImpl, Map<ts.Node, ImportableName>>();

/** How `ctx`'s file can import what `declaration`, at another file's top level, declares. */
function importableNameOf(ctx: MacroContextImpl, declaration: ts.Node): ImportableName {
  let known = importableNames.get(ctx);
  if (!known) importableNames.set(ctx, (known = new Map()));
  const cached = known.get(declaration);
  if (cached) return cached;

  const result: ImportableName = { importsDeclaringModule: false, isTypeOnly: false };
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const moduleSymbol = ctx.typeChecker.getSymbolAtLocation(stmt.moduleSpecifier);
    const declaresIt = moduleSymbol?.declarations?.includes(declaration.getSourceFile()) ?? false;
    result.importsDeclaringModule ||= declaresIt;
    // The declaring module before one that re-exports from it.
    if (result.imported && !declaresIt) continue;
    const name = exportedNameOf(ctx.typeChecker, moduleSymbol, declaration);
    if (name !== undefined) result.imported = { name, specifier: stmt.moduleSpecifier.text };
    else {
      result.isTypeOnly ||= exportsOf(ctx.typeChecker, moduleSymbol, declaration).some((e) =>
        isExportedAsType(ctx.typeChecker, e)
      );
    }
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
  const names = exportsOf(checker, container, declaration)
    .filter((e) => !isExportedAsType(checker, e))
    .map((e) => e.name);
  return names.find((n) => n !== "default") ?? names[0];
}

/** What `container` exports that `declaration` declares. */
function exportsOf(
  checker: ts.TypeChecker,
  container: ts.Symbol | undefined,
  declaration: ts.Node
): ts.Symbol[] {
  if (!container) return [];
  return checker.getExportsOfModule(container).filter((e) => {
    const target = e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e;
    return target.declarations?.some((d) => d === declaration);
  });
}

/**
 * Does the receiver's type declaration carry a `@derive` (decorator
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
    const match = derivedTypeclassesOf(ctx.typeChecker, decl, ctx.program, (name, error) =>
      ctx.reportWarning(
        decl,
        `typesugar could not resolve the typeclass '${name}' of a @derive with the type ` +
          `checker (${error instanceof Error ? error.message : String(error)}); its companion ` +
          `is not used for method sugar.`
      )
    ).find((d) => sameTypeclassRef(d.typeclass, typeclass));
    if (match) return { decl, member: match.name };
  }
  return undefined;
}

/** Is there, or will there be, a `@derive` instance for `type` that has a method `name`? */
export function derivesMethod(ctx: MacroContextImpl, type: ts.Type, name: string): boolean {
  return getTypeclassesDeclaringMethod(ctx.program, name).some(
    ({ typeclass }) => typeDerivesTypeclass(ctx, type, typeclass) !== undefined
  );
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
