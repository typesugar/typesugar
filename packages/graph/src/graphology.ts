/**
 * Instances for [graphology](https://graphology.github.io)'s graphs. Import this
 * module, `import "@typesugar/graph/graphology";`, to have them used.
 *
 * Nodes and edges are graphology's keys, which are strings. An edge's weight is
 * its `weight` attribute, or 1 if it has none.
 */

import type Graph from "graphology";
import type {
  DirectedGraph,
  MultiDirectedGraph,
  MultiGraph,
  MultiUndirectedGraph,
  UndirectedGraph,
} from "graphology";
import type { AbstractGraph, Attributes } from "graphology-types";
import type { GraphLike, WeightedGraphLike } from "./typeclass.js";

type Weighted<G> = WeightedGraphLike<G, string, string, number>;

const keys: Weighted<AbstractGraph> = {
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
export function graphologyLike<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): GraphLike<Graph<N, E, G>, string, string> {
  return keys as GraphLike<AbstractGraph, string, string> as never;
}

/** @impl */
export function graphologyWeighted<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): Weighted<Graph<N, E, G>> {
  return keys as never;
}

/** @impl */
export function directedGraphLike<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): GraphLike<DirectedGraph<N, E, G>, string, string> {
  return keys as GraphLike<AbstractGraph, string, string> as never;
}

/** @impl */
export function directedGraphWeighted<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): Weighted<DirectedGraph<N, E, G>> {
  return keys as never;
}

/** @impl */
export function undirectedGraphLike<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): GraphLike<UndirectedGraph<N, E, G>, string, string> {
  return keys as GraphLike<AbstractGraph, string, string> as never;
}

/** @impl */
export function undirectedGraphWeighted<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): Weighted<UndirectedGraph<N, E, G>> {
  return keys as never;
}

/** @impl */
export function multiGraphLike<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): GraphLike<MultiGraph<N, E, G>, string, string> {
  return keys as GraphLike<AbstractGraph, string, string> as never;
}

/** @impl */
export function multiGraphWeighted<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): Weighted<MultiGraph<N, E, G>> {
  return keys as never;
}

/** @impl */
export function multiDirectedGraphLike<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): GraphLike<MultiDirectedGraph<N, E, G>, string, string> {
  return keys as GraphLike<AbstractGraph, string, string> as never;
}

/** @impl */
export function multiDirectedGraphWeighted<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): Weighted<MultiDirectedGraph<N, E, G>> {
  return keys as never;
}

/** @impl */
export function multiUndirectedGraphLike<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): GraphLike<MultiUndirectedGraph<N, E, G>, string, string> {
  return keys as GraphLike<AbstractGraph, string, string> as never;
}

/** @impl */
export function multiUndirectedGraphWeighted<
  N extends Attributes,
  E extends Attributes,
  G extends Attributes,
>(): Weighted<MultiUndirectedGraph<N, E, G>> {
  return keys as never;
}
