export type {
  Graph,
  GraphNode,
  GraphEdge,
  Transition,
  StateMachineDefinition,
  StateMachineInstance,
  VerificationResult,
} from "./types.js";

export {
  createDigraph,
  createGraph,
  neighbors,
  inEdges,
  outEdges,
  degree,
  inDegree,
  outDegree,
  adjacencyList,
  addNode,
  addEdge,
  removeNode,
  removeEdge,
} from "./graph.js";

// Typeclass
export type { GraphLike, WeightedGraphLike } from "./typeclass.js";
export { graphLike, weightedGraphLike } from "./typeclass.js";

// Algorithms, for any graph type with a GraphLike instance
export {
  topoSort,
  detectCycles,
  hasCycles,
  isDAG,
  bfs,
  dfs,
  reachable,
  hasPath,
  shortestPath,
  dijkstra,
  dijkstraWith,
  stronglyConnectedComponents,
  // of Graph
  transitiveClosure,
  reverseGraph,
} from "./algorithms.js";

export {
  defineStateMachine,
  verify,
  createInstance,
  toGraph,
  toMermaid,
  reachableStates,
  deadEndStates,
  nondeterministicTransitions,
} from "./state-machine.js";

export { parseDigraph, parseStateMachine } from "./dsl.js";

// Runtime tagged-template helpers + the helper the stateMachine macro emits.
// The macro *definitions* live in the `./macros` entry (build-time only) and are
// deliberately NOT re-exported here so the `.` runtime entry stays
// typescript-free. See PEP-050.
export {
  digraph,
  graph,
  stateMachine,
  __typesugar_createStateMachine,
  __typesugar_stateMachineRuntime,
} from "./templates.js";

// Names from before PEP-079
export {
  topoSortG,
  hasCyclesG,
  bfsG,
  dfsG,
  reachableG,
  hasPathG,
  shortestPathG,
  dijkstraWithG,
  sccG,
  numberMonoid,
} from "./deprecated.js";
