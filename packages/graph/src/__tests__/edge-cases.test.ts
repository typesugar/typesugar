import { describe, it, expect } from "vitest";
import {
  eqNumber,
  eqString,
  hashNumber,
  hashString,
  monoidNumber,
  ordNumber,
} from "@typesugar/std";
import {
  generic,
  addEdge,
  addNode,
  adjacencyList,
  bfs,
  createDigraph,
  createInstance,
  defineStateMachine,
  degree,
  detectCycles,
  dfs,
  dijkstra,
  hasCycles,
  hasPath,
  inDegree,
  neighbors,
  outDegree,
  parseStateMachine,
  removeEdge,
  reverseGraph,
  shortestPath,
  stronglyConnectedComponents,
  toGraph,
  toMermaid,
  topoSort,
  transitiveClosure,
  verify,
  weightedGraphLike,
  type Graph,
  type GraphEdge,
  type GraphLike,
} from "./on-graph.js";

/** Adjacency map keyed by source: a sink has no entry, so `nodes()` omits it. */
const adjGraphLike: GraphLike<Map<number, number[]>, number, [number, number]> = {
  nodes: (g) => g.keys(),
  edges: (g) => [...g].flatMap(([s, ts]) => ts.map((t): [number, number] => [s, t])),
  successors: (g) => (n) => g.get(n) ?? [],
  edgeSource: (_g, e) => e[0],
  edgeTarget: (_g, e) => e[1],
  isDirected: () => true,
};

