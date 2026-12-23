---
"@typesugar/graph": minor
---

**Breaking:** input that gave a wrong answer is now rejected or counted correctly.

- `dijkstra` throws a `RangeError` if any edge has a negative or `NaN` weight. `dijkstraWith` and `dijkstraWithG` throw when the search reaches a weight that lowers a path's cost. A negative cycle used to exhaust memory.
- `verify` and the `stateMachine` macro reject `@initial` or `@terminal` names that no transition uses (`undeclaredStates`). States that loop without reaching a terminal state are listed in `trappedStates` and give a build warning. Both are new required fields of `VerificationResult`.
- Undirected graphs: `removeEdge` takes the two nodes in either order, `transitiveClosure` has one edge per connected pair, and a self-loop adds 2 to `degree`, `inDegree` and `outDegree`.
- `detectCycles` and `verify().cycles` list a cycle once when edges are parallel.
- `digraph` and `graph` reject other arrows (`a -- b`, `a --> b`, `a <- b`, `a => b`), a comment after a rule, a label on the source node and a rule with no target. A node name can therefore no longer contain `--`, `<-`, `=>` or a space followed by `#`, or start or end with a separate `-`, `<` or `>`.
- `stateMachine` rejects a second `@initial`, an empty `@initial` or `@terminal`, and a comma or a comment in a state name. Repeated `@terminal` lines add up.
- `isNondeterministic` is now `nondeterministicTransitions`, because it returns a list. `numberOrd` is gone: use `ordNumber` from `@typesugar/std`. The `stateMachine` macro no longer adds `__verified`, `__stateCount` and `__eventCount` to the machine.
- Rebuild code compiled with an earlier version: it imports a helper this version removes.
