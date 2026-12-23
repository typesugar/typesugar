/**
 * Layer.make<R>(...layers) Expression Macro — ZIO-style Explicit Wiring
 *
 * Takes layer expressions as explicit arguments, resolves the dependency
 * graph at compile time, and generates the composed Layer expression.
 *
 * Follows ZIO's `ZLayer.make[R]` naming and approach: you list the
 * ingredients, the compiler figures out the wiring.
 *
 * Input:
 * ```typescript
 * // Given these layer variables:
 * const databaseLive = Layer.succeed(DatabaseTag, { ... })
 * const userRepoLive = Layer.effect(UserRepoTag, ...)  // requires Database
 * const httpClientLive = Layer.succeed(HttpClientTag, { ... })
 *
 * // Compose them with automatic wiring:
 * const appLayer = layerMake<UserRepo | HttpClient>(
 *   userRepoLive, databaseLive, httpClientLive
 * )
 * ```
 *
 * Output:
 * ```typescript
 * // dependencies first, each fed into the next with Layer.provideMerge
 * const appLayer = httpClientLive.pipe(
 *   Layer.provideMerge(userRepoLive.pipe(Layer.provideMerge(databaseLive)))
 * )
 * ```
 *
 * Options:
 * - `layerMake<R>(...layers)` — basic composition
 * - `layerMake<R>(...layers, { debug: true })` — emit wiring graph as info diagnostic
 *
 * @module
 */

import * as ts from "typescript";
import {
  type ExpressionMacro,
  type MacroContext,
  defineExpressionMacro,
  isSyntheticNode,
} from "@typesugar/core";
import type { LayerInfo } from "./layer.js";
import { EFFECT001, EFFECT003, EFFECT020, reportEffectDiagnostic } from "../diagnostics.js";
import {
  resolveGraph,
  generateLayerComposition,
  formatDebugTree,
  CircularDependencyError,
} from "./layer-graph.js";
import {
  ServiceIds,
  getLayerDeclaration,
  layerTypeServices,
  serviceReferencesOf,
} from "./service-layer-index.js";
import {
  reportServiceMismatch,
  reportUnreadableServices,
  type LayerServices,
} from "./service-match.js";
import type { ServiceId } from "../index.js";

/**
 * What a `layerMake` argument provides and requires.
 *
 * 1. An identifier that resolves (through import aliases) to a `layer<…>(…)` or
 *    `@layer` const: from that declaration (service-layer-index.ts). The
 *    checker cannot type a decorated one as a Layer — `@layer(Database) const live =
 *    {...}` is rewritten to `Layer.succeed(...)` during THIS pass, so the
 *    Program still sees the undecorated initializer — so the decorator is
 *    read first. Derived from the declaration, not from anything a pass
 *    wrote, so it does not matter whether the declaring file was transformed
 *    yet, and a const that has lost its `@layer` is not an @layer any more.
 * 2. Any other expression typed `Layer<ROut, E, RIn>` (effect's `Layer`), an
 *    inline `layer<…>(…)` included:
 *    from the declarations of `ROut` and `RIn`.
 */
function layerServicesOf(
  ctx: MacroContext,
  expr: ts.Expression,
  exprName: string
): LayerServices | undefined {
  const checker = ctx.typeChecker;
  // CLAUDE.md: never ask the checker about a macro-generated node.
  if (isSyntheticNode(expr)) return undefined;
  try {
    if (ts.isIdentifier(expr)) {
      let symbol = checker.getSymbolAtLocation(expr);
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
        symbol = checker.getAliasedSymbol(symbol);
      }
      const declaration = symbol?.declarations?.find(ts.isVariableDeclaration);
      const layer = declaration ? getLayerDeclaration(ctx.program, declaration) : undefined;
      if (layer) {
        if (!layer.service.symbol) return undefined;
        return {
          name: exprName,
          provides: [layer.service],
          requires: layer.requires,
          sourceFile: layer.declaration.getSourceFile().fileName,
          layerType: layer.layerType,
        };
      }
    }
    const services = layerTypeServices(checker, checker.getTypeAtLocation(expr));
    if (!services || services.provides.length === 0) return undefined;
    return {
      name: exprName,
      ...services,
      sourceFile: ctx.sourceFile.fileName,
      layerType: "effect",
    };
  } catch (e) {
    ctx.reportWarning(
      expr,
      `layerMake: the type checker failed resolving '${exprName}' ` +
        `(${e instanceof Error ? e.message : String(e)}).`
    );
    return undefined;
  }
}

