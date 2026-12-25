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

- An instance's code keeps the type that the call had (`let r = { kind: "none" } as Shape`), so `typesugar check --check=expanded` accepts the copy. It failed for a `const` before.
- An `enum` declared in the function no longer takes the place of one with the same name that an instance's method uses.
- When the function passes the instance on to another one or stores it, TS9602 says "the body needs the instance itself, or calls a method whose code can't take its place".
- `getInlineFailureHelp` is no longer exported from `@typesugar/macros`: its advice was to avoid loops and the like.
