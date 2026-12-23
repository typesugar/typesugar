---
"@typesugar/contracts": patch
"@typesugar/effect": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

A decorator that a file imports from its own project or from another package is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`. It was taken for typesugar's by its name, removed, and often reported as an error. The same goes for functions named `resolveLayer` and `layerMake`.
