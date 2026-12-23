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
| Shortest path (custom weight) | `dijkstraWith(g, a, b, config)`           | O(V^2 + E)       |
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
reachable(g, "b"); // Set { "b", "d", "e" }
hasPath(g, "a", "e"); // true
```

With the transformer, an imported algorithm can also be called as a method:

```typescript
g.hasPath("a", "e"); // compiles to hasPath(g, "a", "e")
```

All of these delegate to generic `*G` variants internally. For custom graph types, use the `*G` functions with a `GraphLike` instance — see [GraphLike Typeclass](#graphlike-typeclass) below.

### Custom Weight Types with Monoid

`dijkstraWith` accepts any weight type with a `Monoid<W>` (for combining costs) and `Ord<W>` (for comparing them):

```typescript
import { dijkstraWith } from "@typesugar/graph";
import type { Monoid, Ord } from "@typesugar/std";

// Duration-based routing
interface Duration {
  totalMs: number;
}

const durationMonoid: Monoid<Duration> = {
  combine: (a, b) => ({ totalMs: a.totalMs + b.totalMs }),
  empty: () => ({ totalMs: 0 }),
};

const durationOrd: Ord<Duration> = {
  equals: (a, b) => a.totalMs === b.totalMs,
  notEquals: (a, b) => a.totalMs !== b.totalMs,
  // compare returns an Ordering: -1 | 0 | 1
  compare: (a, b) => (a.totalMs < b.totalMs ? -1 : a.totalMs > b.totalMs ? 1 : 0),
  lessThan: (a, b) => a.totalMs < b.totalMs,
  lessThanOrEqual: (a, b) => a.totalMs <= b.totalMs,
  greaterThan: (a, b) => a.totalMs > b.totalMs,
  greaterThanOrEqual: (a, b) => a.totalMs >= b.totalMs,
};

const result = dijkstraWith(networkGraph, "server-a", "server-b", {
  monoid: durationMonoid,
  ord: durationOrd,
  getWeight: (e) => ({ totalMs: parseInt(e.label ?? "0") }),
});
// result.weight is Duration, not number
```

This enables:

- **Multi-criteria optimization** — costs as tuples with lexicographic comparison
- **Probability paths** — combine via multiplication, find max via reversed Ord
- **Symbolic weights** — exact arithmetic without floating-point errors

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

## GraphLike Typeclass

Graph algorithms are parameterized over `GraphLike<G, N, E>` — an abstraction that lets you run the same algorithms on any graph-like structure, not just the built-in `Graph` type.

```typescript
interface GraphLike<G, N, E> {
  nodes(g: G): Iterable<N>;
  edges(g: G): Iterable<E>;
  successors(g: G, node: N): Iterable<N>;
  edgeSource(e: E): N;
  edgeTarget(e: E): N;
  isDirected(g: G): boolean;
}

interface WeightedGraphLike<G, N, E, W> extends GraphLike<G, N, E> {
  edgeWeight(e: E): W;
}
```

`G` is your graph type, `N` is the node type, `E` is the edge type. Implement these six methods and you get all the algorithms.

### Node Identity via Eq + Hash

Node identity is **not** baked into the typeclass. Instead, algorithms take `Eq<N>` and `Hash<N>` as parameters — Haskell/Scala-style. That means `N` can be `number`, `string`, or any custom struct, as long as you provide equality and hashing. The algorithms use `HashSet`/`HashMap` from `@typesugar/collections` for visited tracking and path reconstruction.

### Generic Algorithms

| Algorithm       | Generic Function                                         | Returns                               |
| --------------- | -------------------------------------------------------- | ------------------------------------- |
| Topo sort       | `topoSortG(g, GL, eq, hash)`                             | `{ok, order}` \| `{ok: false, cycle}` |
| Cycle detection | `hasCyclesG(g, GL, eq, hash)`                            | `boolean`                             |
| BFS             | `bfsG(g, start, GL, eq, hash)`                           | `N[]`                                 |
| DFS             | `dfsG(g, start, GL, eq, hash)`                           | `N[]`                                 |
| Reachability    | `reachableG(g, start, GL, eq, hash)`                     | `HashSet<N>`                          |
| Has path        | `hasPathG(g, from, to, GL, eq, hash)`                    | `boolean`                             |
| Shortest path   | `shortestPathG(g, from, to, GL, eq, hash)`               | `N[] \| null`                         |
| Dijkstra        | `dijkstraWithG(g, from, to, WGL, eq, hash, monoid, ord)` | `{path, weight} \| null`              |
| SCC             | `sccG(g, GL, eq, hash)`                                  | `N[][]`                               |

### Custom Graph Example

Here's an adjacency-list graph with numeric nodes — completely different from the built-in `Graph`:

```typescript
import { topoSortG, bfsG, shortestPathG, type GraphLike } from "@typesugar/graph";
import { eqNumber, hashNumber } from "@typesugar/std";

interface AdjGraph {
  adj: Map<number, number[]>;
}

const adjGraphLike: GraphLike<AdjGraph, number, { src: number; dst: number }> = {
  nodes(g) {
    return g.adj.keys();
  },
  edges(g) {
    const result: { src: number; dst: number }[] = [];
    for (const [src, dsts] of g.adj) {
      for (const dst of dsts) result.push({ src, dst });
    }
    return result;
  },
  successors(g, node) {
    return g.adj.get(node) ?? [];
  },
  edgeSource(e) {
    return e.src;
  },
  edgeTarget(e) {
    return e.dst;
  },
  isDirected() {
    return true;
  },
};

const g: AdjGraph = {
  adj: new Map([
    [1, [2, 3]],
    [2, [4]],
    [3, [4]],
    [4, []],
  ]),
};

const sorted = topoSortG(g, adjGraphLike, eqNumber, hashNumber);
// { ok: true, order: [1, 2, 3, 4] or similar valid topo order }

const path = shortestPathG(g, 1, 4, adjGraphLike, eqNumber, hashNumber);
// [1, 2, 4] or [1, 3, 4]
```

With the transformer, these calls report the warning "[TS9602] Auto-specialization of topoSortG
skipped — the function is imported, and only a function declared in the same file is
specialized". It is informational: the call runs unspecialized and gives the same result.

### Concrete Instances

For the built-in `Graph` type:

- `graphLike: GraphLike<Graph, string, GraphEdge>` — nodes are string IDs
- `weightedGraphLike: WeightedGraphLike<Graph, string, GraphEdge, number>` — adds `edgeWeight(e)` (defaults to 1 when missing)

`graphLike.successors` scans every edge on each call. The concrete functions (`bfs`, `topoSort`, ...) build an adjacency
list first, so prefer them to a `*G` function with `graphLike`.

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

## API Quick Reference

**GraphLike typeclass:**

- `GraphLike`, `WeightedGraphLike` — type interfaces
- `graphLike` — `GraphLike<Graph, string, GraphEdge>`
- `weightedGraphLike` — `WeightedGraphLike<Graph, string, GraphEdge, number>`

**Generic algorithms:** `topoSortG`, `hasCyclesG`, `bfsG`, `dfsG`, `reachableG`, `hasPathG`, `shortestPathG`, `dijkstraWithG`, `sccG`

## Future

- **Effect layer integration** — state machine as an Effect service layer
- **Object form** — `machine({ ... })`, with events typed by the current state ([PEP-046](https://github.com/typesugar/typesugar/blob/main/peps/PEP-046-zero-cost-state-machines.md))

## What's Next

- [API Reference](/reference/packages#graph)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/graph)
