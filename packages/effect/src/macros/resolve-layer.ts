/**
 * resolveLayer<R>() Expression Macro — Implicit Layer Resolution
 *
 * Automatically resolves and composes layers to satisfy Effect requirements
 * from the layer consts this file can reach: declared in it, or imported
 * into it (under any name).
 *
 * Input:
 * ```typescript
 * // Given these layer consts (in this file or imported into it; the call and
 * // the decorator are the same here):
 * const databaseLive = layer<Database>({ ... })
 * const userRepoLive = layer<UserRepo, [Database]>(...)
 * @layer(HttpClient) const httpClientLive = { ... }
 * @layer(EmailService, { requires: [HttpClient] }) const emailServiceLive = ...
 *
 * // Resolve all layers for an Effect with requirements:
 * const program: Effect<void, Error, UserRepo | EmailService> = ...
 * const runnable = program.pipe(Effect.provide(resolveLayer<UserRepo | EmailService>()))
 * ```
 *
 * Output:
 * ```typescript
 * const runnable = program.pipe(Effect.provide(
 *   emailServiceLive.pipe(Layer.provideMerge(httpClientLive.pipe(
 *     Layer.provideMerge(userRepoLive.pipe(Layer.provideMerge(databaseLive)))
 *   )))
 * ))
 * ```
 *
 * Options:
 * - `resolveLayer<R>()` — resolve from the layers in scope
 * - `resolveLayer<R>({ debug: true })` — also emit wiring graph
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
  getProgramLayers,
  serviceReferencesOf,
  valueBindingsInScope,
  type LayerDeclaration,
} from "./service-layer-index.js";
import {
  reportServiceMismatch,
  reportUnreadableServices,
  type LayerServices,
} from "./service-match.js";
import type { ServiceId } from "../index.js";

/**
 * Check if the argument is an options object with `debug: true`.
 */
