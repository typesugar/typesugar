/**
 * The graph algorithms, for any graph type with a `GraphLike` instance.
 *
 * `Eq<N>` and `Hash<N>` say which nodes are the same.
 */

import { eqNumber, eqString, hashNumber, hashString } from "@typesugar/std";
import type { Eq, Hash, Monoid, Ord } from "@typesugar/std";
import { HashSet, HashMap } from "@typesugar/collections";
import { implicit, type Implicit } from "@typesugar/typeclass";
import { adjacencyList } from "./graph.js";
import { graphLike, type GraphLike, type WeightedGraphLike } from "./typeclass.js";
import type { Graph, GraphEdge } from "./types.js";

// ============================================================================
// Topological Sort (Kahn's algorithm)
// ============================================================================

/**
 * Throw for algorithms that are only defined on directed graphs. Topological
 * order, DAG-ness and elementary-cycle enumeration have no meaning on an
 * undirected graph, and the directed algorithms silently give wrong answers on
 * one (every edge looks like a 2-cycle), so reject it explicitly.
 */
function requireDirected<G, N, E>(g: G, GL: GraphLike<G, N, E>, what: string): void {
  if (!GL.isDirected(g)) {
    throw new TypeError(`${what} requires a directed graph (got an undirected graph)`);
  }
}

/**
 * Topological sort (Kahn's algorithm): the nodes in order, or the cycle that
 * prevents one.
 *
 * Directed graphs only: throws a `TypeError` for an undirected graph.
 */
export function topoSort<G, N, E>(
  g: G,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): { ok: true; order: N[] } | { ok: false; cycle: N[] } {
  requireDirected(g, GL, "topoSort");
  const successors = GL.successors(g);
  const inDeg = new HashMap<N, number>(eq, hash);
  // An edge may name a node that `nodes()` leaves out (an adjacency map keyed by
  // source has no entry for a sink), so edge endpoints count as nodes too.
  const allNodes: N[] = [];
  const declare = (n: N): void => {
    if (inDeg.has(n)) return;
    inDeg.set(n, 0);
    allNodes.push(n);
  };
  for (const n of GL.nodes(g)) declare(n);
  for (const e of GL.edges(g)) {
    declare(GL.edgeSource(g, e));
    declare(GL.edgeTarget(g, e));
  }
  // Counted by the same walk that counts down below: with parallel edges,
  // `successors` may give a node once and `edges` gives each edge.
  for (const n of allNodes) {
    for (const target of successors(n)) inDeg.set(target, inDeg.getOrElse(target, 0) + 1);
  }

  // `order` is also the work queue: iteration reaches the nodes pushed below.
  const order = allNodes.filter((n) => inDeg.get(n) === 0);
  for (const node of order) {
    for (const neighbor of successors(node)) {
      const nd = inDeg.getOrElse(neighbor, 1) - 1;
      inDeg.set(neighbor, nd);
      if (nd === 0) order.push(neighbor);
    }
  }

  if (order.length !== allNodes.length) {
    const cycle = findOneCycle(allNodes, successors, eq, hash);
    return { ok: false, cycle: cycle ?? [] };
  }
  return { ok: true, order };
}

function findOneCycle<N>(
  allNodes: readonly N[],
  successors: (node: N) => Iterable<N>,
  eq: Eq<N>,
  hash: Hash<N>
): N[] | null {
  const WHITE = 0,
    GRAY = 1,
    BLACK = 2;
  const color = new HashMap<N, number>(eq, hash);

  for (const startNode of allNodes) {
    if (color.getOrElse(startNode, WHITE) !== WHITE) continue;
    const stack: Array<{ node: N; neighbors: N[]; idx: number }> = [];
    const succs = [...successors(startNode)];
    stack.push({ node: startNode, neighbors: succs, idx: 0 });
    color.set(startNode, GRAY);

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.idx >= top.neighbors.length) {
        color.set(top.node, BLACK);
        stack.pop();
        continue;
      }
      const next = top.neighbors[top.idx];
      top.idx++;
      const nextColor = color.getOrElse(next, WHITE);
      if (nextColor === GRAY) {
        const cycle: N[] = [next];
        for (let i = stack.length - 1; i >= 0; i--) {
          cycle.push(stack[i].node);
          if (eq.equals(stack[i].node, next)) break;
        }
        cycle.reverse();
        return cycle;
      }
      if (nextColor === WHITE) {
        color.set(next, GRAY);
        const nextSuccs = [...successors(next)];
        stack.push({ node: next, neighbors: nextSuccs, idx: 0 });
      }
    }
  }
  return null;
}

