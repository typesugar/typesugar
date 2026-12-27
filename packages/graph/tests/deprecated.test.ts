import { describe, it, expect } from "vitest";
import { eqNumber, hashNumber, monoidNumber, ordNumber } from "@typesugar/std";
import * as graph from "../src/index.js";

describe("names from before PEP-079", () => {
  it("are the new functions", () => {
    const line: graph.WeightedGraphLike<number, number, number, number> = {
      nodes: (n) => Array.from({ length: n }, (_, i) => i),
      edges: (n) => Array.from({ length: n - 1 }, (_, i) => i),
      successors: (n) => (i) => (i + 1 < n ? [i + 1] : []),
      edgeSource: (_n, e) => e,
      edgeTarget: (_n, e) => e + 1,
      edgeWeight: () => 2,
      isDirected: () => true,
    };
    const by = [line, eqNumber, hashNumber] as const;
    expect(graph.topoSortG(3, ...by)).toEqual({ ok: true, order: [0, 1, 2] });
    expect(graph.hasCyclesG(3, ...by)).toBe(false);
    expect(graph.bfsG(3, 1, ...by)).toEqual([1, 2]);
    expect(graph.dfsG(3, 1, ...by)).toEqual([1, 2]);
    expect(graph.reachableG(3, 1, ...by).size).toBe(2);
    expect(graph.hasPathG(3, 2, 0, ...by)).toBe(false);
    expect(graph.shortestPathG(3, 0, 2, ...by)).toEqual([0, 1, 2]);
    expect(graph.sccG(3, ...by).length).toBe(3);
    expect(graph.numberMonoid).toBe(monoidNumber);
    expect(graph.dijkstraWithG(3, 0, 2, ...by, monoidNumber, ordNumber)).toEqual({
      path: [0, 1, 2],
      weight: 4,
    });
  });
});