function hasDebugOption(args: readonly ts.Expression[]): boolean {
  if (args.length === 0) return false;
  const arg = args[0];
  if (!ts.isObjectLiteralExpression(arg)) return false;

  for (const prop of arg.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === "debug" &&
      prop.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The resolveLayer<R>() expression macro.
 *
 * Candidates are the program's layer consts, `layer<…>(…)` or `@layer(…)` (derived from their
 * declarations, service-layer-index.ts), matched to the required services by
 * declaration identity. A layer is usable only through a binding in this
 * file — its own declaration here, or an import (possibly renamed) — and the
 * composition refers to it by that local name. A layer declared in a file
 * this one does not import is not in scope: referencing it would be a
 * ReferenceError, so it is named in the EFFECT001 note instead. Several
 * in-scope layers for one service: one declared in this file wins (it shadows
 * the imports, as a local declaration does). Otherwise it is an EFFECT003
 * error listing them: no order between imported layers means anything
 * (program file order is an accident of the tsconfig and the import graph),
 * so the user picks one, by importing only it or with `layerMake<R>(...)`.
 */
export const resolveLayerMacro: ExpressionMacro = defineExpressionMacro({
  name: "resolveLayer",
  module: "@typesugar/effect",
  description: "Automatically resolve and compose Effect layers for requirements",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const { sourceFile } = ctx;

    const typeArgs = callExpr.typeArguments;
    if (!typeArgs || typeArgs.length === 0) {
      ctx.reportError(
        callExpr,
        "resolveLayer<R>() requires a type argument specifying the required services"
      );
      return emptyLayer(ctx);
    }

    const debug = hasDebugOption(args);
    const checker = ctx.typeChecker;

    let required: ReturnType<typeof serviceReferencesOf>;
    let bindings: Map<ts.Declaration, readonly string[]>;
    let layers: readonly LayerDeclaration[];
    try {
      required = serviceReferencesOf(checker, typeArgs[0]);
      // Scope at the call (a synthetic call has no position: use the file's).
      bindings = valueBindingsInScope(checker, isSyntheticNode(callExpr) ? sourceFile : callExpr);
      layers = getProgramLayers(ctx.program);
    } catch (e) {
      ctx.reportError(
        callExpr,
        `resolveLayer<R>(): the type checker failed resolving the services ` +
          `(${e instanceof Error ? e.message : String(e)})`
      );
      return emptyLayer(ctx);
    }

    if (reportUnreadableServices(ctx, "resolveLayer", required.unreadable)) return emptyLayer(ctx);
    if (required.services.length === 0) {
      ctx.reportWarning(callExpr, "resolveLayer<R>() received no recognizable service types");
      return emptyLayer(ctx);
    }
    const ids = new ServiceIds([
      ...required.services,
      ...layers.flatMap((l) => [l.service, ...l.requires]),
    ]);
    const requiredServices = required.services.map((r) => ids.id(r));

    // service id → candidate layers in scope / out of scope
    const inScope = new Map<string, LayerInfo[]>();
    const outOfScope = new Map<string, LayerDeclaration[]>();
    // layer name as shown (`dbLive`, `A.databaseLive`) → its access path
    const accessPaths = new Map<string, readonly string[]>();
    const notImported: LayerDeclaration[] = [];
    const usable: LayerServices[] = [];
    for (const layer of layers) {
      if (!layer.service.symbol) continue;
      const path = bindings.get(layer.declaration);
      if (path === undefined) {
        notImported.push(layer);
        continue;
      }
      const service = ids.id(layer.service);
      const local = path.join(".");
      accessPaths.set(local, path);
      const list = inScope.get(service) ?? [];
      const info = {
        name: local,
        requires: layer.requires,
        sourceFile: layer.declaration.getSourceFile().fileName,
        layerType: layer.layerType,
      };
      usable.push({ ...info, provides: [layer.service] });
      list.push({ ...info, provides: service, requires: layer.requires.map((r) => ids.id(r)) });
      inScope.set(service, list);
    }
    // After the layers in scope: the first service of a name gets the plain
    // name in messages, and that must not go to one this file never sees.
    for (const layer of notImported) {
      const service = ids.id(layer.service);
      const list = outOfScope.get(service) ?? [];
      list.push(layer);
      outOfScope.set(service, list);
    }

    try {
      const resolution = resolveGraph(
        requiredServices,
        (service) => inScope.get(service) ?? [],
        undefined,
        // A layer declared in this file shadows imported ones for its service.
        ctx.sourceFile.fileName
      );
      if (
        reportServiceMismatch(
          ctx,
          callExpr,
          "resolveLayer",
          ids,
          required.services,
          usable,
          resolution
        )
      ) {
        return emptyLayer(ctx);
      }

      if (resolution.ambiguous.length > 0) {
        for (const { service, candidates } of resolution.ambiguous) {
          reportEffectDiagnostic(ctx, EFFECT003)
            .at(callExpr)
            .withArgs({ service })
            .note(`Candidates: ${candidates.map((l) => `${l.name} (${l.sourceFile})`).join(", ")}`)
            .help(
              `Import only one of them into this file, or wire the layers explicitly: ` +
                `layerMake<R>(${candidates[0].name}, ...).`
            )
            .emit();
        }
        return emptyLayer(ctx);
      }

      if (resolution.missing.length > 0) {
        for (const m of resolution.missing) {
          const diag = reportEffectDiagnostic(ctx, EFFECT001).at(callExpr).withArgs({ service: m });
          const providers = inScope.has(m) ? undefined : outOfScope.get(m);
          if (providers) {
            diag
              .note(
                `'${m}' is provided by ${providers
                  .map((l) => `${l.name} (${l.declaration.getSourceFile().fileName})`)
                  .join(", ")}, which is not imported by this file`
              )
              .help("Import that layer or pass it to layerMake<R>().");
          } else {
            diag.help(`Add a layer: const live = layer<${m}>(…), or @layer(${m}) on a const.`);
          }
          diag.emit();
        }
        return emptyLayer(ctx);
      }

      const layerExprMap = new Map<string, ts.Expression>();
      for (const [, entry] of resolution.graph) {
        const [head, ...members] = accessPaths.get(entry.layer.name) ?? [entry.layer.name];
        let expr: ts.Expression = ctx.factory.createIdentifier(head);
        for (const member of members) {
          expr = ctx.factory.createPropertyAccessExpression(expr, member);
        }
        layerExprMap.set(entry.layer.name, expr);
      }

      if (debug) {
        ctx.reportWarning(callExpr, formatDebugTree(resolution));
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
        `Failed to resolve layers: ${e instanceof Error ? e.message : String(e)}`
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
 * Runtime placeholder for resolveLayer<R>().
 * Should be transformed at compile time.
 *
 * Before expansion its type is a layer that provides `R` (for `typeof Clock`,
 * what the tag identifies as) and cannot fail. Only the expanded code
 * (`typesugar check --strict`) shows what else the layers provide and the
 * errors they can fail with.
 */
export function resolveLayer<R>(_options?: {
  debug?: boolean;
}): import("effect").Layer.Layer<ServiceId<R>> {
  void _options;
  throw new Error(
    "resolveLayer<R>() was not transformed at compile time. " +
      "Make sure @typesugar/effect is registered with the transformer."
  );
}
