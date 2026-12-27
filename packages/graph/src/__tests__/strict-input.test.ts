import { describe, it, expect } from "vitest";
import { eqString, hashString, ordNumber } from "@typesugar/std";
import {
  generic,
  addEdge,
  createDigraph,
  createGraph,
  degree,
  detectCycles,
  digraph,
  dijkstra,
  graph,
  hasCycles,
  neighbors,
  parseDigraph,
  parseStateMachine,
  removeEdge,
  transitiveClosure,
  verify,
  weightedGraphLike,
  type Graph,
} from "./on-graph.js";

function weighted(edges: [string, string, number][]): Graph {
  return edges.reduce(
    (g, [from, to, weight]) => addEdge(g, from, to, undefined, weight),
    createDigraph([], [])
  );
}

describe("weights Dijkstra's algorithm can't use", () => {
  it("throws on a negative cycle before the target", () => {
    const g = weighted([
      ["s", "a", 1],
      ["a", "b", 1],
      ["b", "a", -5],
      ["b", "t", 10],
    ]);
    expect(() => dijkstra(g, "s", "t")).toThrow(/b -> a has weight -5/);
  });

  it("throws on a negative edge beyond the target", () => {
    const g = weighted([
      ["s", "t", 5],
      ["s", "a", 6],
      ["a", "t", -10],
    ]);
    expect(() => dijkstra(g, "s", "t")).toThrow(/a -> t has weight -10/);
  });

  it("throws on a negative edge that would give a wrong answer", () => {
    const g = weighted([
      ["s", "a", 1],
      ["s", "b", 5],
      ["b", "a", -10],
      ["a", "c", 9],
      ["c", "t", 1],
    ]);
    expect(() => dijkstra(g, "s", "t")).toThrow(/b -> a has weight -10/);
  });

  it("throws on NaN, naming the edge", () => {
    expect(() => dijkstra(weighted([["s", "t", NaN]]), "s", "t")).toThrow(/s -> t.*NaN/);
  });

  it("accepts costs that combine by multiplying and compare in reverse", () => {
    const reliability = weighted([
      ["s", "a", 0.9],
      ["a", "t", 0.9],
      ["s", "t", 0.5],
    ]);
    const product = { empty: () => 1, combine: (a: number, b: number) => a * b };
    const higherFirst = { ...ordNumber, lessThan: ordNumber.greaterThan };
    const best = (g: Graph) =>
      generic.dijkstra(
        g,
        "s",
        "t",
        weightedGraphLike(),
        eqString,
        hashString,
        product,
        higherFirst
      );
    expect(best(reliability)?.path).toEqual(["s", "a", "t"]);
    expect(() => best(weighted([["s", "t", 1.5]]))).toThrow(RangeError);
  });

  it("throws on a cost that is lower only when it is added to another", () => {
    const clock = { empty: () => 0, combine: (a: number, b: number) => (a + b) % 10 };
    const g = weighted([
      ["s", "a", 7],
      ["a", "t", 5],
    ]);
    expect(() =>
      generic.dijkstra(g, "s", "t", weightedGraphLike(), eqString, hashString, clock, ordNumber)
    ).toThrow(RangeError);
  });
});

describe("undirected graphs", () => {
  const ab = createGraph([], [["a", "b"]]);

  it("removeEdge takes the nodes in either order", () => {
    expect(removeEdge(ab, "b", "a").edges).toEqual([]);
    expect(removeEdge(ab, "a", "b").edges).toEqual([]);
    expect(removeEdge(createDigraph([], [["a", "b"]]), "b", "a").edges).toHaveLength(1);
  });

  it("transitiveClosure joins each connected pair once", () => {
    expect(transitiveClosure(ab).edges).toEqual([{ from: "a", to: "b" }]);
    expect(hasCycles(transitiveClosure(ab))).toBe(false);
    const path = createGraph(
      [],
      [
        ["c", "b"],
        ["b", "a"],
      ]
    );
    const pairs = transitiveClosure(path).edges.map((e) => [e.from, e.to].sort().join(""));
    expect(pairs.sort()).toEqual(["ab", "ac", "bc"]);
  });

  it("a self-loop has both ends at its node", () => {
    const loop = createGraph([], [["a", "a"]]);
    expect(degree(loop, "a")).toBe(2);
    expect(neighbors(loop, "a")).toHaveLength(2);
  });
});

it("detectCycles lists a cycle once when edges are parallel", () => {
  const g = createDigraph(
    [],
    [
      ["a", "b"],
      ["a", "b"],
      ["b", "a"],
      ["c", "c"],
      ["c", "c"],
    ]
  );
  expect(detectCycles(g)).toEqual([["a", "b"], ["c"]]);
  const sm = parseStateMachine("Idle --start--> Run\nIdle --resume--> Run\nRun --stop--> Idle");
  expect(verify(sm).cycles).toEqual([["Idle", "Run"]]);
});

