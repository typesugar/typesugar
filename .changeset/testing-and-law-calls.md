---
"@typesugar/testing": minor
"@typesugar/contracts": minor
"@typesugar/core": patch
"@typesugar/transformer": patch
---

`testCases(test, [[…], […]])` and `laws(instance, lawGenerator, options)` are call forms of `@testCases` and `@laws` that plain `tsc` accepts. They register the tests themselves, so they also run without the transformer. `tsc` checks each case against the test function's parameters, and the instance and `eq` against the law generator's.