describe("nodes that only an edge names", () => {
  it("topoSort and hasCycles treat a missing sink as a node", () => {
    const g = new Map([[1, [2, 3]]]);
    expect(generic.topoSort(g, adjGraphLike, eqNumber, hashNumber)).toEqual({
      ok: true,
      order: [1, 2, 3],
    });
    expect(generic.hasCycles(g, adjGraphLike, eqNumber, hashNumber)).toBe(false);
  });

  it("a cycle among them is found", () => {
    const g: Graph = {
      nodes: [],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
      directed: true,
    };
    expect(topoSort(g)).toEqual({ ok: false, cycle: ["a", "b", "a"] });
    expect(detectCycles(g)).toEqual([["a", "b"]]);
    expect(stronglyConnectedComponents(g).map((c) => c.sort())).toEqual([["a", "b"]]);
    expect(transitiveClosure(g).nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(transitiveClosure(g).edges).toHaveLength(4);
  });

  it("traversal and adjacencyList follow their edges", () => {
    const g: Graph = {
      nodes: [{ id: "a" }],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
      directed: true,
    };
    expect(bfs(g, "a")).toEqual(["a", "b", "c"]);
    expect(adjacencyList(g)).toEqual(
      new Map([
        ["a", ["b"]],
        ["b", ["c"]],
        ["c", []],
      ])
    );
  });
});

describe("cost: edges are read a fixed number of times, not once per node", () => {
  /** A chain of `n` nodes that counts how often one of its edges is read. */
  function countingChain(n: number): { g: Graph; reads: () => number } {
    let reads = 0;
    const edges: GraphEdge[] = Array.from({ length: n - 1 }, (_, i) => ({
      from: "v" + i,
      to: "v" + (i + 1),
    }));
    const counted = new Proxy(edges, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const nodes = Array.from({ length: n }, (_, i) => ({ id: "v" + i }));
    return { g: { nodes, edges: counted, directed: true }, reads: () => reads };
  }

  it.each<[string, (g: Graph) => unknown]>([
    ["bfs", (g) => bfs(g, "v0")],
    ["dfs", (g) => dfs(g, "v0")],
    ["hasPath", (g) => hasPath(g, "v0", "v199")],
    ["shortestPath", (g) => shortestPath(g, "v0", "v199")],
    ["topoSort", topoSort],
    ["hasCycles", hasCycles],
    ["stronglyConnectedComponents", stronglyConnectedComponents],
    ["dijkstra", (g) => dijkstra(g, "v0", "v199")],
  ])("%s", (_name, run) => {
    const { g, reads } = countingChain(200);
    run(g);
    expect(reads()).toBeLessThanOrEqual(2 * 199);
  });

  it("transitiveClosure reads them at most twice per node", () => {
    const { g, reads } = countingChain(50);
    transitiveClosure(g);
    expect(reads()).toBeLessThanOrEqual(2 * 50 * 49);
  });
});

it("dijkstra accepts nodes that share a hash", () => {
  const g = addEdge(addEdge(createDigraph([], []), "a", "b", undefined, 2), "b", "c", undefined, 3);
  const sameHash = { hash: () => 0 };
  const found = generic.dijkstra(
    g,
    "a",
    "c",
    weightedGraphLike(),
    eqString,
    sameHash,
    monoidNumber,
    ordNumber
  );
  expect(found).toEqual({ path: ["a", "b", "c"], weight: 5 });
  expect(hashString.hash("a")).not.toBe(hashString.hash("b"));
});

describe("parallel edges and zero weights", () => {
  it("dijkstra takes the lightest of parallel edges, and a zero weight", () => {
    const parallel = addEdge(
      addEdge(createDigraph([], []), "a", "b", "slow", 9),
      "a",
      "b",
      "fast",
      1
    );
    expect(dijkstra(parallel, "a", "b")).toEqual({ path: ["a", "b"], weight: 1 });
    const free = addEdge(createDigraph([], []), "a", "b", undefined, 0);
    expect(dijkstra(free, "a", "b")).toEqual({ path: ["a", "b"], weight: 0 });
  });

  it("neighbors, degrees and removeEdge cover every parallel edge", () => {
    const g = createDigraph(
      [],
      [
        ["a", "b"],
        ["a", "b"],
        ["b", "c"],
      ]
    );
    expect(neighbors(g, "a")).toEqual(["b", "b"]);
    expect([outDegree(g, "a"), inDegree(g, "b")]).toEqual([2, 2]);
    expect(removeEdge(g, "a", "b").edges).toEqual([{ from: "b", to: "c" }]);
  });
});

describe("a node the graph doesn't have", () => {
  const g = createDigraph(["a", "b"], [["a", "b"]]);

  it("has no neighbours and reaches only itself", () => {
    expect(neighbors(g, "z")).toEqual([]);
    expect(degree(g, "z")).toBe(0);
    expect(bfs(g, "z")).toEqual(["z"]);
    expect(hasPath(g, "z", "z")).toBe(true);
    expect(dijkstra(g, "z", "z")).toEqual({ path: ["z"], weight: 0 });
    expect(dijkstra(g, "z", "a")).toBeNull();
  });
});

it("reverseGraph keeps labels and weights", () => {
  const g = addEdge(createDigraph([], []), "a", "b", "road", 42);
  expect(reverseGraph(g).edges).toEqual([{ from: "b", to: "a", label: "road", weight: 42 }]);
});

it("addNode returns the same graph when the node exists", () => {
  const g = createDigraph(["a"], []);
  expect(addNode(g, "a")).toBe(g);
});

describe("state machine instances", () => {
  const sm = parseStateMachine("Idle --go--> A\nIdle --go--> B\nA --back--> Idle");

  it("a nondeterministic event takes the first transition declared", () => {
    expect(createInstance(sm).transition("go").current).toBe("A");
  });

  it("nondeterminism alone makes a machine invalid", () => {
    const loops = parseStateMachine("A --go--> B\nA --go--> C\nB --x--> A\nC --x--> A");
    expect(verify(loops)).toMatchObject({ valid: false, unreachableStates: [], deadEndStates: [] });
  });

  it("toGraph labels each edge with its event", () => {
    expect(toGraph(sm).edges[0]).toEqual({ from: "Idle", to: "A", label: "go" });
  });

  it("an impossible event throws an error that names the state and the event", () => {
    expect(() => createInstance(sm).transition("back")).toThrow(
      'No transition from state "Idle" on event "back"'
    );
  });
});

describe("toMermaid", () => {
  it("draws the initial state, every transition and the terminal states", () => {
    const sm = parseStateMachine(`
      @initial Draft
      @terminal Published
      Draft --submit--> Review
      Review --reject--> Draft
      Review --publish--> Published
    `);
    expect(toMermaid(sm)).toBe(
      [
        "stateDiagram-v2",
        "  [*] --> Draft",
        "  Draft --> Review: submit",
        "  Review --> Draft: reject",
        "  Review --> Published: publish",
        "  Published --> [*]",
      ].join("\n")
    );
  });

  it("gives an ID to a name Mermaid can't read, and escapes labels", () => {
    const sm = parseStateMachine(`s1 --go:now--> in-progress\nin-progress --"x";--> End`);
    expect(toMermaid(sm)).toBe(
      [
        "stateDiagram-v2",
        '  state "in-progress" as s2',
        '  state "End" as s3',
        "  [*] --> s1",
        "  s1 --> s2: go#58;now",
        "  s2 --> s3: #34;x#34;#59;",
      ].join("\n")
    );
  });

  it("keeps clear of the IDs and statements Mermaid reads anywhere", () => {
    const sm = defineStateMachine([
      { from: "root", event: "change direction TB now", to: "root_start" },
    ]);
    expect(toMermaid(sm)).toBe(
      [
        "stateDiagram-v2",
        '  state "root" as s1',
        '  state "root_start" as s2',
        "  [*] --> s1",
        "  s1 --> s2: change #100;irection TB now",
      ].join("\n")
    );
  });

  it('keeps a trailing "direction" from joining the next line', () => {
    const sm = defineStateMachine([
      { from: "Redirection", event: "change direction", to: "B" },
      { from: "TB", event: "go", to: "B" },
    ]);
    expect(toMermaid(sm)).toBe(
      [
        "stateDiagram-v2",
        '  state "Re#100;irection" as s1',
        "  [*] --> s1",
        "  s1 --> B: change #100;irection",
        "  TB --> B: go",
      ].join("\n")
    );
  });

  it("draws a state that only a transition names", () => {
    const sm = { states: ["A"], transitions: [{ from: "A", event: "go", to: "C" }], initial: "A" };
    expect(toMermaid(sm)).toContain("A --> C: go");
  });
});
