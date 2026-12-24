---
"@typesugar/core": patch
"@typesugar/contracts": patch
"@typesugar/fusion": patch
"@typesugar/macros": patch
"@typesugar/mapper": patch
"@typesugar/std": patch
"@typesugar/testing": patch
"@typesugar/transformer-core": patch
"@typesugar/type-system": patch
"@typesugar/validate": patch
---

Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, are a mapped type's keys known) through functions in `@typesugar/core`. Output is unchanged.