// ============================================================================
// Cycle Detection
// ============================================================================

/**
 * Whether the graph contains at least one cycle.
 *
 * For a directed graph this is a directed cycle (Kahn's algorithm). For an
 * undirected graph it is an undirected cycle, found with union-find: an edge
 * whose endpoints are already connected closes a cycle. Self-loops and
 * parallel edges count as cycles; a single edge does not.
 */
export function hasCycles<G, N, E>(
  g: G,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): boolean {
  if (!GL.isDirected(g)) {
    const parent = new HashMap<N, N>(eq, hash);
    const find = (x: N): N => {
      let root = x;
      for (let p = parent.get(root); p !== undefined && !eq.equals(p, root); p = parent.get(root)) {
        root = p;
      }
      // Path compression
      let cur = x;
      while (!eq.equals(cur, root)) {
        const next = parent.get(cur)!;
        parent.set(cur, root);
        cur = next;
      }
      return root;
    };
    for (const n of GL.nodes(g)) parent.set(n, n);
    for (const e of GL.edges(g)) {
      const a = GL.edgeSource(g, e);
      const b = GL.edgeTarget(g, e);
      if (!parent.has(a)) parent.set(a, a);
      if (!parent.has(b)) parent.set(b, b);
      const ra = find(a);
      const rb = find(b);
      if (eq.equals(ra, rb)) return true;
      parent.set(ra, rb);
    }
    return false;
  }
  return !topoSort(g, GL, eq, hash).ok;
}

// ============================================================================
// BFS
// ============================================================================

/** Breadth-first search from `start`: the nodes in visit order. */
export function bfs<G, N, E>(
  g: G,
  start: N,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): N[] {
  const successors = GL.successors(g);
  const visited = new HashSet<N>(eq, hash);
  visited.add(start);

  // `order` is also the work queue: iteration reaches the nodes pushed below.
  const order: N[] = [start];
  for (const node of order) {
    for (const neighbor of successors(node)) {
      if (!visited.has(neighbor)) {
        visited.add(neighbor);
        order.push(neighbor);
      }
    }
  }
  return order;
}

// ============================================================================
// DFS
// ============================================================================

/** Depth-first search from `start`: the nodes in visit order. */
export function dfs<G, N, E>(
  g: G,
  start: N,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): N[] {
  const successors = GL.successors(g);
  const visited = new HashSet<N>(eq, hash);
  const order: N[] = [];

  // Iterative (explicit stack of successor iterators) so deep graphs don't
  // overflow the call stack; visit order is the same as the recursive preorder.
  visited.add(start);
  order.push(start);
  const stack: Iterator<N>[] = [successors(start)[Symbol.iterator]()];
  while (stack.length > 0) {
    const step = stack[stack.length - 1].next();
    if (step.done) {
      stack.pop();
      continue;
    }
    const neighbor = step.value;
    if (visited.has(neighbor)) continue;
    visited.add(neighbor);
    order.push(neighbor);
    stack.push(successors(neighbor)[Symbol.iterator]());
  }
  return order;
}

// ============================================================================
// Reachability
// ============================================================================

/** All nodes reachable from `start` (inclusive). */
export function reachable<G, N, E>(
  g: G,
  start: N,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): HashSet<N> {
  const result = new HashSet<N>(eq, hash);
  for (const n of bfs(g, start, GL, eq, hash)) result.add(n);
  return result;
}

/** Check if there is a path from `from` to `to`. */
export function hasPath<G, N, E>(
  g: G,
  from: N,
  to: N,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): boolean {
  if (eq.equals(from, to)) return true;
  return reachable(g, from, GL, eq, hash).has(to);
}

// ============================================================================
// Shortest Path (unweighted, BFS-based)
// ============================================================================

/** A path from `from` to `to` with the fewest edges, or null. */
export function shortestPath<G, N, E>(
  g: G,
  from: N,
  to: N,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): N[] | null {
  if (eq.equals(from, to)) return [from];
  const successors = GL.successors(g);
  const visited = new HashSet<N>(eq, hash);
  visited.add(from);
  const parent = new HashMap<N, N>(eq, hash);
  const queue: N[] = [from];

  // Iteration reaches the nodes pushed below.
  for (const node of queue) {
    for (const neighbor of successors(node)) {
      if (visited.has(neighbor)) continue;
      parent.set(neighbor, node);
      if (eq.equals(neighbor, to)) {
        return reconstructPath(parent, from, to, eq);
      }
      visited.add(neighbor);
      queue.push(neighbor);
    }
  }
  return null;
}

