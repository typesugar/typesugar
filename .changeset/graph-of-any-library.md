---
"@typesugar/graph": minor
"@typesugar/effect": patch
---

**`topoSort`, `shortestPath`, `dijkstra` and the other algorithms run on graphs of other libraries.** `import "@typesugar/graph/graphology"` has the instances for [graphology](https://graphology.github.io)'s graphs. For a graph type of your own, write one instance of `GraphLike`; the functions with a `G` at the end of their name aren't needed any more.

- `dijkstraWith` takes a function that gives an edge's weight, and finds how weights of its type add up and compare.
- `topoSortG` and `hasCyclesG` reported a cycle that isn't there for some graphs with two edges between the same nodes.

These calls have to be changed:

| Before                                              | After                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `dijkstraWith(g, a, b, { monoid, ord, getWeight })` | `dijkstraWith(g, a, b, getWeight)`, with `/** @impl */` on the `Monoid` and the `Ord` of the type |
| `dijkstraWithG(g, a, b, GL, …)`                     | `dijkstra(g, a, b)`                                                                               |
| `reachable(g, a)` where a `Set` is needed           | `new Set(reachable(g, a))`. It gives a `HashSet`, which has `has`, `size` and iteration too       |

An instance of `GraphLike` that you wrote has to be changed:

| Before                                                     | After                                                                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `successors(g, node)`                                      | `successors(g)`, which gives a function of the node. It is called once per search, so it can build an index. |
| `edgeSource(edge)`, `edgeTarget(edge)`, `edgeWeight(edge)` | `edgeSource(g, edge)`, `edgeTarget(g, edge)`, `edgeWeight(g, edge)`                                          |

Deprecated, and gone in 0.7.0: `topoSortG`, `hasCyclesG`, `bfsG`, `dfsG`, `reachableG`, `hasPathG`, `shortestPathG`, `dijkstraWithG`, `sccG` (write the name without the `G`, `dijkstra` and `stronglyConnectedComponents`) and `numberMonoid` (write `monoidNumber` from `@typesugar/std`).
