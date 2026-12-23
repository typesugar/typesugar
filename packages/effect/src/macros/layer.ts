/**
 * The `layer<Service, [Requires], Error>(impl)` expression macro and the
 * `@layer(Service, { requires })` attribute macro
 *
 * Both make an Effect Layer, and the same one.
 *
 * Input:
 * ```typescript
 * const httpClientLive = layer<HttpClient>({
 *   get: (url) => Effect.tryPromise(() => fetch(url)),
 *   post: (url, body) => Effect.tryPromise(() => fetch(url, { method: "POST", body: JSON.stringify(body) })),
 * })
 *
 * const userRepoLive = layer<UserRepo, [Database]>(Effect.gen(function*() {
 *   const db = yield* DatabaseTag
 *   return {
 *     findById: (id) => db.query(`SELECT * FROM users WHERE id = $1`, [id])
 *   }
 * }))
 * ```
 *
 * Input, as a decorator, a retired form (TS9232):
 * ```typescript
 * @layer(HttpClient)
 * const httpClientLive = {
 *   get: (url) => Effect.tryPromise(() => fetch(url)),
 *   post: (url, body) => Effect.tryPromise(() => fetch(url, { method: "POST", body: JSON.stringify(body) })),
 * }
 *
 * @layer(UserRepo, { requires: [Database] })
 * const userRepoLive = Effect.gen(function*() {
 *   const db = yield* DatabaseTag
 *   return {
 *     findById: (id) => db.query(`SELECT * FROM users WHERE id = $1`, [id])
 *   }
 * })
 * ```
 *
 * Output (`HttpClient.Tag` is the `@service` namespace's tag; a service that
 * is itself a `Context.Tag` class or tag value is used as is):
 * ```typescript
 * const httpClientLive = Layer.succeed(HttpClient.Tag, {
 *   get: (url) => Effect.tryPromise(() => fetch(url)),
 *   post: (url, body) => Effect.tryPromise(() => fetch(url, { method: "POST", body: JSON.stringify(body) })),
 * })
 *
 * // `Layer.effect` where the Effect is known to need no `Scope`
 * const userRepoLive = Layer.scoped(UserRepo.Tag, Effect.gen(function*() {
 *   const db = yield* DatabaseTag
 *   return {
 *     findById: (id) => db.query(`SELECT * FROM users WHERE id = $1`, [id])
 *   }
 * }))
 * ```
 *
 * The call's output also says `satisfies` the layer type that its type arguments
 * give, so the expanded code is checked against them.
 *
 * @module
 */

import * as ts from "typescript";
import {
  type AttributeMacro,
  type ExpressionMacro,
  type MacroContext,
  defineAttributeMacro,
  defineExpressionMacro,
  isSyntheticNode,
  leftmostIdentifier,
} from "@typesugar/core";
import {
  aliasTarget,
  detectLayerType,
  isEffectOrValue,
  layerCallOf,
  parseLayerCall,
  parseLayerDecoratorArgs,
  referenceText,
  resolveServiceExpression,
  resolveServiceName,
  serviceNameText,
  serviceKey,
  serviceTagForm,
  tagPropertyError,
  tagIdentifier,
  type ServiceTagForm,
} from "./service-layer-index.js";
import { reportLayerDecorator } from "./retired-layer.js";

/**
 * A layer as the dependency-graph code sees it (`layer-graph.ts`). Service
 * strings are ids allocated per resolution from the services' declarations
 * (`ServiceIds` in service-layer-index.ts), never looked up by name.
 */
export interface LayerInfo {
  /**
   * What the composition refers to the layer by. A layer that provides several
   * services has one entry for each, all with its name; two different layers
   * never share one.
   */
  name: string;
  /** Service this layer provides */
  provides: string;
  /** Services this layer depends on */
  requires: string[];
  /** Source file where the layer was defined */
  sourceFile: string;
  /** Layer type: succeed (sync), effect (async), or scoped (resource) */
  layerType: "succeed" | "effect" | "scoped";
}

/**
 * Does `name` reach its declaration only through a type-only import or
 * re-export (`import type { Database }`, `import { type Database }`, a
 * barrel's `export type { Database }`)? Then the name has no runtime value in
 * this file, whatever the service's own module exports: `Database.Tag`
 * written here would be a ReferenceError. For `Services.Database`, `name` is
 * `Services`.
 */
