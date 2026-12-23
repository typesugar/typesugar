---
"@typesugar/std": minor
"@typesugar/core": minor
---

`match(value, { … })` is a retired form (TS9232, a warning at each use, and `@deprecated` in editors). It works as before. Write the chain:

```ts
match(shape, { circle: ({ r }) => r * 2, _: () => 0 });

match(shape)
  .case({ kind: "circle", r })
  .then(r * 2)
  .else(0);
```

`typesugar fix --code TS9232` rewrites a call where the chain is certain to give the same result. For the others the warning says why not, and which arm to write. A call that gives an exported declaration its type is only rewritten in the editor, because the chain keeps literal types (`1 | 2` instead of `number`).
