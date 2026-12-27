/**
 * The package's exports, with each algorithm given the instances for `Graph`.
 * The tests run without the transformer, which fills them in for users.
 */
import { eqString, hashString, monoidNumber, ordNumber } from "@typesugar/std";
import * as lib from "../index.js";
import { graphLike, weightedGraphLike, type Graph, type GraphEdge } from "../index.js";

export * from "../index.js";
/** The algorithms as they are, for other graphs. */
export { lib as generic };

const strings = [eqString, hashString] as const;

export const topoSort = (g: Graph) => lib.topoSort(g, graphLike(), ...strings);
export const detectCycles = (g: Graph) => lib.detectCycles(g, graphLike(), ...strings);
export const hasCycles = (g: Graph) => lib.hasCycles(g, graphLike(), ...strings);
export const isDAG = (g: Graph) => lib.isDAG(g, graphLike(), ...strings);
export const bfs = (g: Graph, start: string) => lib.bfs(g, start, graphLike(), ...strings);
export const dfs = (g: Graph, start: string) => lib.dfs(g, start, graphLike(), ...strings);
export const reachable = (g: Graph, start: string) =>
  new Set(lib.reachable(g, start, graphLike(), ...strings));
export const hasPath = (g: Graph, from: string, to: string) =>
  lib.hasPath(g, from, to, graphLike(), ...strings);
export const shortestPath = (g: Graph, from: string, to: string) =>
  lib.shortestPath(g, from, to, graphLike(), ...strings);
export const dijkstra = (g: Graph, from: string, to: string) =>
  lib.dijkstra(g, from, to, weightedGraphLike(), ...strings, monoidNumber, ordNumber);
export const dijkstraWith = (
  g: Graph,
  from: string,
  to: string,
  weight: (e: GraphEdge) => number
) => lib.dijkstraWith(g, from, to, weight, graphLike(), ...strings, monoidNumber, ordNumber);
export const stronglyConnectedComponents = (g: Graph) =>
  lib.stronglyConnectedComponents(g, graphLike(), ...strings);
