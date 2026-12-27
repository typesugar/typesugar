/**
 * Shared Layer Dependency Graph Utilities
 *
 * Used by both `layerMake<R>(...)` (explicit wiring) and
 * `resolveLayer<R>()` (implicit wiring from registry).
 *
 * `@typesugar/graph` puts the layers in order and finds a cycle.
 *
 * @module
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { createDigraph, graphLike, topoSort } from "@typesugar/graph";
import { eqString, hashString } from "@typesugar/std";
import type { LayerInfo } from "./layer.js";

/**
 * A node in the resolved dependency graph, ready for code generation.
 */
export interface ResolvedLayer {
  /** The layer metadata */
  layer: LayerInfo;
  /** Service names this layer depends on */
  dependencies: string[];
}

/**
 * Result of dependency graph resolution.
 */
export interface GraphResolution {
  /** Services in topological order (dependencies before dependents) */
  sorted: string[];
  /** Services that have no layer provider */
  missing: string[];
  /** The full graph with resolved layers */
  graph: Map<string, ResolvedLayer>;
  /** Layers that were provided but not needed */
  unused: LayerInfo[];
  /**
   * Services the resolution reached that more than one candidate layer
   * provides. Nothing is picked for these (no order between candidates is
   * meaningful), so a caller must report them (EFFECT003) rather than emit
   * the composition.
   */
  ambiguous: { service: string; candidates: LayerInfo[] }[];
}

/**
 * Error thrown when a circular dependency is detected.
 */
export class CircularDependencyError extends Error {
  constructor(public readonly cycle: string[]) {
    super(`Circular dependency detected: ${cycle.join(" → ")}`);
    this.name = "CircularDependencyError";
  }
}

/**
 * Build a ResolvedLayer map from layer metadata.
 */
function buildResolvedMap(layers: LayerInfo[]): Map<string, ResolvedLayer> {
  const map = new Map<string, ResolvedLayer>();
  for (const layer of layers) {
    map.set(layer.provides, {
      layer,
      dependencies: layer.requires,
    });
  }
  return map;
}

/**
 * Resolve the full dependency graph for a set of required services.
 *
 * Starting from the required services, walks transitive dependencies and
 * takes the one layer that provides each service. Among several candidates,
 * one declared in `preferFile` (the file being expanded) wins, as a local
 * declaration shadows an import. Otherwise the service is recorded in
 * `ambiguous` and not traversed further: the caller reports it, never a
 * silent pick.
 */
export function resolveGraph(
  requiredServices: string[],
  findLayersForService: (serviceName: string) => LayerInfo[],
  allAvailableLayers?: LayerInfo[],
  preferFile?: string
): GraphResolution {
  const selectedLayers = new Map<string, LayerInfo | null>();
  const ambiguous: { service: string; candidates: LayerInfo[] }[] = [];
  const allRequired = new Set(requiredServices);
  const queue = [...requiredServices];

  while (queue.length > 0) {
    const service = queue.shift()!;
    if (selectedLayers.has(service)) continue;

    const candidates = findLayersForService(service);
    if (candidates.length === 0) {
      selectedLayers.set(service, null);
      continue;
    }

    let selected = candidates[0];
    if (candidates.length > 1) {
      const local = preferFile ? candidates.filter((l) => l.sourceFile === preferFile) : [];
      if (local.length !== 1) {
        ambiguous.push({ service, candidates: local.length > 1 ? local : [...candidates] });
        continue;
      }
      selected = local[0];
    }
    selectedLayers.set(service, selected);

    for (const dep of selected.requires) {
      if (!allRequired.has(dep)) {
        allRequired.add(dep);
        queue.push(dep);
      }
    }
  }

  const missing: string[] = [];
  for (const [service, layer] of selectedLayers) {
    if (!layer) missing.push(service);
  }

  const resolvedLayers = Array.from(selectedLayers.values()).filter(
    (l): l is LayerInfo => l !== null
  );

  const resolvedMap = buildResolvedMap(resolvedLayers);

  const dependencyGraph = createDigraph(
    [...allRequired],
    resolvedLayers.flatMap((l) => l.requires.map((dep): [string, string] => [l.provides, dep]))
  );
  const result = topoSort(dependencyGraph, graphLike(), eqString, hashString);
  if (!result.ok) throw new CircularDependencyError(result.cycle);
  // An edge goes from a layer to what it needs, which has to come first.
  const sorted = result.order.reverse();

  // Add any services that are required but have no layer (missing)
  // so callers can report them. An ambiguous service is not missing.
  const ambiguousServices = new Set(ambiguous.map((a) => a.service));
  for (const service of allRequired) {
    if (ambiguousServices.has(service)) continue;
    if (!sorted.includes(service)) {
      sorted.push(service);
      if (!missing.includes(service)) {
        missing.push(service);
      }
    }
  }

  const unused: LayerInfo[] = [];
  if (allAvailableLayers) {
    const usedNames = new Set(resolvedLayers.map((l) => l.name));
    for (const l of allAvailableLayers) {
      if (!usedNames.has(l.name)) {
        unused.push(l);
      }
    }
  }

  return { sorted, missing, graph: resolvedMap, unused, ambiguous };
}

