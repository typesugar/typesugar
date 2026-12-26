---
"@typesugar/contracts": patch
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/type-system": patch
---

Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. In a project on TypeScript 7.1 or later, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.
