---
"@typesugar/mapper": patch
---

`nested` rules type-check: `rename` and `compute` inside `nested` were rejected by TypeScript although the macro applied them. `nested` and `collections` also accept optional and renamed fields, `collections` and `transformArrayInto` accept readonly arrays, and `ignore` accepts `as const` arrays.

`renamePaths` through an optional or nullable parent no longer throws when the parent is absent and the target accepts `undefined`: the target gets `undefined`. An optional source field maps to a target typed `T | undefined`.
