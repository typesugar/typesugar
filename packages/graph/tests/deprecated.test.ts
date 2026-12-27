import { expect, it } from "vitest";
import { monoidNumber } from "@typesugar/std";
import * as graph from "../src/index.js";

it.each([
  ["topoSortG", graph.topoSort],
  ["hasCyclesG", graph.hasCycles],
  ["bfsG", graph.bfs],
  ["dfsG", graph.dfs],
  ["reachableG", graph.reachable],
  ["hasPathG", graph.hasPath],
  ["shortestPathG", graph.shortestPath],
  ["dijkstraWithG", graph.dijkstra],
  ["sccG", graph.stronglyConnectedComponents],
  ["numberMonoid", monoidNumber],
] as const)("%s is the function or instance that replaces it", (name, now) => {
  expect(graph[name]).toBe(now);
});
