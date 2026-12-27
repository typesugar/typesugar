import { describe, it, expect } from "vitest";
import { createDigraph, createGraph } from "../src/graph.js";
import { graphLike } from "../src/typeclass.js";
import {
  topoSort,
  hasCycles,
  bfs,
  dfs,
  reachable,
  hasPath,
  shortestPath,
  stronglyConnectedComponents,
} from "../src/algorithms.js";
import type { GraphLike } from "../src/typeclass.js";
import { eqString, hashString, eqNumber, hashNumber } from "@typesugar/std";

// ============================================================================
// Test: concrete Graph instance
// ============================================================================

describe("graphLike instance", () => {
  const g = createDigraph(
    ["A", "B", "C", "D"],
    [
      ["A", "B"],
      ["B", "C"],
      ["A", "D"],
    ]
  );

  it("nodes returns string IDs", () => {
    const nodes = [...graphLike().nodes(g)].sort();
    expect(nodes).toEqual(["A", "B", "C", "D"]);
  });

  it("edges", () => {
    const edges = [...graphLike().edges(g)];
    expect(edges.length).toBe(3);
  });

  it("successors", () => {
    expect([...graphLike().successors(g)("A")].sort()).toEqual(["B", "D"]);
    expect([...graphLike().successors(g)("B")]).toEqual(["C"]);
    expect([...graphLike().successors(g)("C")]).toEqual([]);
  });

  it("edgeSource/edgeTarget", () => {
    const edge = [...graphLike().edges(g)][0];
    expect(graphLike().edgeSource(g, edge)).toBe("A");
    expect(graphLike().edgeTarget(g, edge)).toBe("B");
  });

  it("isDirected", () => {
    expect(graphLike().isDirected(g)).toBe(true);
    const ug = createGraph(["A", "B"], [["A", "B"]]);
    expect(graphLike().isDirected(ug)).toBe(false);
  });
});

// ============================================================================
// Test: custom graph type (proves the typeclass abstraction works)
// ============================================================================

describe("Generic algorithms with CUSTOM graph type", () => {
  /**
   * A simple adjacency-list graph using numbers as nodes.
   * Completely different from the built-in Graph type.
   */
  interface AdjGraph {
    adj: Map<number, number[]>;
  }

  interface NumEdge {
    src: number;
    dst: number;
  }

  const adjGraphLike: GraphLike<AdjGraph, number, NumEdge> = {
    nodes(g) {
      return g.adj.keys();
    },
    edges(g) {
      const result: NumEdge[] = [];
      for (const [src, dsts] of g.adj) {
        for (const dst of dsts) result.push({ src, dst });
      }
      return result;
    },
    successors(g) {
      return (node) => g.adj.get(node) ?? [];
    },
    edgeSource(_g, e) {
      return e.src;
    },
    edgeTarget(_g, e) {
      return e.dst;
    },
    isDirected() {
      return true;
    },
  };

  function mkGraph(adj: Record<number, number[]>): AdjGraph {
    return { adj: new Map(Object.entries(adj).map(([k, v]) => [Number(k), v])) };
  }

  it("topoSort on custom graph", () => {
    const g = mkGraph({ 1: [2], 2: [3], 3: [] });
    const result = topoSort(g, adjGraphLike, eqNumber, hashNumber);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.order.indexOf(1)).toBeLessThan(result.order.indexOf(2));
      expect(result.order.indexOf(2)).toBeLessThan(result.order.indexOf(3));
    }
  });

  it("parallel edges are no cycle when successors gives a node once", () => {
    const once: GraphLike<null, string, number> = {
      nodes: () => ["a", "b"],
      edges: () => [1, 2],
      successors: () => (n) => (n === "a" ? ["b"] : []),
      edgeSource: () => "a",
      edgeTarget: () => "b",
      isDirected: () => true,
    };
    expect(topoSort(null, once, eqString, hashString)).toEqual({ ok: true, order: ["a", "b"] });
    expect(hasCycles(null, once, eqString, hashString)).toBe(false);
  });

  it("bfs on custom graph", () => {
    const g = mkGraph({ 1: [2, 3], 2: [4], 3: [4], 4: [] });
    const order = bfs(g, 1, adjGraphLike, eqNumber, hashNumber);
    expect(order[0]).toBe(1);
    expect(order).toContain(2);
    expect(order).toContain(3);
    expect(order).toContain(4);
  });

  it("dfs on custom graph", () => {
    const g = mkGraph({ 1: [2], 2: [3], 3: [] });
    const order = dfs(g, 1, adjGraphLike, eqNumber, hashNumber);
    expect(order).toEqual([1, 2, 3]);
  });

  it("hasPath on custom graph", () => {
    const g = mkGraph({ 1: [2], 2: [3], 3: [], 4: [] });
    expect(hasPath(g, 1, 3, adjGraphLike, eqNumber, hashNumber)).toBe(true);
    expect(hasPath(g, 1, 4, adjGraphLike, eqNumber, hashNumber)).toBe(false);
  });

  it("shortestPath on custom graph", () => {
    const g = mkGraph({ 1: [2, 3], 2: [4], 3: [4], 4: [] });
    const path = shortestPath(g, 1, 4, adjGraphLike, eqNumber, hashNumber);
    expect(path).not.toBeNull();
    expect(path![0]).toBe(1);
    expect(path![path!.length - 1]).toBe(4);
    expect(path!.length).toBe(3);
  });

  it("stronglyConnectedComponents on custom graph with cycle", () => {
    const g = mkGraph({ 1: [2], 2: [3], 3: [1], 4: [] });
    const sccs = stronglyConnectedComponents(g, adjGraphLike, eqNumber, hashNumber);
    const cycleScc = sccs.find((scc) => scc.length > 1);
    expect(cycleScc).toBeDefined();
    expect(cycleScc!.sort()).toEqual([1, 2, 3]);
  });

  it("a node may be NaN, which eqNumber calls unequal to itself", () => {
    const g: AdjGraph = {
      adj: new Map([
        [1, [NaN]],
        [NaN, [1]],
        [2, [NaN]],
      ]),
    };
    expect(stronglyConnectedComponents(g, adjGraphLike, eqNumber, hashNumber)).toEqual([
      [NaN, 1],
      [2],
    ]);
    expect(shortestPath(g, 2, NaN, adjGraphLike, eqNumber, hashNumber)).toEqual([2, NaN]);
    const from2: AdjGraph = { adj: new Map([...g.adj].reverse()) };
    expect(topoSort(from2, adjGraphLike, eqNumber, hashNumber)).toEqual({
      ok: false,
      cycle: [NaN, 1, NaN],
    });
    expect(shortestPath(g, NaN, NaN, adjGraphLike, eqNumber, hashNumber)).toEqual([NaN]);

    const undirected = { ...adjGraphLike, isDirected: () => false };
    const edge = {
      adj: new Map([
        [1, [NaN]],
        [NaN, [1]],
      ]),
    };
    const oneWay = { ...undirected, edges: () => [{ src: 1, dst: NaN }] };
    expect(hasCycles(edge, oneWay, eqNumber, hashNumber)).toBe(false);
    expect(hasCycles(edge, undirected, eqNumber, hashNumber)).toBe(true);
  });

  it("hasCycles on custom graph", () => {
    const acyclic = mkGraph({ 1: [2], 2: [3], 3: [] });
    const cyclic = mkGraph({ 1: [2], 2: [1] });
    expect(hasCycles(acyclic, adjGraphLike, eqNumber, hashNumber)).toBe(false);
    expect(hasCycles(cyclic, adjGraphLike, eqNumber, hashNumber)).toBe(true);
  });
});
