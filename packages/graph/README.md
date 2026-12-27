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

## Documentation

- [Graph Algorithms guide](https://typesugar.org/guides/graph) — full reference
- [State machine verification](https://typesugar.org/guides/graph#state-machines)
- [Graphs of other libraries, and your own](https://typesugar.org/guides/graph#graphs-of-other-libraries)