/**
 * Generate the Layer composition AST from a resolved graph.
 *
 * Layers are folded in topological order (dependencies first) with
 * `Layer.provideMerge`:
 *
 * ```typescript
 * // sorted: [C, B, A]   (A requires B, B requires C)
 * aLive.pipe(Layer.provideMerge(bLive.pipe(Layer.provideMerge(cLive))))
 * ```
 *
 * Each step feeds EVERY previously built service into the next layer and keeps
 * all outputs, so transitive dependencies are wired (A gets a B that already
 * has its C) and the result provides every service in the graph. The
 * expression is linear in the number of layers, and Effect memoizes each
 * layer value, so a shared dependency is built once. That memoization is by
 * reference, so a layer that provides several of the services is emitted once,
 * at the first of them: every entry of the layer lists all its requirements,
 * so they are already built there.
 *
 * (Previously this emitted `Layer.merge(l1, l2, l3, ...)`, but Effect 3's
 * `Layer.merge` takes exactly two layers — the rest were silently dropped —
 * and each dependency was provided "raw", leaking its own requirements.)
 */
export function generateLayerComposition(
  ctx: MacroContext,
  resolution: GraphResolution,
  layerExpressions: Map<string, ts.Expression>
): ts.Expression {
  const { factory } = ctx;
  const { sorted, graph } = resolution;
  const layerId = (): ts.Identifier => ctx.ensureImport("Layer", "effect");

  let acc: ts.Expression | undefined;
  const emitted = new Set<string>();
  for (const service of sorted) {
    const entry = graph.get(service);
    if (!entry || emitted.has(entry.layer.name)) continue;
    emitted.add(entry.layer.name);
    const baseExpr = layerExpressions.get(entry.layer.name);
    if (!baseExpr) continue;

    if (acc === undefined) {
      acc = baseExpr;
      continue;
    }
    // baseExpr.pipe(Layer.provideMerge(acc))
    acc = factory.createCallExpression(
      factory.createPropertyAccessExpression(baseExpr, factory.createIdentifier("pipe")),
      undefined,
      [
        factory.createCallExpression(
          factory.createPropertyAccessExpression(
            layerId(),
            factory.createIdentifier("provideMerge")
          ),
          undefined,
          [acc]
        ),
      ]
    );
  }

  return (
    acc ?? factory.createPropertyAccessExpression(layerId(), factory.createIdentifier("empty"))
  );
}

/**
 * Format the resolved dependency graph as a tree string.
 * Follows ZIO's Debug.tree format.
 */
export function formatDebugTree(resolution: GraphResolution): string {
  const { sorted, graph } = resolution;
  const lines: string[] = ["Layer Wiring Graph", ""];

  // Find top-level services (not depended on by anything in the graph)
  const topLevel = sorted.filter((s) => {
    for (const [, entry] of graph) {
      if (entry.dependencies.includes(s)) return false;
    }
    return graph.has(s);
  });

  function printNode(service: string, prefix: string, isLast: boolean): void {
    const entry = graph.get(service);
    if (!entry) return;

    const connector = isLast ? "╰─" : "├─";
    const icon = entry.dependencies.length > 0 ? "◑" : "◉";
    lines.push(`${prefix}${connector}${icon} ${entry.layer.name}`);

    const childPrefix = prefix + (isLast ? "  " : "│ ");
    const deps = entry.dependencies.filter((d) => graph.has(d));
    for (let i = 0; i < deps.length; i++) {
      printNode(deps[i], childPrefix, i === deps.length - 1);
    }
  }

  if (topLevel.length === 0) {
    lines.push("  (empty)");
  } else {
    for (let i = 0; i < topLevel.length; i++) {
      const entry = graph.get(topLevel[i]);
      if (!entry) continue;
      const icon = entry.dependencies.length > 0 ? "◑" : "◉";
      lines.push(`${icon} ${entry.layer.name}`);

      const deps = entry.dependencies.filter((d) => graph.has(d));
      for (let j = 0; j < deps.length; j++) {
        printNode(deps[j], "", j === deps.length - 1);
      }
    }
  }

  return lines.join("\n");
}