function isTypeOnlyReference(checker: ts.TypeChecker, name: ts.Identifier): boolean {
  // A type-only alias used as a value does not resolve at the use site
  // (that is TS1361); the file's scope still has the alias itself.
  let symbol =
    checker.getSymbolAtLocation(name) ??
    checker.getSymbolsInScope(name, ts.SymbolFlags.Alias).find((s) => s.name === name.text);
  const seen = new Set<ts.Symbol>();
  while (symbol && symbol.flags & ts.SymbolFlags.Alias && !seen.has(symbol)) {
    seen.add(symbol);
    if ((symbol.declarations ?? []).some((d) => ts.isTypeOnlyImportOrExportDeclaration(d))) {
      return true;
    }
    symbol = checker.getImmediateAliasedSymbol(symbol);
  }
  return false;
}

/** The source file a module specifier of this file resolves to, through the checker. */
function moduleFileOf(
  checker: ts.TypeChecker,
  specifier: ts.Expression
): ts.SourceFile | undefined {
  const moduleSymbol = checker.getSymbolAtLocation(specifier);
  const declaration = moduleSymbol?.valueDeclaration;
  return declaration && ts.isSourceFile(declaration) ? declaration : undefined;
}

/**
 * Does the module that declares `service` export it under its own name? Not
 * `Clock` in an exported namespace, nor with `export { Clock as Watch }`.
 */
function isExportedByItsName(checker: ts.TypeChecker, service: ts.Symbol): boolean {
  const file = service.declarations?.[0]?.getSourceFile();
  const exported = file && checker.getSymbolAtLocation(file)?.exports?.get(service.escapedName);
  // An alias for `export { Clock }`, as every bundled `.d.ts` has it.
  return !!exported && serviceKey(aliasTarget(checker, exported)) === serviceKey(service);
}

/**
 * The tag VALUE of `service` that this file can reference, for a service
 * reference that has no runtime value here (a type-only import).
 *
 * A service's tag is an export of the module that declares the service:
 * `${Name}Tag` for an `@service` interface (the class `@service` generates,
 * or the declared class of an already-transformed one), the service itself
 * for a `Context.Tag` class or tag const. That module is identified through
 * the checker (the service's declaration), and this file's imports are
 * matched to it by what their specifiers resolve to, not by text:
 *
 * - A value import of that export from that module (under any name): its
 *   local name.
 * - Otherwise, when this file imports the service from that module directly
 *   (the type-only import), a new import of the tag from the same
 *   specifier, added through `ctx.ensureImport`.
 * - Otherwise (the service comes through a barrel, say) undefined: the
 *   caller reports an error rather than guess a path.
 */