function reconstructPath<N>(parent: HashMap<N, N>, from: N, to: N, eq: Eq<N>): N[] {
  const path: N[] = [];
  let cur: N | undefined = to;
  while (cur !== undefined) {
    path.push(cur);
    if (eq.equals(cur, from)) break;
    cur = parent.get(cur);
  }
  path.reverse();
  return path;
}

// ============================================================================
// Dijkstra (generic weights + generic graph)
// ============================================================================

/**
 * The cheapest path from `from` to `to` by the graph's own edge weights, or null
 * (Dijkstra's algorithm).
 *
 * `Monoid<W>` adds up a path's weights and `Ord<W>` compares the sums. No edge
 * may lower a path's cost: throws a `RangeError` if one has such a weight (for
 * numbers, less than 0) or `NaN`.
 */
export function dijkstra<G, N, E, W>(
  g: G,
  from: N,
  to: N,
  WGL: Implicit<WeightedGraphLike<G, N, E, W>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit(),
  monoid: Implicit<Monoid<W>> = implicit(),
  ord: Implicit<Ord<W>> = implicit()
): { path: N[]; weight: W } | null {
  return dijkstraWith(g, from, to, (e) => WGL.edgeWeight(g, e), WGL, eq, hash, monoid, ord);
}

const NEEDS = "Dijkstra's algorithm needs edge weights that never lower a path's cost";

/**
 * {@link dijkstra} with weights of your own: `weight` gives each edge's.
 *
 * @example
 * ```ts
 * dijkstraWith(roads, "A", "B", (road) => road.km / road.speedLimit);
 * ```
 */
export function dijkstraWith<G, N, E, W>(
  g: G,
  from: N,
  to: N,
  weight: (e: E) => W,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit(),
  monoid: Implicit<Monoid<W>> = implicit(),
  ord: Implicit<Ord<W>> = implicit()
): { path: N[]; weight: W } | null {
  const identity = monoid.empty();
  const dist = new HashMap<N, W | null>(eq, hash);
  const prev = new HashMap<N, N>(eq, hash);
  const visited = new HashSet<N>(eq, hash);

  for (const n of GL.nodes(g)) dist.set(n, null);
  dist.set(from, identity);

  // Edges leaving each node, with the node each leads to. An undirected edge
  // leaves both of its endpoints.
  const directed = GL.isDirected(g);
  const outgoing = new HashMap<N, { cost: W; neighbor: N }[]>(eq, hash);
  const addOutgoing = (source: N, cost: W, neighbor: N): void => {
    const list = outgoing.get(source);
    if (list) list.push({ cost, neighbor });
    else outgoing.set(source, [{ cost, neighbor }]);
  };
  for (const e of GL.edges(g)) {
    const source = GL.edgeSource(g, e);
    const target = GL.edgeTarget(g, e);
    const cost = weight(e);
    // `cost !== cost` holds only for NaN. The search stops at the target, so it
    // could miss a bad edge beyond it.
    if (cost !== cost || ord.lessThan(monoid.combine(identity, cost), identity)) {
      throw new RangeError(
        `Edge ${String(source)} -> ${String(target)} has weight ${String(cost)}: ${NEEDS}`
      );
    }
    addOutgoing(source, cost, target);
    if (!directed) addOutgoing(target, cost, source);
  }
  if (eq.equals(from, to)) return { path: [from], weight: identity };

  while (true) {
    let minNode: N | null = null;
    let minDist: W | null = null;
    for (const [id, d] of dist) {
      if (!visited.has(id) && d !== null) {
        if (minDist === null || ord.lessThan(d, minDist)) {
          minDist = d;
          minNode = id;
        }
      }
    }
    if (minNode === null || eq.equals(minNode, to)) break;

    visited.add(minNode);
    const currentDist = dist.get(minNode);
    if (currentDist === null || currentDist === undefined) continue;

    for (const { cost, neighbor } of outgoing.get(minNode) ?? []) {
      const alt = monoid.combine(currentDist, cost);
      if (ord.lessThan(alt, currentDist)) {
        throw new RangeError(NEEDS);
      }
      const neighborDist = dist.get(neighbor);
      if (neighborDist === undefined || neighborDist === null || ord.lessThan(alt, neighborDist)) {
        dist.set(neighbor, alt);
        prev.set(neighbor, minNode);
      }
    }
  }

  const totalWeight = dist.get(to);
  if (totalWeight === null || totalWeight === undefined) return null;

  const path = reconstructPath(prev, from, to, eq);
  return { path, weight: totalWeight };
}

// ============================================================================
// Strongly Connected Components (Tarjan's)
// ============================================================================

