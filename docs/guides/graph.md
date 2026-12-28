# Graph Algorithms

Graph algorithms and compile-time state machine verification for TypeScript, inspired by Boost.Graph. Define graphs and state machines via a concise DSL or programmatic API, then run classic algorithms (topological sort, shortest path, SCC, cycle detection) and verify state machine properties (reachability, dead ends, nondeterminism) — all with immutable data structures.

## Quick Start

```bash
npm install @typesugar/graph
```

```typescript
import { digraph, topoSort, shortestPath } from "@typesugar/graph";

const g = digraph`
  task-a -> task-b, task-c
  task-b -> task-d
  task-c -> task-d
`;

topoSort(g);
// { ok: true, order: ["task-a", "task-b", "task-c", "task-d"] }

shortestPath(g, "task-a", "task-d");
// ["task-a", "task-b", "task-d"]
```

## Setup: the Transformer

`topoSort(g)` and the other algorithms, except `transitiveClosure` and `reverseGraph`, need [typesugar's transformer](/getting-started/), which fills in how to read the graph and compare
its nodes. Without it the call compiles, and throws when it runs: `implicit() requires the typesugar transformer`.

- **To have it fail when the file is bundled or loaded instead**, make `import "typesugar/required";` the file's first import. A plain `tsc` still passes.
- **To do without the transformer**, pass the instances: `topoSort(g, graphLike(), eqString, hashString)`, the last two from `@typesugar/std`. See [Instances by Hand](#instances-by-hand).

Plain `tsc`, and an editor without [typesugar's plugin](/getting-started/editor-setup), see `unknown[]` for the `order` of `topoSort(g)`, and report code that
uses it as `string[]`. `typesugar check` and the build have the right type, `string[]`.

## Graph Construction

### DSL

The `digraph` and `graph` tagged templates parse a simple edge-list syntax:

```typescript
import { digraph, graph } from "@typesugar/graph";

// Directed graph — edges have direction
const dg = digraph`
  a -> b, c
  b -> d [ferry]
`;

// Undirected graph — edges go both ways
const ug = graph`
  a -> b
  b -> c
`;
```

Each line defines edges from a source node to one or more targets. The DSL auto-creates nodes on first reference.
Text in brackets is the edge's `label`, not a weight: set weights with `addEdge` (below).
Names can contain spaces but not brackets or another arrow (`--`, `<-`, `=>`), and
can't start or end with a separate `-`, `<` or `>`. Comments go on their own line, starting with `#`, so a name can't have a `#` after a space.

The tags parse text written in the source. For text read at run time, call `parseDigraph(text)`.

### Programmatic API

For dynamic graph construction:

```typescript
import { createDigraph, createGraph, addNode, addEdge } from "@typesugar/graph";

const g = createDigraph(
  ["a", "b", "c"],
  [
    ["a", "b"],
    ["b", "c"],
  ]
);

// Immutable — returns new graphs
const g2 = addNode(g, "d");
const g3 = addEdge(g2, "c", "d", "next", 5); // label "next", weight 5
```

`removeNode(g, id)` also drops the node's edges, and `removeEdge(g, from, to)` drops every edge between the two
(from the first to the second in a directed graph, in either direction in an undirected one).

Query the structure with `neighbors()`, `inEdges()`, `outEdges()`, `degree()`, `inDegree()`, `outDegree()` and
`adjacencyList()`.

## Algorithms

| Algorithm                     | Function                                  | Complexity       |
| ----------------------------- | ----------------------------------------- | ---------------- |
| Topological sort              | `topoSort(g)`                             | O(V + E)         |
| Whether there is a cycle      | `hasCycles(g)`                            | O(V + E)         |
| Every elementary cycle        | `detectCycles(g)`                         | exponential in V |
| BFS / DFS                     | `bfs(g, start)`, `dfs(g, start)`          | O(V + E)         |
| Reachability                  | `reachable(g, start)`, `hasPath(g, a, b)` | O(V + E)         |
| Shortest path (unweighted)    | `shortestPath(g, a, b)`                   | O(V + E)         |
| Shortest path (weighted)      | `dijkstra(g, a, b)`                       | O(V^2 + E)       |
| Shortest path (custom weight) | `dijkstraWith(g, a, b, weight)`           | O(V^2 + E)       |
| Strongly connected components | `stronglyConnectedComponents(g)`          | O(V + E)         |
| DAG check                     | `isDAG(g)`                                | O(V + E)         |
| Transitive closure            | `transitiveClosure(g)`                    | O(V \* (V + E))  |
| Reverse graph                 | `reverseGraph(g)`                         | O(V + E)         |

Edge weights must be 0 or more. `dijkstra` throws a `RangeError` if any edge has a negative or `NaN` weight, because
Dijkstra's algorithm has no right answer for them.

The exponential case for `detectCycles` is a densely connected graph. Call `hasCycles` when a yes or no is enough.

`topoSort`, `isDAG` and `detectCycles` require a directed graph: on an undirected `graph`
they throw (`topoSort requires a directed graph (got an undirected graph)`).

```typescript
import {
  digraph,
  bfs,
  dfs,
  reachable,
  hasPath,
  stronglyConnectedComponents,
} from "@typesugar/graph";

const g = digraph`
  a -> b, c
  b -> d
  c -> d
  d -> e
`;

bfs(g, "a"); // ["a", "b", "c", "d", "e"]
dfs(g, "a"); // ["a", "b", "d", "e", "c"]
[...reachable(g, "b")]; // ["b", "d", "e"]
hasPath(g, "a", "e"); // true
```

An imported algorithm can also be called as a method:

```typescript
g.hasPath("a", "e"); // compiles to hasPath(g, "a", "e")
```

The algorithms aren't tied to this package's `Graph`: they run on [graphology's graphs](#graphology) and on
[a graph type of your own](#a-graph-type-of-your-own). `transitiveClosure` and `reverseGraph` make a new `Graph`, so they
take only that.

### Weights

`dijkstra` uses the graph's own weights, where an edge without one counts as 1. `dijkstraWith` takes a function that gives each
edge's weight:

```typescript
dijkstraWith(roads, "home", "office", (road) => (road.label === "ferry" ? 30 : 1));
```

A weight can have any type with a `Monoid` (how weights add up) and an `Ord` (which is less):

```typescript
import { dijkstraWith } from "@typesugar/graph";
import { makeOrd, ordNumber, type Monoid, type Ord } from "@typesugar/std";

interface Cost {
  changes: number;
  minutes: number;
}

/** @impl */
const addCosts: Monoid<Cost> = {
  empty: () => ({ changes: 0, minutes: 0 }),
  combine: (a, b) => ({ changes: a.changes + b.changes, minutes: a.minutes + b.minutes }),
};

/** @impl */
const compareCosts: Ord<Cost> = makeOrd(
  // The fewest changes, and then the shortest.
  (a, b) => ordNumber.compare(a.changes, b.changes) || ordNumber.compare(a.minutes, b.minutes)
);

const trip = dijkstraWith(trains, "Ghent", "Prague", (train) => ({
  changes: 1,
  minutes: train.weight ?? 0,
}));
trip?.weight.minutes; // number
```

A type has one such pair. To compare in another way in one call, such as the most reliable path (multiply, take the highest),
pass them [with the other instances](#instances-by-hand).

## State Machines

Define state machines with a dedicated DSL, then verify properties and run instances:

```typescript
import { stateMachine, verify, createInstance } from "@typesugar/graph";

const order = stateMachine`
  @initial Created
  @terminal Delivered, Cancelled, Rejected

  Created  --submit-->  Pending
  Pending  --approve--> Approved
  Pending  --reject-->  Rejected
  Pending  --cancel-->  Cancelled
  Approved --ship-->    Shipped
  Shipped  --deliver--> Delivered
`;
```

### State Machine DSL

```text
@initial StateName
@terminal State1, State2
FromState --event--> ToState
```

Each transition line has exactly one target state; write one line per transition. `@terminal` may be repeated, and the
states add up. `@initial` may appear once; without it, the machine starts in the first transition's state.

Lines starting with `#` are comments. Blank lines are ignored.

### Verification

`verify()` checks a machine's structure at runtime:

```typescript
const result = verify(order);
// {
//   valid: true,
//   unreachableStates: [],
//   deadEndStates: [],      // e.g. ["Rejected"] if Rejected were not @terminal
//   trappedStates: [],
//   undeclaredStates: [],
//   nondeterministic: [],
//   cycles: []
// }
```

It checks for:

- **Unreachable states** — states not reachable from the initial state
- **Dead-end states** — states with no outgoing transitions that aren't declared terminal
- **Trapped states** — states that loop and can never reach a terminal state (only when the machine declares one)
- **Undeclared states** — `@initial` or `@terminal` names that no transition uses, usually typos
- **Nondeterminism** — same state + same event leading to different targets
- **Cycles** — cyclic paths through the state graph, which don't make a machine invalid

`reachableStates(machine)`, `deadEndStates(machine)` and `nondeterministicTransitions(machine)` run one check each. The last
lists each state and event that lead to several targets. `toGraph(machine)` gives the state graph, for
the algorithms above.

### Compile-Time Verification

When used with the typesugar transformer, `stateMachine` validates your state machine at compile time, turning the same structural issues into compile errors:

```typescript
// ❌ Compile error: Unreachable states detected: Orphan, Used
const bad = stateMachine`
  @initial A
  @terminal B, Used
  A --go--> B
  Orphan --never--> Used
`;

// ❌ Compile error: Dead-end states detected: C
const deadEnd = stateMachine`
  @initial A
  @terminal B
  A --go--> B
  A --stop--> C
`;

// ❌ Compile error: Nondeterministic transitions detected:
//    State "A" on event "go" → [B, C]
const nondet = stateMachine`
  @initial A
  @terminal B, C
  A --go--> B
  A --go--> C
`;
```

An undeclared name is a compile error too. A trapped state is a warning, because a service that runs until it fails has one on purpose; for the same reason it doesn't make `valid` false.

If `Rejected` were left out of the `order` machine's `@terminal` line, the transformer would emit:

```text
Dead-end states detected: Rejected. These states have no outgoing transitions and are
not marked as terminal. Add @terminal Rejected or add transitions from them.
```

These are compile errors, so the build fails (the CLI exits non-zero) until they are fixed.

A template can interpolate a string, or a `const` whose type is a string literal, and is still verified:

```typescript
const START = "Draft";
const post = stateMachine`
  @initial ${START}
  @terminal Published
  ${START} --publish--> Published
`;
```

When the value isn't known until run time, the transformer warns "This state machine is not verified at build time".
Call `verify()` on the machine yourself.

### Machines Built at Run Time

`parseStateMachine(text)` reads the DSL from a string, and `defineStateMachine(transitions, options)` takes objects.
Both return a definition for `verify()` and `createInstance()`:

```typescript
import { createInstance, defineStateMachine, verify } from "@typesugar/graph";

const door = defineStateMachine(
  [
    { from: "Open", event: "close", to: "Closed" },
    { from: "Closed", event: "open", to: "Open" },
  ],
  { initial: "Closed" }
);
verify(door).valid; // true
createInstance(door).transition("open").current; // "Open"
```

### Diagrams

`toMermaid(machine)` draws a machine as a [Mermaid](https://mermaid.js.org/syntax/stateDiagram.html) state diagram, which
GitHub and most documentation tools render:

```typescript
import { toMermaid } from "@typesugar/graph";

console.log(toMermaid(post));
// stateDiagram-v2
//   [*] --> Draft
//   Draft --> Published: publish
//   Published --> [*]
```

### Running Instances

```typescript
const inst = order.create();

const shipped = inst.transition("submit").transition("approve").transition("ship");

shipped.current; // "Shipped"
shipped.availableEvents(); // ["deliver"]

// Invalid transitions throw
shipped.transition("cancel"); // Error: No transition from state "Shipped" on event "cancel"
```

The code the macro emits types states and events as the definition's literal unions, so with
`strictOutput` an unknown event such as `inst.transition("nope")` is reported. Your source is
type-checked against the runtime tag, where a template's text has no type, so there they are
`string` unless you pass the unions as type arguments:

```typescript
const order = stateMachine<"Draft" | "Submitted", "submit">`
  @initial Draft
  @terminal Submitted
  Draft --submit--> Submitted
`;
order.create().transition("nope"); // ✗ type error in your editor
```

The macro checks those type arguments against the definition and reports an error if they
name a missing or extra state or event.

## Graphs of Other Libraries

An algorithm finds out how to read a graph from an instance of `GraphLike` for the graph's type. An instance is used when the
file imports it, or the module that has it.

### graphology

[graphology](https://graphology.github.io)'s graphs work once the file imports their instances. Install `graphology-types` as
well as `graphology`:

```typescript
import { UndirectedGraph } from "graphology";
import { dijkstra, shortestPath } from "@typesugar/graph";
import "@typesugar/graph/graphology";

const roads = new UndirectedGraph();
roads.mergeEdge("home", "school", { weight: 2 });
roads.mergeEdge("school", "gym", { weight: 2 });
roads.mergeEdge("home", "gym", { weight: 9 });

shortestPath(roads, "home", "gym"); // ["home", "gym"]
dijkstra(roads, "home", "gym"); // { path: ["home", "school", "gym"], weight: 4 }
```

This covers all of its classes, and classes of yours that extend them. Nodes and edges are graphology's keys, which are
strings. A weight is the edge's `weight` attribute, or 1 if it has none; one that isn't a number throws.

A `new Graph()` may have directed and undirected edges at once. Its edges decide which kind it is, and an algorithm that has to
know throws if it has both.

### A Graph Type of Your Own

Write an instance of `GraphLike<G, N, E>`, where `G` is the graph, `N` its nodes and `E` its edges:

```typescript
import { shortestPath, topoSort, type GraphLike } from "@typesugar/graph";

type Links = Map<number, number[]>;
interface Link {
  from: number;
  to: number;
}

/** @impl */
const linksGraph: GraphLike<Links, number, Link> = {
  nodes: (g) => g.keys(),
  edges: (g) => [...g].flatMap(([from, targets]) => targets.map((to) => ({ from, to }))),
  successors: (g) => (node) => g.get(node) ?? [],
  edgeSource: (_g, link) => link.from,
  edgeTarget: (_g, link) => link.to,
  isDirected: () => true,
};

const links: Links = new Map([
  [1, [2, 3]],
  [2, [4]],
  [3, [4]],
]);

topoSort(links); // { ok: true, order: [1, 2, 3, 4] }
shortestPath(links, 1, 4); // [1, 2, 4]
```

- **`nodes`** may leave out a node that an edge names, such as 4 here.
- **`successors(g)`** is called once per search, and the function it returns once per node. If the graph has no index of its
  edges, build one there.
- **`edgeSource` and `edgeTarget`** get the graph too, because an edge may be only a key.
- **`WeightedGraphLike<G, N, E, W>`** adds `edgeWeight(g, edge)`, which `dijkstra` needs. The other algorithms look
  for a `GraphLike`, so declare that as well.

Two nodes are the same when `Eq<N>` says so, and `Hash<N>` has to agree with it. For numbers and strings both are there. For
nodes that are objects, derive them: `/** @derive(Eq, Hash) */`, with `import type { Eq, Hash } from "@typesugar/std";`.

### Instances by Hand

The instances are the last parameters. Passing them works without the transformer, and picks another one for a call:

```typescript
import { dijkstra, graphLike, shortestPath, weightedGraphLike } from "@typesugar/graph";
import {
  eqNumber,
  eqString,
  hashNumber,
  hashString,
  monoidNumber,
  ordNumber,
} from "@typesugar/std";

// This package's `Graph`
shortestPath(g, "a", "d", graphLike(), eqString, hashString);
dijkstra(g, "a", "d", weightedGraphLike(), eqString, hashString, monoidNumber, ordNumber);

// The `Links` above
shortestPath(links, 1, 4, linksGraph, eqNumber, hashNumber);
```

The order is the graph's instance, `Eq<N>`, `Hash<N>`, and for the two Dijkstra functions `Monoid<W>` and `Ord<W>`.

## What Happens at Build Time

With the typesugar transformer, `stateMachine` templates get:

- **Compile-time parsing** — the DSL is parsed at compile time, not runtime
- **Compile-time verification** — structural issues are caught before your code runs
- **Inlined definitions** — the generated code contains literal state/transition arrays

Stepping through a machine (`transition`, `canTransition`) looks up those arrays when the code runs. The `digraph` and
`graph` templates are not macros: they are parsed when the code runs.

## Real-World Example: Dependency Resolution

```typescript
import { digraph, topoSort, detectCycles, reverseGraph } from "@typesugar/graph";

const deps = digraph`
  app      -> api, ui
  api      -> db, auth
  ui       -> components, styles
  auth     -> db
`;

const cycles = detectCycles(deps);
if (cycles.length > 0) {
  throw new Error(
    "Circular dependencies: " + cycles.map((c) => [...c, c[0]].join(" -> ")).join("; ")
  );
}

// Edges point from a package to its dependencies, so topoSort(deps) lists
// dependents first. Reverse the graph to get dependencies first:
const buildOrder = topoSort(reverseGraph(deps));
// { ok: true, order: ["db", "components", "styles", "auth", "ui", "api", "app"] }

// Build packages in order
if (buildOrder.ok) {
  for (const pkg of buildOrder.order) {
    console.log(`Building ${pkg}...`);
  }
}
```

This pattern works for build systems, task scheduling, course prerequisites — anything with dependency ordering.

## Future

- **Effect layer integration** — state machine as an Effect service layer
- **Object form** — `machine({ ... })`, with events typed by the current state ([PEP-046](https://github.com/typesugar/typesugar/blob/main/peps/PEP-046-zero-cost-state-machines.md))

## What's Next

- [API Reference](/reference/packages#graph)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/graph)