function reachableTagValue(
  ctx: MacroContext,
  service: ts.Symbol,
  form: "value" | "namespace-tag"
): ts.Expression | undefined {
  const checker = ctx.typeChecker;
  const declaringFile = service.declarations?.[0]?.getSourceFile();
  if (!declaringFile || !isExportedByItsName(checker, service)) return undefined;
  const tagExport = form === "namespace-tag" ? `${service.name}Tag` : service.name;

  let directSpecifier: string | undefined;
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (isSyntheticNode(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    const bindings = clause?.namedBindings;
    if (!clause || !bindings || !ts.isNamedImports(bindings)) continue;
    if (moduleFileOf(checker, stmt.moduleSpecifier) !== declaringFile) continue;
    for (const el of bindings.elements) {
      const imported = (el.propertyName ?? el.name).text;
      if (imported === tagExport && !clause.isTypeOnly && !el.isTypeOnly) {
        return ctx.factory.createIdentifier(el.name.text);
      }
      if (imported === service.name) directSpecifier = stmt.moduleSpecifier.text;
    }
  }
  return directSpecifier !== undefined ? ctx.ensureImport(tagExport, directSpecifier) : undefined;
}

/** The service a layer provides, as one of the two spellings names it. */
interface ProvidedService {
  /** What the user wrote, for diagnostics. */
  readonly node: ts.Node;
  /** The spelling, for messages: `@layer(Database)`, `layer<Database>(…)`. */
  readonly spelling: string;
  readonly symbol: ts.Symbol | undefined;
  readonly form: ServiceTagForm;
  /** The leftmost name of the reference, which decides whether it has a value here. */
  readonly root: ts.Identifier | undefined;
  /** The reference as a value. */
  readonly reference: ts.Expression;
}

/**
 * The tag expression a layer for `service` is built on.
 *
 * - The service is a tag value (a `Context.Tag` class, a `Context.GenericTag`
 *   const): the reference itself.
 * - An `@service` interface: `<reference>.Tag`, the namespace `@service`
 *   generates next to the interface. Written through the reference, so a
 *   renamed import of the interface still finds it.
 * - Either, when the reference reaches the service only through a type-only
 *   import: the tag value this file can reach instead
 *   ({@link reachableTagValue}), or an error when it can reach none.
 *
 * Undefined after an error has been reported, and for an unknown service.
 */
function serviceTagExpression(
  ctx: MacroContext,
  service: ProvidedService
): ts.Expression | undefined {
  const { node, spelling, symbol, form, root } = service;
  if (!symbol || form === "unknown") return undefined;
  if (root && !isSyntheticNode(root) && isTypeOnlyReference(ctx.typeChecker, root)) {
    let tag: ts.Expression | undefined;
    try {
      tag = reachableTagValue(ctx, symbol, form);
    } catch (e) {
      ctx.reportWarning(
        node,
        `${spelling}: the type checker failed resolving this file's imports ` +
          `(${e instanceof Error ? e.message : String(e)}).`
      );
    }
    if (tag) return tag;
    const tagName = form === "namespace-tag" ? `${symbol.name}Tag` : symbol.name;
    const importTag = isExportedByItsName(ctx.typeChecker, symbol)
      ? `Import '${tagName}' (a value) from the module that declares ${symbol.name}, or import`
      : "Import";
    ctx.reportError(
      node,
      `${spelling}: '${root.text}' is imported with 'import type', so it has no value here ` +
        `and the layer's tag cannot be referenced. ${importTag} '${root.text}' without 'type'.`
    );
    return undefined;
  }
  return form === "value"
    ? service.reference
    : ctx.factory.createPropertyAccessExpression(service.reference, "Tag");
}

/** The service named by the first argument of `@layer(Service)`. */
function decoratorService(ctx: MacroContext, serviceExpr: ts.Expression): ProvidedService {
  const text = referenceText(serviceExpr);
  const symbol = resolveServiceExpression(ctx.typeChecker, serviceExpr);
  return {
    node: serviceExpr,
    spelling: `@layer(${text})`,
    symbol,
    form: symbol ? serviceTagForm(ctx.typeChecker, symbol) : "unknown",
    root: ts.isIdentifier(serviceExpr) ? serviceExpr : undefined,
    reference: ts.isStringLiteral(serviceExpr)
      ? ctx.factory.createIdentifier(serviceExpr.text)
      : serviceExpr,
  };
}

/**
 * The tag expression for the decorator's service. A name that does not resolve
 * to a service is `<name>Tag`, with a warning.
 */
function decoratorTagExpression(
  ctx: MacroContext,
  serviceExpr: ts.Expression
): ts.Expression | undefined {
  const text = referenceText(serviceExpr);
  let service: ProvidedService | undefined;
  try {
    service = decoratorService(ctx, serviceExpr);
  } catch (e) {
    ctx.reportWarning(
      serviceExpr,
      `@layer: the type checker failed resolving '${text}' ` +
        `(${e instanceof Error ? e.message : String(e)}); assuming an @service interface.`
    );
  }
  if (service && service.form !== "unknown") return serviceTagExpression(ctx, service);
  ctx.reportWarning(
    serviceExpr,
    `Service '${text}' not found. Make sure @service is applied to the interface ` +
      `(or pass a Context.Tag) and that this file imports it.`
  );
  return ctx.factory.createIdentifier(`${text}Tag`);
}

/** Report the tags among a decorator's services that are a property. True when there are any. */
function reportTagProperties(ctx: MacroContext, services: readonly ts.Expression[]): boolean {
  let found = false;
  for (const service of services) {
    const error = tagPropertyError(ctx.typeChecker, service);
    if (!error) continue;
    ctx.reportError(service, `@layer: ${error}`);
    found = true;
  }
  return found;
}

/**
 * Generate the Layer wrapper call.
 */
function generateLayerWrapper(
  ctx: MacroContext,
  tag: ts.Expression,
  initializer: ts.Expression,
  layerType: "succeed" | "effect" | "scoped"
): ts.Expression {
  const factory = ctx.factory;
  return factory.createCallExpression(
    factory.createPropertyAccessExpression(
      ctx.ensureImport("Layer", "effect"),
      factory.createIdentifier(layerType)
    ),
    undefined,
    [tag, initializer]
  );
}

/** {@link detectLayerType}; a checker failure is reported, and the syntax alone decides. */
function layerTypeOf(
  ctx: MacroContext,
  impl: ts.Expression,
  service: () => ts.Symbol | undefined
): "succeed" | "effect" | "scoped" {
  try {
    return detectLayerType(impl, ctx.typeChecker, service());
  } catch (e) {
    const type = detectLayerType(impl, undefined, undefined);
    ctx.reportWarning(
      impl,
      `layer: the type checker failed on this implementation ` +
        `(${e instanceof Error ? e.message : String(e)}); using Layer.${type}.`
    );
    return type;
  }
}

/**
 * `live satisfies LayerFor<Service, [Requires], Error>`, with the type arguments
 * the user wrote. Where the implementation uses a tag that `@service`
 * generates, only the expanded code has the types to check them against. An
 * import type, so that the file needs no import for it.
 */
function satisfiesLayerType(
  factory: ts.NodeFactory,
  live: ts.Expression,
  typeArguments: readonly ts.TypeNode[]
): ts.Expression {
  return factory.createSatisfiesExpression(
    live,
    factory.createImportTypeNode(
      factory.createLiteralTypeNode(factory.createStringLiteral("@typesugar/effect")),
      undefined,
      factory.createIdentifier("LayerFor"),
      typeArguments
    )
  );
}

/** A type-position name (`UserRepo`, `Services.UserRepo`) as an expression. */
function entityNameToExpression(factory: ts.NodeFactory, name: ts.EntityName): ts.Expression {
  return ts.isIdentifier(name)
    ? factory.createIdentifier(name.text)
    : factory.createPropertyAccessExpression(
        entityNameToExpression(factory, name.left),
        name.right.text
      );
}

/** The service named by the first type argument of `layer<Service>(impl)`, or an error. */
function callService(
  ctx: MacroContext,
  node: ts.TypeReferenceNode | ts.TypeQueryNode
): ProvidedService | undefined {
  const checker = ctx.typeChecker;
  const name = ts.isTypeReferenceNode(node) ? node.typeName : node.exprName;
  const text = serviceNameText(node);
  const symbol = resolveServiceName(checker, node);
  if (symbol && ts.isTypeReferenceNode(node) && symbol.flags & ts.SymbolFlags.Class) {
    // As a type, a class is its instance; the tag is the class itself.
    ctx.reportError(
      node,
      `layer<${text}>(…): '${text}' is a class, and its tag is the class itself. ` +
        `Write layer<typeof ${name.getText()}>(…).`
    );
    return undefined;
  }
  let form: ServiceTagForm = symbol ? serviceTagForm(checker, symbol) : "unknown";
  if (symbol && form === "value" && !tagIdentifier(checker, symbol)) {
    // `interface Config` next to an unrelated `const Config`: not a tag.
    form = "unknown";
  }
  if (form === "unknown") {
    const property = tagPropertyError(checker, node);
    ctx.reportError(
      node,
      property
        ? `layer<…>(…): ${property}`
        : `layer<${node.getText()}>(…): '${text}' is not a service. Name an interface with ` +
            `/** @service */ on it, or a Context.Tag as layer<typeof ${text}>(…).`
    );
    return undefined;
  }
  return {
    node,
    spelling: `layer<${node.getText()}>(…)`,
    symbol,
    form,
    root: leftmostIdentifier(name),
    reference: entityNameToExpression(ctx.factory, name),
  };
}

const LAYER_CALL_USAGE =
  "write layer<Service>(impl), layer<Service, [Requires]>(impl) or " +
  "layer<Service, [Requires], Error>(impl)";

/**
 * layer<Service, [Requires], Error>(impl) expression macro.
 *
 * The same layer as `@layer(Service, { requires: [...] })` on a const. The
 * type arguments are for the checker, which the output passes them on to
 * ({@link satisfiesLayerType}), and for `resolveLayer<R>()` /
 * `layerMake<R>()`, which read them from the declaration
 * (service-layer-index.ts); nothing is registered here. Services are matched
 * by the declaration their names resolve to.
 */
export const layerExpression: ExpressionMacro = defineExpressionMacro({
  name: "layer",
  module: "@typesugar/effect",
  description: "Make an Effect Layer for a service from its implementation",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    // `@layer(Service)` is the attribute macro's; one it left in place has
    // had its error.
    if (callExpr.parent && ts.isDecorator(callExpr.parent)) return callExpr;

    if (!callExpr.typeArguments?.length) {
      ctx.reportError(
        callExpr,
        `layer(…) needs its service as a type argument: ${LAYER_CALL_USAGE}.`
      );
      return callExpr;
    }
    const [impl] = args;
    if (args.length !== 1 || ts.isSpreadElement(impl)) {
      ctx.reportError(
        callExpr,
        `layer<…>(…) takes one argument, the implementation: ${LAYER_CALL_USAGE}.`
      );
      return callExpr;
    }

    try {
      const { service: serviceNode, unreadable } = parseLayerCall(ctx.typeChecker, callExpr);
      for (const node of unreadable) {
        ctx.reportError(
          node,
          `layer<…>(…): ` +
            (tagPropertyError(ctx.typeChecker, node) ??
              `'${node.getText()}' does not name the services this layer requires. ` +
                `List them by name: layer<Service, [Database, typeof Clock]>(…).`)
        );
      }
      if (!serviceNode) {
        ctx.reportError(
          callExpr.typeArguments[0],
          `layer<…>(…) provides one service, named by an interface or 'typeof' a Context.Tag: ` +
            `${LAYER_CALL_USAGE}.`
        );
        return callExpr;
      }
      const service = callService(ctx, serviceNode);
      if (service && isEffectOrValue(ctx.typeChecker, impl, service.symbol)) {
        ctx.reportError(
          impl,
          `layer<…>(…): this is an Effect in one case and a plain value in another. ` +
            `Make it an Effect in both, with Effect.succeed(…).`
        );
        return callExpr;
      }
      const tag = service && serviceTagExpression(ctx, service);
      if (!tag || unreadable.length > 0) return callExpr;
      const layerType = layerTypeOf(ctx, impl, () => service.symbol);
      const live = generateLayerWrapper(ctx, tag, impl, layerType);
      return layerType === "succeed"
        ? live
        : satisfiesLayerType(ctx.factory, live, callExpr.typeArguments);
    } catch (e) {
      ctx.reportError(
        callExpr,
        `layer<…>(…): the type checker failed resolving the services ` +
          `(${e instanceof Error ? e.message : String(e)})`
      );
      return callExpr;
    }
  },
});

