---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/type-system": patch
---

Macros ask the type checker fewer questions. In a project on TypeScript 7.1 or later, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.
