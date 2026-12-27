/**
 * graphology's graphs, through the instances. Its own algorithms, or a search
 * written with its methods, say what the answers are.
 */
import { describe, it, expect } from "vitest";
import Graph, { DirectedGraph, MultiDirectedGraph, UndirectedGraph } from "graphology";
import { eqString, hashString, monoidNumber, ordNumber } from "@typesugar/std";
import {
  bfs,
  createDigraph,
  createGraph,
  detectCycles,
  dijkstra,
  dijkstraWith,
  hasCycles,
  hasPath,
  shortestPath,
  stronglyConnectedComponents,
  topoSort,
  graphLike,
} from "../src/index.js";
import {
  directedGraphLike,
  graphologyLike,
  graphologyWeighted,
  multiDirectedGraphLike,
  undirectedGraphLike,
  undirectedGraphWeighted,
} from "../src/graphology.js";

const strings = [eqString, hashString] as const;

let seed = 79;
const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;

describe("graphology", () => {
  it("gives what the same graph gives as our own Graph", () => {
    for (let round = 0; round < 200; round++) {
      const names = ["a", "b", "c", "d", "e"].slice(0, 1 + random(5));
      const edges = Array.from({ length: random(names.length * 2) }, (): [string, string] => [
        names[random(names.length)],
        names[random(names.length)],
      ]);
      const directed = random(2) === 0;
      const theirs = directed
        ? new MultiDirectedGraph()
        : new Graph({ type: "undirected", multi: true });
      for (const n of names) theirs.addNode(n);
      for (const [a, b] of edges) theirs.addEdge(a, b);
      const ours = directed ? createDigraph(names, edges) : createGraph(names, edges);
      const TL = graphologyLike() as ReturnType<typeof multiDirectedGraphLike>;

      expect(hasCycles(theirs, TL, ...strings)).toBe(hasCycles(ours, graphLike, ...strings));
      for (const a of names) {
        expect(new Set(bfs(theirs, a, TL, ...strings))).toEqual(
          new Set(bfs(ours, a, graphLike, ...strings))
        );
        for (const b of names) {
          expect(shortestPath(theirs, a, b, TL, ...strings)?.length).toBe(
            shortestPath(ours, a, b, graphLike, ...strings)?.length
          );
        }
      }
      if (!directed) continue;
      expect(topoSort(theirs, TL, ...strings).ok).toBe(topoSort(ours, graphLike, ...strings).ok);
      expect(detectCycles(theirs, TL, ...strings).length).toBe(
        detectCycles(ours, graphLike, ...strings).length
      );
      const parts = (c: string[][]) => c.map((x) => x.sort().join("")).sort();
      expect(parts(stronglyConnectedComponents(theirs, TL, ...strings))).toEqual(
        parts(stronglyConnectedComponents(ours, graphLike, ...strings))
      );
    }
  });

  const roads = new UndirectedGraph<{ name: string }, { weight?: number; lanes: number }>();
  for (const n of ["home", "school", "gym"]) roads.addNode(n, { name: n });
  roads.addEdge("home", "school", { weight: 2, lanes: 1 });
  roads.addEdge("school", "gym", { weight: 2, lanes: 1 });
  roads.addEdge("home", "gym", { weight: 9, lanes: 4 });

  it("weighs edges by their weight attribute, or by a function", () => {
    const sums = [...strings, monoidNumber, ordNumber] as const;
    expect(dijkstra(roads, "home", "gym", undirectedGraphWeighted(), ...sums)).toEqual({
      path: ["home", "school", "gym"],
      weight: 4,
    });
    const slow = (e: string) => 1 / roads.getEdgeAttribute(e, "lanes");
    expect(dijkstraWith(roads, "home", "gym", slow, undirectedGraphLike(), ...sums)).toEqual({
      path: ["home", "gym"],
      weight: 0.25,
    });
  });

  it("an edge without a weight counts 1, and a weight that isn't a number throws", () => {
    const g = new Graph();
    g.mergeEdge("a", "b");
    const cost = () =>
      dijkstra(g, "a", "b", graphologyWeighted(), ...strings, monoidNumber, ordNumber);
    expect(cost()).toEqual({ path: ["a", "b"], weight: 1 });
    g.setEdgeAttribute("a", "b", "weight", "3");
    expect(cost).toThrow(/isn't a number/);
  });

  it("takes the kind of a mixed graph from its edges", () => {
    const g = new Graph();
    g.mergeDirectedEdge("a", "b");
    expect(topoSort(g, graphologyLike(), ...strings)).toEqual({ ok: true, order: ["a", "b"] });
    g.mergeUndirectedEdge("b", "c");
    expect(shortestPath(g, "a", "c", graphologyLike(), ...strings)).toEqual(["a", "b", "c"]);
    expect(hasPath(g, "c", "a", graphologyLike(), ...strings)).toBe(false);
    expect(() => hasCycles(g, graphologyLike(), ...strings)).toThrow(/only directed or only/);
  });

  it("a node that isn't there has no neighbours, as in our own Graph", () => {
    const g = new DirectedGraph();
    expect(bfs(g, "x", directedGraphLike(), ...strings)).toEqual(["x"]);
  });
});
