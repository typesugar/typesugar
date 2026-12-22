---
"@typesugar/graph": minor
---

`topoSort`, `topoSortG` and `hasCyclesG` no longer report a cycle when an edge names a node that `nodes()` leaves out, as an adjacency map does for a sink. `detectCycles`, `adjacencyList` and traversals count such nodes too.

`stateMachine` verifies a template that interpolates a `const` with a literal type. When it can't read an interpolation it warns that the machine isn't verified, and it keeps the tag's type arguments. The code it emits accepts `create<S, E>()` under `strictOutput` and holds the transition table once.

`bfs`, `dfs`, `hasPath`, `shortestPath`, `topoSort`, `hasCycles` and `stronglyConnectedComponents` take O(V + E) time, where they took O(V \* E), and `dijkstra` reads each edge list once.

`toMermaid(machine)` draws a state machine as a Mermaid diagram.
