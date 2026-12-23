/**
 * @layer Attribute Macro
 *
 * Transforms a const declaration into an Effect Layer.
 *
 * Input:
 * ```typescript
 * @layer(HttpClient)
 * const httpClientLive = {
 *   get: (url) => Effect.tryPromise(() => fetch(url)),
 *   post: (url, body) => Effect.tryPromise(() => fetch(url, { method: "POST", body: JSON.stringify(body) })),
 * }
 *
 * @layer(UserRepo, { requires: [Database] })
 * const userRepoLive = Effect.gen(function*() {
 *   const db = yield* Database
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
 * const userRepoLive = Layer.effect(UserRepo.Tag, Effect.gen(function*() {
 *   const db = yield* Database
 *   return {
 *     findById: (id) => db.query(`SELECT * FROM users WHERE id = $1`, [id])
 *   }
 * }))
 * ```
 *
 * @module
 */

import * as ts from "typescript";
import {
  type AttributeMacro,
  type MacroContext,
  defineAttributeMacro,
  isSyntheticNode,
} from "@typesugar/core";
import {
  detectLayerType,
  parseLayerDecoratorArgs,
  resolveServiceExpression,
  serviceTagForm,
} from "./service-layer-index.js";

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
 * Does `expr` (an identifier) reach its declaration only through a
 * type-only import or re-export (`import type { Database }`, `import { type
 * Database }`, a barrel's `export type { Database }`)? Then the name has no
 * runtime value in this file, whatever the service's own module exports:
 * `Database.Tag` written here would be a ReferenceError.
 */
function isTypeOnlyReference(checker: ts.TypeChecker, expr: ts.Identifier): boolean {
  // A type-only alias used as a value does not resolve at the use site
  // (that is TS1361); the file's scope still has the alias itself.
  let symbol =
    checker.getSymbolAtLocation(expr) ??
    checker.getSymbolsInScope(expr, ts.SymbolFlags.Alias).find((s) => s.name === expr.text);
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
  if (!declaringFile) return undefined;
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

/**
 * The tag expression a layer for `serviceExpr` is built on.
 *
 * - The service is a tag value (a `Context.Tag` class, a `Context.GenericTag`
 *   const): the reference itself.
 * - An `@service` interface: `<reference>.Tag`, the namespace `@service`
 *   generates next to the interface. Written through the reference, so a
 *   renamed import of the interface still finds it.
 * - Either, when the reference reaches the service only through a type-only
 *   import: the tag value this file can reach instead
 *   ({@link reachableTagValue}), or an error when it can reach none.
 * - Unknown (the name does not resolve to a service): `<name>Tag`, as
 *   before, with a warning.
 *
 * Undefined after an error has been reported.
 */
function serviceTagExpression(
  ctx: MacroContext,
  serviceExpr: ts.Expression
): ts.Expression | undefined {
  const factory = ctx.factory;
  const text = ts.isStringLiteral(serviceExpr)
    ? serviceExpr.text
    : ts.isIdentifier(serviceExpr)
      ? serviceExpr.text
      : ts.isPropertyAccessExpression(serviceExpr)
        ? serviceExpr.name.text
        : "?";
  const reference = (): ts.Expression =>
    ts.isStringLiteral(serviceExpr) ? factory.createIdentifier(serviceExpr.text) : serviceExpr;

  let service: ts.Symbol | undefined;
  let typeOnly = false;
  try {
    service = resolveServiceExpression(ctx.typeChecker, serviceExpr);
    typeOnly =
      ts.isIdentifier(serviceExpr) &&
      !isSyntheticNode(serviceExpr) &&
      isTypeOnlyReference(ctx.typeChecker, serviceExpr);
  } catch (e) {
    ctx.reportWarning(
      serviceExpr,
      `@layer: the type checker failed resolving '${text}' ` +
        `(${e instanceof Error ? e.message : String(e)}); assuming an @service interface.`
    );
  }
  const form = service ? serviceTagForm(ctx.typeChecker, service) : "unknown";
  if (service && form !== "unknown" && typeOnly) {
    let tag: ts.Expression | undefined;
    try {
      tag = reachableTagValue(ctx, service, form);
    } catch (e) {
      ctx.reportWarning(
        serviceExpr,
        `@layer: the type checker failed resolving this file's imports ` +
          `(${e instanceof Error ? e.message : String(e)}).`
      );
    }
    if (tag) return tag;
    const tagName = form === "namespace-tag" ? `${service.name}Tag` : service.name;
    ctx.reportError(
      serviceExpr,
      `@layer(${text}): '${text}' is imported with 'import type', so it has no value here ` +
        `and the layer's tag cannot be referenced. Import '${tagName}' (a value) from the ` +
        `module that declares ${service.name}, or import '${text}' without 'type'.`
    );
    return undefined;
  }
  if (form === "value") return reference();
  if (form === "namespace-tag") {
    return factory.createPropertyAccessExpression(reference(), factory.createIdentifier("Tag"));
  }
  ctx.reportWarning(
    serviceExpr,
    `Service '${text}' not found. Make sure @service is applied to the interface ` +
      `(or pass a Context.Tag) and that this file imports it.`
  );
  return factory.createIdentifier(`${text}Tag`);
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

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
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

    const layerType = detectLayerType(target.initializer);
    const tag = serviceTagExpression(ctx, parsedArgs.service);
    if (!tag) return target;

    return factory.createVariableDeclaration(
      target.name,
      target.exclamationToken,
      target.type,
      generateLayerWrapper(ctx, tag, target.initializer, layerType)
    );
  },
});

/**
 * Runtime placeholder for @layer decorator.
 * This is a decorator factory that returns a no-op decorator.
 */
export function layer<S>(_service: S, _options?: { requires?: unknown[] }): <T>(target: T) => T {
  return (target) => target;
}
