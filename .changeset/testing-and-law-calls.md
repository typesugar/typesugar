---
"@typesugar/testing": minor
"@typesugar/contracts": minor
"@typesugar/core": patch
"@typesugar/transformer": patch
---

`testCases(test, [[…], […]])` and `laws(instance, lawGenerator, options)` are call forms of `@testCases` and `@laws` that plain `tsc` accepts. They register the tests themselves, so they also run without the transformer. `tsc` checks each case against the test function's parameters, and the instance and `eq` against the law generator's.

A call that would test nothing is an error: no cases, a hole in the list, no laws, or no `describe` and `it`. The transformer also reports `testCases(cases)` and `laws(lawGenerator)`, which leave out what to test. A `testCases` test that returns `false`, a generator or a function fails.