/**
 * The name of the layer at `index`, for the graph and for messages. The graph
 * tells layers apart by it, so two arguments share a name only when they are
 * the same reference: an identifier or a dotted path (`db.live`) is its own
 * name, and any other expression is named by its position.
 */
function getLayerExprName(expr: ts.Expression, index: number): string {
  return dottedPath(expr) ?? `<layer argument ${index + 1}>`;
}

function dottedPath(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text;
  if (!ts.isPropertyAccessExpression(expr) || !ts.isIdentifier(expr.name)) return undefined;
  const base = dottedPath(expr.expression);
  return base === undefined ? undefined : `${base}.${expr.name.text}`;
}

/** Each layer's name once: a layer has an entry for every service it provides. */
function layerNames(infos: readonly LayerInfo[]): string[] {
  return [...new Set(infos.map((l) => l.name))];
}

/**
 * Check if the last argument is an options object with `debug: true`.
 */
function extractDebugOption(args: readonly ts.Expression[]): {
  layers: readonly ts.Expression[];
  debug: boolean;
} {
  if (args.length === 0) return { layers: args, debug: false };

  const lastArg = args[args.length - 1];
  if (ts.isObjectLiteralExpression(lastArg)) {
    for (const prop of lastArg.properties) {
      if (
        ts.isPropertyAssignment(prop) &&
        ts.isIdentifier(prop.name) &&
        prop.name.text === "debug" &&
        prop.initializer.kind === ts.SyntaxKind.TrueKeyword
      ) {
        return { layers: args.slice(0, -1), debug: true };
      }
    }
  }

  return { layers: args, debug: false };
}

/**
 * The layerMake<R>(...layers) expression macro.
 *
 * ZIO-style explicit layer wiring: you list the layer values,
 * the compiler resolves the dependency graph and generates composition.
 */
