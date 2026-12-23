---
"@typesugar/contracts": patch
"@typesugar/core": patch
"@typesugar/effect": patch
"@typesugar/macros": patch
"@typesugar/std": patch
"@typesugar/transformer-core": patch
---

What a decorator means is decided by the file's imports. One that a file declares, or imports from its own project or from another package, is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`: it was taken for typesugar's by its name, removed, and often reported as an error. `@derive` can be renamed on import (`import { derive as d } from "typesugar"`), as other macros can. Functions of a project named `resolveLayer` and `layerMake` are no longer taken for typesugar's either.

For macro authors: `form: "decorator"` on an attribute macro says that it has no JSDoc tag. `deriveNamesOf` moved from `@typesugar/macros` to `@typesugar/core`, and takes the type checker first.
