/**
 * @typesugar/graph showcase: five problems a graph or a state machine solves.
 *
 * Run: typesugar run examples/showcase.ts
 */
import "@typesugar/core/required";
import { assert } from "@typesugar/testing";
import { UndirectedGraph } from "graphology";
import "@typesugar/graph/graphology";
import {
  addEdge,
  createDigraph,
  createGraph,
  detectCycles,
  dijkstra,
  reverseGraph,
  shortestPath,
  stateMachine,
  toMermaid,
  topoSort,
  type Graph,
  type GraphLike,
} from "@typesugar/graph";

// 1. Build order: which package first, and which packages form a loop?

const deps = createDigraph(
  [],
  [
    ["app", "ui"],
    ["app", "api"],
    ["ui", "core"],
    ["api", "core"],
  ]
);
const build = topoSort(reverseGraph(deps));
assert(build.ok && build.order.join(" ") === "core ui api app");

const looped = addEdge(deps, "core", "app");
assert(topoSort(looped).ok === false);
assert(
  detectCycles(looped)
    .map((c) => c.join(" -> "))
    .join("; ") === "app -> ui -> core; app -> api -> core"
);

// A type that extends `Graph`, and a copy with other edges, are graphs too.
interface Release extends Graph {
  version: string;
}
const release: Release = { ...deps, version: "1.4.0" };
assert(topoSort(release).ok);
assert(topoSort({ ...release, edges: looped.edges }).ok === false);
const isReady = <G extends Graph>(g: G) => topoSort(g).ok;
assert(isReady(release));

// 2. Cheapest route: roads run both ways, and each has a distance.

let roads = createGraph([], []);
roads = addEdge(roads, "Home", "Office", "bridge", 5);
roads = addEdge(roads, "Home", "Shop", "lane", 2);
roads = addEdge(roads, "Gym", "Office", "path", 3);
roads = addEdge(roads, "Shop", "Gym", "highway", 7);

const route = dijkstra(roads, "Home", "Gym");
assert(route !== null && route.path.join(" ") === "Home Office Gym" && route.weight === 8);

// 3. Order workflow: an unreachable or dead-end state here is a build error.

const order = stateMachine<
  "Pending" | "Paid" | "Shipped" | "Cancelled",
  "pay" | "ship" | "cancel"
>`
  @initial Pending
  @terminal Shipped, Cancelled

  Pending --pay-->    Paid
  Pending --cancel--> Cancelled
  Paid    --ship-->   Shipped
`;

const paid = order.create().transition("pay");
assert(paid.current === "Paid");
assert(paid.availableEvents().join() === "ship");
assert(paid.canTransition("cancel") === false);
assert(toMermaid(order).includes("Pending --> Paid: pay"));

// 4. A graph of another library: graphology's, with its keys as nodes and its `weight` attribute.

const paths = new UndirectedGraph();
paths.mergeEdge("Home", "School", { weight: 2 });
paths.mergeEdge("School", "Pool", { weight: 2 });
paths.mergeEdge("Home", "Pool", { weight: 9 });

assert(shortestPath(paths, "Home", "Pool")?.join(" ") === "Home Pool");
assert(dijkstra(paths, "Home", "Pool")?.path.join(" ") === "Home School Pool");

// 5. Your own structure: a knight's moves, with squares as numbers and no graph object.

interface Board {
  size: number;
}

/** @impl */
const knightMoves: GraphLike<Board, number, [number, number]> = {
  nodes: ({ size }) => Array.from({ length: size * size }, (_, i) => i),
  *edges(board) {
    for (const from of this.nodes(board)) {
      for (const to of this.successors(board)(from)) yield [from, to];
    }
  },
  successors:
    ({ size }) =>
    (square) => {
      const [row, col] = [Math.floor(square / size), square % size];
      return [-2, -1, 1, 2].flatMap((dr) =>
        [-1, 1]
          .map((side) => side * (3 - Math.abs(dr)))
          .filter((dc) => row + dr >= 0 && row + dr < size && col + dc >= 0 && col + dc < size)
          .map((dc) => (row + dr) * size + col + dc)
      );
    },
  edgeSource: (_board, [from]) => from,
  edgeTarget: (_board, [, to]) => to,
  isDirected: () => false,
};

const chess: Board = { size: 8 };
const cornerToCorner = shortestPath(chess, 0, 63);
assert(cornerToCorner !== null && cornerToCorner.length - 1 === 6);

console.log("@typesugar/graph showcase: all assertions passed!");
