/**
 * Compares the algorithms with brute-force answers on small random graphs:
 * directed and undirected, with self-loops, parallel edges, isolated nodes and
 * no nodes at all. Distances come from Floyd-Warshall, cycles from exhaustive
 * search. The generator is seeded, so a failure repeats.
 */
import { it, expect } from "vitest";
import {
  bfs,
  detectCycles,
  dfs,
  dijkstra,
  hasCycles,
  hasPath,
  isDAG,
  reachable,
  shortestPath,
  stronglyConnectedComponents,
  topoSort,
  transitiveClosure,
  type Graph,
} from "./on-graph.js";
import type { GraphEdge } from "../types.js";

const GRAPHS = 400;
const NAMES = ["a", "b", "c", "d", "e", "f"];

let seed = 20261222;
/** Park-Miller: an integer in [0, n). */
function random(n: number): number {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
}

function randomGraph(): Graph {
  const ids = NAMES.slice(0, random(NAMES.length + 1));
  const count = ids.length === 0 ? 0 : random(ids.length * 2 + 1);
  return {
    nodes: ids.map((id) => ({ id })),
    edges: Array.from({ length: count }, () => ({
      from: ids[random(ids.length)],
      to: ids[random(ids.length)],
      weight: random(6),
    })),
    directed: random(2) === 0,
  };
}

interface Step {
  from: string;
  to: string;
  weight: number;
}

/** Every edge as the directed steps it allows. */
function stepsOf(g: Graph): Step[] {
  return g.edges.flatMap(({ from, to, weight = 1 }) =>
    g.directed
      ? [{ from, to, weight }]
      : [
          { from, to, weight },
          { from: to, to: from, weight },
        ]
  );
}

function distances(ids: string[], steps: Step[]): (a: string, b: string) => number {
  const d = new Map<string, number>();
  const get = (a: string, b: string) => d.get(a + b) ?? Infinity;
  for (const id of ids) d.set(id + id, 0);
  for (const s of steps) d.set(s.from + s.to, Math.min(get(s.from, s.to), s.weight));
  for (const via of ids)
    for (const a of ids)
      for (const b of ids) d.set(a + b, Math.min(get(a, b), get(a, via) + get(via, b)));
  return get;
}

/** Each elementary cycle once, starting from its least node. */
function cyclesOf(ids: string[], steps: Step[]): string[] {
  const found = new Set<string>();
  const walk = (start: string, path: string[]): void => {
    for (const s of steps) {
      if (s.from !== path[path.length - 1]) continue;
      if (s.to === start) found.add(path.join(""));
      else if (s.to > start && !path.includes(s.to)) walk(start, [...path, s.to]);
    }
  };
  for (const id of ids) walk(id, [id]);
  return [...found].sort();
}

const rotated = (cycle: string[]): string => {
  const i = cycle.indexOf([...cycle].sort()[0]);
  return [...cycle.slice(i), ...cycle.slice(0, i)].join("");
};