describe("verify", () => {
  const check = (text: string) => verify(parseStateMachine(text));

  it("finds states that loop without reaching a terminal state", () => {
    const r = check(`
      @initial A
      @terminal Done
      A --finish--> Done
      A --go--> B
      B --x--> C
      C --y--> B
    `);
    expect(r.trappedStates).toEqual(["B", "C"]);
    expect(r.valid).toBe(true);
  });

  it("does not call a loop trapped when it can leave, or when nothing is terminal", () => {
    const leaves = check("@terminal Done\nA --go--> B\nB --back--> A\nB --end--> Done");
    expect([leaves.trappedStates, leaves.valid]).toEqual([[], true]);
    const forever = check("On --off--> Off\nOff --on--> On");
    expect([forever.trappedStates, forever.valid]).toEqual([[], true]);
  });

  it("reports the way into a dead end as the dead end only", () => {
    const r = check("@initial A\n@terminal Done\nA --f--> Done\nA --go--> B\nB --x--> Stuck");
    expect([r.deadEndStates, r.trappedStates]).toEqual([["Stuck"], []]);
  });

  it("leaves a loop nothing reaches to unreachableStates", () => {
    const r = check("@initial A\n@terminal Done\nA --f--> Done\nB --x--> C\nC --y--> B");
    expect([r.unreachableStates, r.trappedStates]).toEqual([["B", "C"], []]);
  });

  it("does not call states trapped because a terminal name is mistyped", () => {
    const r = check("@terminal Dne\nA --go--> B\nB --x--> A");
    expect([r.undeclaredStates, r.trappedStates, r.valid]).toEqual([["Dne"], [], false]);
  });

  it("knows a state that only a transition names", () => {
    const transitions = [{ from: "A", event: "go", to: "B" }];
    const r = verify({ states: ["A"], transitions, initial: "A", terminal: ["B"] });
    expect([r.undeclaredStates, r.valid]).toEqual([[], true]);
  });

  it("checks a state that only a transition names", () => {
    const transitions = [
      { from: "A", event: "go", to: "B" },
      { from: "A", event: "again", to: "A" },
      { from: "X", event: "q", to: "A" },
    ];
    const r = verify({ states: ["A", "T"], transitions, initial: "A", terminal: ["T"] });
    expect(r.deadEndStates).toEqual(["B"]);
    expect(r.unreachableStates).toEqual(["T", "X"]);
    expect([r.trappedStates, r.valid]).toEqual([[], false]);
  });

  it("names a mistyped initial or terminal state", () => {
    const terminal = check("@terminal B, Typo\nA --go--> B");
    expect([terminal.undeclaredStates, terminal.valid]).toEqual([["Typo"], false]);
    const initial = check("@initial Typo\n@terminal B\nA --go--> B");
    expect(initial.undeclaredStates).toEqual(["Typo"]);
    expect(initial.unreachableStates).toEqual([]);
    expect(initial.valid).toBe(false);
  });
});

describe("DSL text that used to be misread", () => {
  it("rejects names that are really syntax", () => {
    expect(() => graph`a -- b`).toThrow(/a -> b/);
    expect(() => digraph`a -> b # note`).toThrow(/own line/);
    expect(() => digraph`a [x] -> b`).toThrow(/Labels follow a target/);
    expect(() => digraph`a -> ,`).toThrow(/Missing targets/);
  });

  it.each([
    "a --> b",
    "a <-> b",
    "a ->> b",
    "a <- b",
    "a => b",
    "a ---> b",
    "a - -> b",
    "a -> > b",
    "a -.-> b",
    "a - > b",
  ])("rejects the arrow in %s", (text) => {
    expect(() => parseDigraph(text)).toThrow(/Edges are written/);
  });

  it.each(["a -> b, # note", "a -> b [x], # note", "a -> # note"])(
    "rejects the comment in %s",
    (text) => {
      expect(() => parseDigraph(text)).toThrow(/own line/);
    }
  );

  it("still accepts names with spaces, dashes and #, with a label or without", () => {
    expect(digraph`C# -> task-a, my node [x y]`.edges).toEqual([
      { from: "C#", to: "task-a" },
      { from: "C#", to: "my node", label: "x y" },
    ]);
    expect(digraph`a- -> Cl-, >=5`.edges).toEqual([
      { from: "a-", to: "Cl-" },
      { from: "a-", to: ">=5" },
    ]);
  });

  it("adds up repeated @terminal lines", () => {
    const sm = parseStateMachine("@terminal B\n@terminal C\nA --go--> B\nA --x--> C");
    expect(sm.terminal).toEqual(["B", "C"]);
  });

  it.each([
    ["a second @initial", "@initial A\n@initial B\nA --go--> B"],
    ["two initial states", "@initial A, B\nA --go--> B"],
    ["an empty directive", "@initial\nA --go--> B"],
    ["a comment after @initial", "@initial A # start\nA --go--> B"],
    ["a comment after @terminal", "@terminal B # end\nA --go--> B"],
    ["an empty @terminal", "@terminal\nA --go--> B"],
    ["a comment as a target", "A --go--> #todo"],
    ["a comment in a @terminal list", "@terminal B, #end\nA --go--> B"],
    ["two targets", "A --go--> B,C"],
    ["a word that only starts like a directive", "@initially A\nA --go--> B"],
  ])("rejects %s", (_name, text) => {
    expect(() => parseStateMachine(text)).toThrow(SyntaxError);
  });
});
