---
"@typesugar/codec": minor
"@typesugar/collections": minor
"@typesugar/contracts": minor
"@typesugar/contracts-refined": minor
"@typesugar/core": minor
"@typesugar/derive": minor
"@typesugar/effect": minor
"@typesugar/erased": minor
"@typesugar/eslint-plugin": minor
"@typesugar/fp": minor
"@typesugar/fusion": minor
"@typesugar/graph": minor
"@typesugar/lsp-common": minor
"@typesugar/macros": minor
"@typesugar/mapper": minor
"@typesugar/math": minor
"@typesugar/parser": minor
"@typesugar/reflect": minor
"@typesugar/sql": minor
"@typesugar/std": minor
"@typesugar/strings": minor
"@typesugar/testing": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/ts-plugin": minor
"@typesugar/type-system": minor
"@typesugar/typeclass": minor
"@typesugar/units": minor
"@typesugar/validate": minor
"typesugar": minor
"unplugin-typesugar": minor
---

**Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
