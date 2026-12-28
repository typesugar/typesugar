---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/fp": minor
"@typesugar/std": minor
---

A call to a function that returns a registered `Result` type is no longer rewritten where an `Option`, `Either` or `Promise` is expected.
No typesugar package registered a `Result`, so this changes nothing unless a macro package of yours called `registerResultSource`. Convert the
value where you use it instead.

These exports are gone:

- `@typesugar/macros`: `registerResultSource`, `getResultSources`, `resultSourceKey`, `registerResultAlgebra`, `getResultAlgebras`,
  `resultAlgebraKey`, and the types `ResultSource`, `ResultAlgebra` and `DeclarationRef`.
- `@typesugar/fp/macros`: `optionResultAlgebra` and `eitherResultAlgebra`.
- `@typesugar/std/macros`: `promiseResultAlgebra`.
- `@typesugar/transformer-core`: `tryReturnTypeDrivenSpecialize`, `specializeForResultAlgebra`, `rewriteResultCalls` and
  `getContextualTypeForCall`.
- `@typesugar/core`: the type `KeptImport`, and the `imports` option of `eraseTo`.
