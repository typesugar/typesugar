/**
 * Instances for [graphology](https://graphology.github.io)'s graphs. Import this
 * module, `import "@typesugar/graph/graphology";`, to have them used.
 *
 * Nodes and edges are graphology's keys, which are strings. An edge's weight is
 * its `weight` attribute, or 1 if it has none.
 */

import type { AbstractGraph } from "graphology-types";
import type { GraphLike, WeightedGraphLike } from "./typeclass.js";

/** `Graph`, `DirectedGraph` and graphology's other classes, whatever their attributes. */
type AnyGraph = AbstractGraph<any, any, any>;

const keys: WeightedGraphLike<AnyGraph, string, string, number> = {
  nodes: (g) => g.nodes(),
  edges: (g) => g.edges(),
  successors: (g) => (node) => (g.hasNode(node) ? g.outboundNeighbors(node) : []),
  edgeSource: (g, e) => g.source(e),
  edgeTarget: (g, e) => g.target(e),
  // `new Graph()` may hold both kinds of edges, so its edges decide.
  isDirected(g) {
    if (g.type !== "mixed") return g.type === "directed";
    if (g.undirectedSize === 0) return true;
    if (g.directedSize === 0) return false;
    throw new TypeError("This algorithm needs a graph with only directed or only undirected edges");
  },
  edgeWeight(g, e) {
    const weight: unknown = g.getEdgeAttribute(e, "weight");
    if (weight === undefined) return 1;
    if (typeof weight === "number") return weight;
    throw new TypeError(`Edge ${e} has a weight that isn't a number: ${String(weight)}`);
  },
};

/** @impl */
export function graphologyLike<G extends AnyGraph>(): GraphLike<G, string, string> {
  return keys;
}

/** @impl */
export function graphologyWeighted<G extends AnyGraph>(): WeightedGraphLike<
  G,
  string,
  string,
  number
> {
  return keys;
}