/** The strongly connected components (Tarjan's algorithm). */
export function stronglyConnectedComponents<G, N, E>(
  g: G,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): N[][] {
  const successors = GL.successors(g);
  let index = 0;
  const nodeIndex = new HashMap<N, number>(eq, hash);
  const lowlink = new HashMap<N, number>(eq, hash);
  const onStack = new HashSet<N>(eq, hash);
  const stack: N[] = [];
  const sccs: N[][] = [];

  // Iterative Tarjan (explicit call stack) so long paths don't overflow the
  // JS stack. Each frame holds the node and its pending successor iterator.
  function strongconnect(root: N): void {
    const enter = (v: N): { v: N; it: Iterator<N> } => {
      nodeIndex.set(v, index);
      lowlink.set(v, index);
      index++;
      stack.push(v);
      onStack.add(v);
      return { v, it: successors(v)[Symbol.iterator]() };
    };
    const callStack = [enter(root)];
    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const step = frame.it.next();
      if (!step.done) {
        const w = step.value;
        if (!nodeIndex.has(w)) {
          callStack.push(enter(w));
        } else if (onStack.has(w)) {
          lowlink.set(frame.v, Math.min(lowlink.get(frame.v)!, nodeIndex.get(w)!));
        }
        continue;
      }
      // All successors done: "return" from strongconnect(frame.v).
      callStack.pop();
      const v = frame.v;
      if (lowlink.get(v) === nodeIndex.get(v)) {
        const scc: N[] = [];
        let w: N;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          scc.push(w);
        } while (!eq.equals(w, v));
        sccs.push(scc);
      }
      const parent = callStack[callStack.length - 1];
      if (parent) {
        lowlink.set(parent.v, Math.min(lowlink.get(parent.v)!, lowlink.get(v)!));
      }
    }
  }

  const start = (n: N): void => {
    if (!nodeIndex.has(n)) strongconnect(n);
  };
  for (const n of GL.nodes(g)) start(n);
  // `nodes()` may leave out a node that only an edge names.
  for (const e of GL.edges(g)) {
    start(GL.edgeSource(g, e));
    start(GL.edgeTarget(g, e));
  }

  return sccs;
}

// ============================================================================
// Every elementary cycle (Johnson's algorithm)
// ============================================================================

/**
 * Detect all elementary cycles, each listed once even when edges are parallel, using Johnson's algorithm (simplified DFS variant).
 *
 * Directed graphs only: throws a `TypeError` for an undirected graph (where
 * every edge would otherwise be reported as a 2-cycle). The number of
 * elementary cycles can be exponential in the number of nodes; use
 * {@link hasCycles} when you only need to know whether one exists.
 */
export function detectCycles<G, N, E>(
  g: G,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): N[][] {
  requireDirected(g, GL, "detectCycles");
  // The search works on each node's position in `nodes`.
  const nodes: N[] = [];
  const position = new HashMap<N, number>(eq, hash);
  const declare = (n: N): void => {
    if (position.has(n)) return;
    position.set(n, nodes.length);
    nodes.push(n);
  };
  for (const n of GL.nodes(g)) declare(n);
  for (const e of GL.edges(g)) {
    declare(GL.edgeSource(g, e));
    declare(GL.edgeTarget(g, e));
  }
  const successors = GL.successors(g);
  const adj = nodes.map((n) => [...new Set([...successors(n)].map((s) => position.get(s)!))]);
  return elementaryCycles(adj).map((cycle) => cycle.map((i) => nodes[i]));
}

