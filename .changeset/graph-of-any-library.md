---
"@typesugar/graph": minor
"@typesugar/effect": patch
---

**`topoSort`, `shortestPath`, `dijkstra` and the other algorithms run on graphs of other libraries.** `import "@typesugar/graph/graphology"` has the instances for [graphology](https://graphology.github.io)'s graphs. For a graph type of your own, write one instance of `GraphLike`; the functions with a `G` at the end of their name aren't needed any more.

- **`topoSort(g)` and the other algorithms, except `transitiveClosure` and `reverseGraph`, need typesugar's transformer now, also for this package's own `Graph`.** In a project without it the call still compiles, but its `order` is an `unknown[]`, and it throws when it runs. Set the transformer up, or pass the instances: `topoSort(g, graphLike(), eqString, hashString)`, and for `dijkstra` `weightedGraphLike(), eqString, hashString, monoidNumber, ordNumber`, all but the first from `@typesugar/std`. With `import "typesugar/required";` as a file's first import, a file built without the transformer fails when it is bundled or loaded; a plain `tsc` still passes.
- `dijkstraWith` takes a function that gives an edge's weight, and finds how weights of its type add up and compare.
- `topoSortG` and `hasCyclesG` reported a cycle that isn't there for some graphs with two edges between the same nodes.

These calls have to be changed:

| Before                                              | After                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `dijkstraWith(g, a, b, { monoid, ord, getWeight })` | `dijkstraWith(g, a, b, getWeight)`, with `/** @impl */` on the `Monoid` and the `Ord` of the type |
| `dijkstraWithG(g, a, b, GL, …)`                     | `dijkstra(g, a, b)`                                                                               |
| `reachable(g, a)` where a `Set` is needed           | `new Set(reachable(g, a))`. It gives a `HashSet`, which has `has`, `size` and iteration too       |
| `graphLike`, `weightedGraphLike`                    | `graphLike()`, `weightedGraphLike()`                                                              |
| `graphs.map(topoSort)`                              | `graphs.map((g) => topoSort(g))`: a function needs a call to get its instances                    |

The type `PathCostConfig` is gone. A `Monoid` or `Ord` for numbers that isn't the usual one (multiply, take the highest) is passed by hand after the other instances: `dijkstraWith(g, a, b, getWeight, graphLike(), eqString, hashString, product, highest)`.

`dijkstraWith` and `dijkstraWithG` throw for an edge whose weight lowers a path's cost, even if the search doesn't reach that edge, as `dijkstra` does.

An instance of `GraphLike` that you wrote has to be changed:

| Before                                                     | After                                                                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `successors(g, node)`                                      | `successors(g)`, which gives a function of the node. It is called once per search, so it can build an index. |
| `edgeSource(edge)`, `edgeTarget(edge)`, `edgeWeight(edge)` | `edgeSource(g, edge)`, `edgeTarget(g, edge)`, `edgeWeight(g, edge)`                                          |

Deprecated, and gone in 0.7.0: `topoSortG`, `hasCyclesG`, `bfsG`, `dfsG`, `reachableG`, `hasPathG`, `shortestPathG`, `dijkstraWithG`, `sccG` (write the name without the `G`, `dijkstra` and `stronglyConnectedComponents`) and `numberMonoid` (write `monoidNumber` from `@typesugar/std`).
