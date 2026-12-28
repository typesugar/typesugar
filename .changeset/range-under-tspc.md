---
"@typesugar/std": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

`@typesugar/std/globals`, the declarations for a ts-patched `tsc`, now has the methods of `Range` too: `(1).to(3).toArray()` was an error there (TS2339).