/** Johnson's algorithm on a graph whose nodes are `0` to `adj.length - 1`. */
function elementaryCycles(adj: readonly number[][]): number[][] {
  const cycles: number[][] = [];
  const blocked = new Set<number>();
  const blockedMap = new Map<number, Set<number>>();
  const stack: number[] = [];

  function unblock(u0: number): void {
    // Iterative worklist (the recursive version overflows on long chains).
    const work = [u0];
    while (work.length > 0) {
      const u = work.pop()!;
      blocked.delete(u);
      const bSet = blockedMap.get(u);
      if (bSet) {
        for (const w of bSet) {
          if (blocked.has(w)) work.push(w);
        }
        bSet.clear();
      }
    }
  }

  // Iterative `circuit(v, start)` with an explicit frame stack, so cycle
  // detection on long paths doesn't overflow the JS call stack.
  function circuit(v0: number, start: number, allowed: Set<number>): void {
    type Frame = { v: number; succ: readonly number[]; i: number; found: boolean };
    const enter = (v: number): Frame => {
      stack.push(v);
      blocked.add(v);
      return { v, succ: adj[v], i: 0, found: false };
    };
    const frames: Frame[] = [enter(v0)];
    while (frames.length > 0) {
      const f = frames[frames.length - 1];
      if (f.i < f.succ.length) {
        const w = f.succ[f.i++];
        if (w === start) {
          cycles.push([...stack]);
          f.found = true;
        } else if (!blocked.has(w) && allowed.has(w)) {
          frames.push(enter(w));
        }
        continue;
      }
      // Return from circuit(f.v)
      frames.pop();
      if (f.found) {
        unblock(f.v);
      } else {
        for (const w of f.succ) {
          if (!blockedMap.has(w)) blockedMap.set(w, new Set());
          blockedMap.get(w)!.add(f.v);
        }
      }
      stack.pop();
      const parent = frames[frames.length - 1];
      if (parent && f.found) parent.found = true;
    }
  }

  // Johnson's outer loop: only search from the least node of a non-trivial
  // SCC of the subgraph induced by nodes at index >= s, restricted to that SCC.
  // Nodes that cannot be on a cycle are never walked, which keeps long acyclic
  // stretches linear instead of quadratic.
  for (let s = 0; s < adj.length; s++) {
    const lo = s;
    const sub: GraphLike<null, number, never> = {
      nodes: () => Array.from({ length: adj.length - lo }, (_, i) => lo + i),
      edges: () => [],
      successors: () => (v) => adj[v].filter((w) => w >= lo),
      edgeSource: (_g, e) => e,
      edgeTarget: (_g, e) => e,
      isDirected: () => true,
    };
    let best: { least: number; members: number[] } | undefined;
    for (const members of stronglyConnectedComponents(null, sub, eqNumber, hashNumber)) {
      if (members.length === 1 && !adj[members[0]].includes(members[0])) continue;
      let least = Infinity;
      for (const m of members) least = Math.min(least, m);
      if (!best || least < best.least) best = { least, members };
    }
    if (!best) break;
    blocked.clear();
    blockedMap.clear();
    circuit(best.least, best.least, new Set(best.members));
    s = best.least;
  }

  return cycles;
}

/**
 * Whether the graph is a DAG (directed, no cycles).
 *
 * Directed graphs only: throws a `TypeError` for an undirected graph.
 */
export function isDAG<G, N, E>(
  g: G,
  GL: Implicit<GraphLike<G, N, E>> = implicit(),
  eq: Implicit<Eq<N>> = implicit(),
  hash: Implicit<Hash<N>> = implicit()
): boolean {
  requireDirected(g, GL, "isDAG");
  return !hasCycles(g, GL, eq, hash);
}

// ============================================================================
// Of the package's own Graph: these give a new one
// ============================================================================

/**
 * Compute the transitive closure: an edge (u,v) exists iff v is reachable from
 * u by a path of one or more edges. In particular `u -> u` is included exactly
 * when u lies on a cycle (or has a self-loop). The closure of an undirected
 * graph is undirected, with one edge for each connected pair.
 */
export function transitiveClosure(graph: Graph): Graph {
  const nodeIds = [...adjacencyList(graph).keys()];
  const newEdges: GraphEdge[] = [];

  // One index for all the searches.
  const successors = graphLike().successors(graph);
  const closure = { ...graphLike(), successors: () => successors };
  const done = new Set<string>();
  for (const nodeId of nodeIds) {
    const reached = new Set(bfs(graph, nodeId, closure, eqString, hashString));
    // `reachable` includes the start node itself (the empty path). Keep it only
    // if a non-empty path returns to it: a directed edge p -> u from some p
    // reachable from u (p === u is a self-loop). For an undirected graph only
    // an explicit self-loop counts — walking an edge back is not a cycle.
    const onCycle = graph.edges.some((e) =>
      graph.directed ? e.to === nodeId && reached.has(e.from) : e.from === nodeId && e.to === nodeId
    );
    if (!onCycle) reached.delete(nodeId);
    for (const target of reached) {
      // An undirected edge already joins this pair.
      if (!graph.directed && done.has(target)) continue;
      newEdges.push({ from: nodeId, to: target });
    }
    done.add(nodeId);
  }

  const listed = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodes = nodeIds.map((id) => listed.get(id) ?? { id });
  return { nodes, edges: newEdges, directed: graph.directed };
}

/** Reverse all edges in a directed graph. */
export function reverseGraph(graph: Graph): Graph {
  return {
    nodes: [...graph.nodes],
    edges: graph.edges.map((e) => ({ ...e, from: e.to, to: e.from })),
    directed: graph.directed,
  };
}
