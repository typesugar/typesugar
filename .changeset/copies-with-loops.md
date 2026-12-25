---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

A call that passes a known instance is now specialized whatever statements the function has: loops, `try`, `throw`, `let`, `switch` and any number of `return`s. Before, TS9602 said that it was skipped, "loop" or "try/catch".

```typescript
function find<A>(items: A[], target: A, E: Eq<A>): A | undefined {
  for (const item of items) if (E.equals(item, target)) return item;
  return undefined;
}
find(ids, 7, eqId); // the copy compares with `item === target`
```

- A variable that is initialized with an instance's code keeps its type in the copy (`let r = { kind: "none" } as Shape`), so `typesugar check --check=expanded` accepts it. It failed for a `const` before.
- When the function passes the instance on to another one or stores it, TS9602 says "the body needs the instance itself, not only its methods' code".
- `getInlineFailureHelp` is no longer exported from `@typesugar/macros`: its advice was to avoid loops and the like.
