---
"@typesugar/graph": minor
---

**Breaking:** input that gave a wrong answer is now rejected or counted correctly.

- `dijkstra`, `dijkstraWith` and `dijkstraWithG` throw a `RangeError` when a weight lowers a path's cost, and `dijkstra` on `NaN`. A negative cycle used to exhaust memory.
- `verify` and the `stateMachine` macro reject states that loop without reaching a terminal state (`trappedStates`) and `@initial` or `@terminal` names that no transition uses (`undeclaredStates`).
- Undirected graphs: `removeEdge` takes the two nodes in either order, `transitiveClosure` has one edge per connected pair, and a self-loop adds 2 to `degree`.
- `detectCycles` and `verify().cycles` list a cycle once when edges are parallel.
- `digraph` and `graph` reject `a -- b`, a comment after a rule, a label on the source node and a rule with no target. `stateMachine` rejects a second or empty `@initial`, and repeated `@terminal` lines add up.
- `isNondeterministic` is now `nondeterministicTransitions`, because it returns a list. `numberOrd` is gone: use `ordNumber` from `@typesugar/std`. The `stateMachine` macro no longer adds `__verified`, `__stateCount` and `__eventCount` to the machine.
