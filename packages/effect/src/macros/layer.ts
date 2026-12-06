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
import { type AttributeMacro, type MacroContext, defineAttributeMacro } from "@typesugar/core";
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
  /** The expression name the composition refers to the layer by */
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
 * The tag expression a layer for `serviceExpr` is built on.
 *
 * - The service is a tag value (a `Context.Tag` class, a `Context.GenericTag`
 *   const): the reference itself.
 * - An `@service` interface: `<reference>.Tag`, the namespace `@service`
 *   generates next to the interface. Written through the reference, so a
 *   renamed import of the interface still finds it.
 * - Unknown (the name does not resolve to a service): `<name>Tag`, as
 *   before, with a warning.
 */
function serviceTagExpression(ctx: MacroContext, serviceExpr: ts.Expression): ts.Expression {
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
  try {
    service = resolveServiceExpression(ctx.typeChecker, serviceExpr);
  } catch (e) {
    ctx.reportWarning(
      serviceExpr,
      `@layer: the type checker failed resolving '${text}' ` +
        `(${e instanceof Error ? e.message : String(e)}); assuming an @service interface.`
    );
  }
  const form = service ? serviceTagForm(ctx.typeChecker, service) : "unknown";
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
