/**
 * The graph typeclass: what the algorithms need to know about a graph, whatever
 * library its type comes from.
 *
 * How two nodes compare isn't part of it. The algorithms take an `Eq<N>` and a
 * `Hash<N>` for that.
 */

import type { Graph, GraphEdge } from "./types.js";
import { adjacencyList } from "./graph.js";

/**
 * A graph `G` with nodes `N` and edges `E`.
 *
 * An edge may be only a key, as in graphology, so the functions that read one
 * get the graph too.
 */
export interface GraphLike<G, N, E> {
  /** The nodes. One that is left out here and that an edge names counts too. */
  nodes(g: G): Iterable<N>;

  edges(g: G): Iterable<E>;

  /**
   * A function that gives the nodes one edge away from a node: along its
   * outgoing edges, or along all of them if the graph is undirected. A node with
   * two edges to another may give it twice.
   *
   * An algorithm calls `successors(g)` once and the result for many nodes, so
   * this is the place to build an index if the graph has none.
   */
  successors(g: G): (node: N) => Iterable<N>;

  edgeSource(g: G, e: E): N;
  edgeTarget(g: G, e: E): N;
  isDirected(g: G): boolean;
}

/** A graph whose edges have a weight `W`: a distance, a duration, a cost. */
export interface WeightedGraphLike<G, N, E, W> extends GraphLike<G, N, E> {
  edgeWeight(g: G, e: E): W;
}

const ownGraph: WeightedGraphLike<Graph, string, GraphEdge, number> = {
  nodes: (g) => g.nodes.map((n) => n.id),
  edges: (g) => g.edges,
  successors(g) {
    const adjacent = adjacencyList(g);
    return (node) => adjacent.get(node) ?? [];
  },
  edgeSource: (_g, e) => e.from,
  edgeTarget: (_g, e) => e.to,
  isDirected: (g) => g.directed,
  edgeWeight: (_g, e) => e.weight ?? 1,
};

// Two that give one object: an instance isn't found for the typeclass that its own one
// extends (PEP-073's Wave 5 changes that). `G extends Graph` covers `{ ...graph, edges }` too.

/** @impl */
export function graphLike<G extends Graph>(): GraphLike<G, string, GraphEdge> {
  return ownGraph;
}

/**
 * An edge without a weight has weight 1.
 * @impl
 */
export function weightedGraphLike<G extends Graph>(): WeightedGraphLike<
  G,
  string,
  GraphEdge,
  number
> {
  return ownGraph;
}
