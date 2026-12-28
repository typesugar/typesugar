// remove-in 0.7.0: this file, deprecated.test.ts and the exports from index.ts

/** Names from before PEP-079, when a graph type of your own had functions of its own. */

import { monoidNumber } from "@typesugar/std";
import * as graph from "./algorithms.js";

// remove-in 0.7.0: this
/** @deprecated Write `topoSort`. */
export const topoSortG = graph.topoSort;
// remove-in 0.7.0: this
/** @deprecated Write `hasCycles`. */
export const hasCyclesG = graph.hasCycles;
// remove-in 0.7.0: this
/** @deprecated Write `bfs`. */
export const bfsG = graph.bfs;
// remove-in 0.7.0: this
/** @deprecated Write `dfs`. */
export const dfsG = graph.dfs;
// remove-in 0.7.0: this
/** @deprecated Write `reachable`. */
export const reachableG = graph.reachable;
// remove-in 0.7.0: this
/** @deprecated Write `hasPath`. */
export const hasPathG = graph.hasPath;
// remove-in 0.7.0: this
/** @deprecated Write `shortestPath`. */
export const shortestPathG = graph.shortestPath;
// remove-in 0.7.0: this
/** @deprecated Write `dijkstra`. */
export const dijkstraWithG = graph.dijkstra;
// remove-in 0.7.0: this
/** @deprecated Write `stronglyConnectedComponents`. */
export const sccG = graph.stronglyConnectedComponents;
// remove-in 0.7.0: this
/** @deprecated Write `monoidNumber` from `@typesugar/std`. */
export const numberMonoid = monoidNumber;
