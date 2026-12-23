/**
 * The errors `resolveLayer<R>()` and `layerMake<R>()` share, about what a
 * service reference means.
 *
 * @module
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import type { LayerInfo } from "./layer.js";
import type { GraphResolution } from "./layer-graph.js";
import { tagPropertyError, type ServiceIds, type ServiceReference } from "./service-layer-index.js";

/** A layer with its services as references, before they have ids ({@link ServiceIds}). */
export interface LayerServices extends Omit<LayerInfo, "provides" | "requires"> {
  readonly provides: readonly ServiceReference[];
  readonly requires: readonly ServiceReference[];
}

/** Report the parts of `R` that name no service. True when there are any. */
export function reportUnreadableServices(
  ctx: MacroContext,
  macro: string,
  unreadable: readonly ts.TypeNode[]
): boolean {
  for (const node of unreadable) {
    ctx.reportError(
      node,
      `${macro}<R>(…): ` +
        (tagPropertyError(ctx.typeChecker, node) ??
          `'${node.getText()}' does not name a service. Name an @service interface, ` +
            `or a Context.Tag as typeof Clock.`)
    );
  }
  return unreadable.length > 0;
}

/**
 * Report, among the services the resolution reached:
 * - a type that several tags identify as, since it does not say which is meant;
 * - a generic service provided with other type arguments than it is required
 *   with: there is one tag for all of them, so the wiring alone can't tell.
 */
export function reportServiceMismatch(
  ctx: MacroContext,
  at: ts.Node,
  macro: string,
  ids: ServiceIds,
  targets: readonly ServiceReference[],
  layers: readonly LayerServices[],
  { graph }: GraphResolution
): boolean {
  const errors = new Set<string>();
  const used = layers.filter((l) => [...graph.values()].some((g) => g.layer.name === l.name));
  const checker = ctx.typeChecker;
  for (const required of [...targets, ...used.flatMap((l) => l.requires)]) {
    const id = ids.id(required);
    const tags = ids.tagsFor(id);
    if (tags) {
      errors.add(
        `${macro}<R>(…): several tags identify as '${id}' (${tags.join(", ")}), so it does not say ` +
          `which service is meant. Name the tag: ${tags.map((t) => `typeof ${t}`).join(" or ")}.`
      );
      continue;
    }
    const layer = used.find((l) => l.name === graph.get(id)?.layer.name);
    const provided = layer?.provides.find((p) => ids.id(p) === id);
    if (
      layer &&
      provided?.type &&
      required.type &&
      !checker.isTypeAssignableTo(provided.type, required.type)
    ) {
      errors.add(
        `${macro}<R>(…): ${layer.name} provides '${checker.typeToString(provided.type)}', and ` +
          `'${checker.typeToString(required.type)}' is required. A generic service has one tag for ` +
          `all its type arguments, so a program can only have one of them.`
      );
    }
  }
  for (const error of errors) ctx.reportError(at, error);
  return errors.size > 0;
}