function check(g: Graph): void {
  const ids = g.nodes.map((n) => n.id);
  const steps = stepsOf(g);
  const weight = distances(ids, steps);
  const hops = distances(
    ids,
    steps.map((s) => ({ ...s, weight: 1 }))
  );
  /** The cheapest weight of walking `path`; Infinity if a step isn't an edge. */
  const walkCost = (path: string[], unit: boolean): number =>
    path
      .slice(1)
      .reduce(
        (sum, to, i) =>
          sum +
          Math.min(
            ...steps
              .filter((s) => s.from === path[i] && s.to === to)
              .map((s) => (unit ? 1 : s.weight))
          ),
        0
      );

  for (const a of ids) {
    const reached = ids.filter((b) => hops(a, b) < Infinity);
    const visited = bfs(g, a);
    expect([...visited].sort()).toEqual(reached);
    expect(visited.map((b) => hops(a, b))).toEqual(visited.map((b) => hops(a, b)).sort());

    const preorder: string[] = [];
    const visit = (v: string): void => {
      preorder.push(v);
      for (const s of steps) if (s.from === v && !preorder.includes(s.to)) visit(s.to);
    };
    visit(a);
    expect(dfs(g, a)).toEqual(preorder);
    expect(reachable(g, a)).toEqual(new Set(reached));

    for (const b of ids) {
      expect(hasPath(g, a, b)).toBe(hops(a, b) < Infinity);
      const path = shortestPath(g, a, b);
      const cheapest = dijkstra(g, a, b);
      if (hops(a, b) === Infinity) {
        expect(path).toBeNull();
        expect(cheapest).toBeNull();
        continue;
      }
      expect([path![0], path!.at(-1)]).toEqual([a, b]);
      expect(walkCost(path!, true)).toBe(hops(a, b));
      expect(path!.length - 1).toBe(hops(a, b));
      expect([cheapest!.path[0], cheapest!.path.at(-1)]).toEqual([a, b]);
      expect(cheapest!.weight).toBe(weight(a, b));
      expect(walkCost(cheapest!.path, false)).toBe(weight(a, b));
    }
  }

  const component = (a: string): string =>
    ids.filter((b) => hops(a, b) < Infinity && hops(b, a) < Infinity).join("");
  const components = [...new Set(ids.map(component))].sort();
  expect(
    stronglyConnectedComponents(g)
      .map((c) => [...c].sort().join(""))
      .sort()
  ).toEqual(components);

  if (!g.directed) {
    const pairs = ids.flatMap((a, i) =>
      ids
        .slice(i)
        .filter((b) =>
          a === b ? steps.some((s) => s.from === a && s.to === a) : hops(a, b) < Infinity
        )
        .map((b) => a + b)
    );
    const closure = transitiveClosure(g).edges.map((e) => [e.from, e.to].sort().join(""));
    expect(closure.sort()).toEqual(pairs.sort());
    // An edge is on a cycle if its ends are still connected without it.
    const onCycle = (e: GraphEdge, i: number) =>
      distances(ids, stepsOf({ ...g, edges: g.edges.filter((_, j) => j !== i) }))(e.from, e.to) <
      Infinity;
    expect(hasCycles(g)).toBe(g.edges.some(onCycle));
    return;
  }

  const cycles = cyclesOf(ids, steps);
  expect(hasCycles(g)).toBe(cycles.length > 0);
  expect(isDAG(g)).toBe(cycles.length === 0);
  expect(detectCycles(g).map(rotated).sort()).toEqual(cycles);

  const sorted = topoSort(g);
  expect(sorted.ok).toBe(cycles.length === 0);
  if (sorted.ok) {
    expect([...sorted.order].sort()).toEqual(ids);
    for (const s of steps)
      expect(sorted.order.indexOf(s.from)).toBeLessThan(sorted.order.indexOf(s.to));
  } else {
    expect(sorted.cycle.length).toBeGreaterThan(1);
    expect(sorted.cycle[0]).toBe(sorted.cycle.at(-1));
    expect(walkCost(sorted.cycle, true)).toBeLessThan(Infinity);
  }

  expect(
    transitiveClosure(g)
      .edges.map((e) => e.from + e.to)
      .sort()
  ).toEqual(
    ids
      .flatMap((a) =>
        ids
          .filter((b) => steps.some((s) => s.from === a && hops(s.to, b) < Infinity))
          .map((b) => a + b)
      )
      .sort()
  );
}

it(`agrees with brute force on ${GRAPHS} random graphs`, () => {
  for (let i = 0; i < GRAPHS; i++) {
    const g = randomGraph();
    try {
      check(g);
    } catch (e) {
      const edges = g.edges.map((x) => `${x.from}-${x.to}:${x.weight}`).join(" ");
      const where = `${g.directed ? "directed" : "undirected"} ${g.nodes.map((n) => n.id).join("")}`;
      throw new Error(`${where} | ${edges}\n${(e as Error).message}`);
    }
  }
});