export const layerMakeMacro: ExpressionMacro = defineExpressionMacro({
  name: "layerMake",
  module: "@typesugar/effect",
  description: "ZIO-style automatic layer composition from explicit layer arguments",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    // Get the type argument R from layerMake<R>(...)
    const typeArgs = callExpr.typeArguments;
    if (!typeArgs || typeArgs.length === 0) {
      ctx.reportError(
        callExpr,
        "layerMake<R>(...layers) requires a type argument specifying the target services"
      );
      return emptyLayer(ctx);
    }

    const { layers: layerArgs, debug } = extractDebugOption(args);

    if (layerArgs.length === 0) {
      ctx.reportError(callExpr, "layerMake<R>(...layers) requires at least one layer argument");
      return emptyLayer(ctx);
    }

    // The target services, by the declarations the type argument names
    const targets = serviceReferencesOf(ctx.typeChecker, typeArgs[0]);
    if (reportUnreadableServices(ctx, "layerMake", targets.unreadable)) return emptyLayer(ctx);
    if (targets.services.length === 0) {
      ctx.reportWarning(callExpr, "layerMake<R>() received no recognizable service types in R");
      return emptyLayer(ctx);
    }

    // Build LayerInfo for each provided layer argument
    const layers: LayerServices[] = [];
    const layerExprMap = new Map<string, ts.Expression>();

    for (const [index, layerArg] of layerArgs.entries()) {
      const name = getLayerExprName(layerArg, index);
      const services = layerServicesOf(ctx, layerArg, name);

      if (services) {
        layers.push(services);
        layerExprMap.set(name, layerArg);
      } else {
        ctx.reportWarning(
          layerArg,
          `Could not determine what service '${name}' provides. ` +
            `Ensure it has type Layer<Service, E, Requirements> or is a layer<Service>(…).`
        );
      }
    }

    const ids = new ServiceIds([
      ...targets.services,
      ...layers.flatMap((l) => [...l.provides, ...l.requires]),
    ]);
    const targetServices = targets.services.map((s) => ids.id(s));
    // One entry per provided service
    const providedLayers = layers.flatMap((l): LayerInfo[] =>
      l.provides.map((p) => ({
        ...l,
        provides: ids.id(p),
        requires: l.requires.map((r) => ids.id(r)),
      }))
    );

    // Build a lookup function that only considers the explicitly provided layers
    const layersByService = new Map<string, LayerInfo[]>();
    for (const layer of providedLayers) {
      const existing = layersByService.get(layer.provides) ?? [];
      existing.push(layer);
      layersByService.set(layer.provides, existing);
    }

    const findLayersForService = (service: string): LayerInfo[] =>
      layersByService.get(service) ?? [];

    // Two arguments providing one service: nothing says which is meant.
    let ambiguous = false;
    for (const [service, candidates] of layersByService) {
      if (candidates.length > 1) {
        ambiguous = true;
        reportEffectDiagnostic(ctx, EFFECT003)
          .at(callExpr)
          .withArgs({ service })
          .note(`Candidates: ${candidates.map((c) => c.name).join(", ")}`)
          .help("Pass only one layer for each service.")
          .emit();
      }
    }
    if (ambiguous) return emptyLayer(ctx);

    // Resolve the dependency graph
    try {
      const resolution = resolveGraph(targetServices, findLayersForService, providedLayers);
      if (
        reportServiceMismatch(ctx, callExpr, "layerMake", ids, targets.services, layers, resolution)
      ) {
        return emptyLayer(ctx);
      }

      if (resolution.missing.length > 0) {
        for (const m of resolution.missing) {
          // Which provided layers require this missing service
          const requiredBy = layerNames(providedLayers.filter((l) => l.requires.includes(m)));
          const diag = reportEffectDiagnostic(ctx, EFFECT001).at(callExpr).withArgs({ service: m });
          if (requiredBy.length > 0) diag.note(`required by ${requiredBy.join(", ")}`);
          diag.help(`Add a layer providing ${m} to the layerMake<R>() arguments.`).emit();
        }
        return emptyLayer(ctx);
      }

      if (resolution.unused.length > 0) {
        const unusedNames = layerNames(resolution.unused).join(", ");
        ctx.reportWarning(callExpr, `Unused layers (provided but not required): ${unusedNames}`);
      }

      // Emit debug tree if requested
      if (debug) {
        const tree = formatDebugTree(resolution);
        ctx.reportWarning(callExpr, tree);
      }

      return generateLayerComposition(ctx, resolution, layerExprMap);
    } catch (e) {
      if (e instanceof CircularDependencyError) {
        reportEffectDiagnostic(ctx, EFFECT020)
          .at(callExpr)
          .note(`Dependency cycle: ${e.cycle.join(" → ")}`)
          .emit();
        return emptyLayer(ctx);
      }
      ctx.reportError(
        callExpr,
        `Layer resolution failed: ${e instanceof Error ? e.message : String(e)}`
      );
      return emptyLayer(ctx);
    }
  },
});

function emptyLayer(ctx: MacroContext): ts.Expression {
  return ctx.factory.createPropertyAccessExpression(
    ctx.ensureImport("Layer", "effect"),
    ctx.factory.createIdentifier("empty")
  );
}

/**
 * Runtime placeholder for layerMake macro.
 * The compiler plugin replaces this with the composed Layer expression.
 *
 * Before expansion its type is a layer that provides `R` (for `typeof Clock`,
 * what the tag identifies as) and cannot fail. Only the expanded code
 * (`typesugar check --strict`) shows what else the layers provide and the
 * errors they can fail with.
 */
export function layerMake<R>(...args: unknown[]): import("effect").Layer.Layer<ServiceId<R>> {
  void args;
  throw new Error(
    "layerMake<R>() was not transformed at compile time. " +
      "Make sure @typesugar/effect is registered with the transformer."
  );
}