/**
 * @layer attribute macro.
 *
 * Transforms a const declaration into an Effect Layer with automatic
 * Layer.succeed/effect/scoped wrapping. It registers nothing:
 * `resolveLayer<R>()` and `layerMake<R>()` derive what the const provides
 * and requires from this decorator on its declaration
 * (service-layer-index.ts), whichever file is transformed first.
 */
export const layerAttribute: AttributeMacro = defineAttributeMacro({
  name: "layer",
  module: "@typesugar/effect",
  description: "Define an Effect Layer for a service with automatic wrapping",
  validTargets: ["property"],
  form: "retired",

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    const factory = ctx.factory;

    if (!ts.isVariableDeclaration(target)) {
      ctx.reportError(target, "@layer can only be applied to const declarations");
      return target;
    }

    const parsedArgs = parseLayerDecoratorArgs(args);
    if (!parsedArgs) {
      ctx.reportError(
        target,
        "@layer requires a service identifier: @layer(ServiceName) or @layer(ServiceName, { requires: [...] })"
      );
      return target;
    }

    if (!target.initializer) {
      ctx.reportError(target, "@layer requires an initializer (the layer implementation)");
      return target;
    }

    if (!isSyntheticNode(target.initializer) && layerCallOf(target.initializer, ctx.typeChecker)) {
      ctx.reportError(target, "This const is already a layer<…>(…): remove the @layer decorator");
      return target;
    }

    if (reportTagProperties(ctx, [parsedArgs.service, ...parsedArgs.requires])) return target;
    for (const part of parsedArgs.unreadable) {
      ctx.reportWarning(
        part,
        `@layer: '${part.getText()}' is ignored: only the names of services written in the list ` +
          "are read. Write requires: [Database, Clock]."
      );
    }
    const tag = decoratorTagExpression(ctx, parsedArgs.service);
    if (!tag) return target;
    const layerType = layerTypeOf(ctx, target.initializer, () =>
      resolveServiceExpression(ctx.typeChecker, parsedArgs.service)
    );
    reportLayerDecorator(ctx, decorator, target, parsedArgs, layerType);

    return factory.createVariableDeclaration(
      target.name,
      target.exclamationToken,
      target.type,
      generateLayerWrapper(ctx, tag, target.initializer, layerType)
    );
  },
});

// The runtime placeholder for both spellings, with the types plain tsc checks.
export { layer } from "../index.js";
