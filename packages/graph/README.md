# @typesugar/graph

> 📖 **Full documentation:** [Graph Algorithms guide](https://typesugar.org/guides/graph). The microsite is the canonical reference; this README is a quickstart.

Graph algorithms and compile-time state machine verification for TypeScript, inspired by Boost.Graph.

## Installation

```bash
npm install @typesugar/graph
```

## Quick Start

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

The algorithms also run on [graphology](https://graphology.github.io)'s graphs, with `import "@typesugar/graph/graphology"`, and
on a graph type of your own, with one instance of `GraphLike`.

## Setup: the Transformer

`topoSort(g)` and the other algorithms, except `transitiveClosure` and `reverseGraph`, need [typesugar's transformer](https://typesugar.org/getting-started/), which fills in how to read the graph and compare
its nodes. Without it the call compiles, and throws when it runs: `implicit() requires the typesugar transformer`.

- **To have it fail when the file is bundled or loaded instead**, make `import "typesugar/required";` the file's first import. A plain `tsc` still passes.
- **To do without the transformer**, pass the instances: `topoSort(g, graphLike(), eqString, hashString)`, the last two from `@typesugar/std`. The guide [lists them](https://typesugar.org/guides/graph#instances-by-hand).

## Documentation

- [Graph Algorithms guide](https://typesugar.org/guides/graph) — full reference
- [State machine verification](https://typesugar.org/guides/graph#state-machines)
- [Graphs of other libraries, and your own](https://typesugar.org/guides/graph#graphs-of-other-libraries)
