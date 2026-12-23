---
"@typesugar/contracts": minor
"@typesugar/core": minor
"@typesugar/transformer": minor
---

A function's `ensures:` proves checks in the functions that call it (PEP-069 Wave 4).

- With `proveAtCompileTime`, after `const v = clamp(x, 0, 100)` the prover knows what `clamp` promises about its result. It uses the promises of functions and static methods, never of one whose check was stripped.
- An exported function with an `ensures:` gets `@contractEnsures` and `@contractStatus` tags in its `.d.ts`, so this works across packages too.
- `typesugar check --contracts-report` lists these as `callee-ensures`, with the function and whether its condition was proven or is checked.
- `typesugar watch`, the bundler plugins and the editor rebuild a file when a promise it relied on changes. A ts-patched `tsc` with `--incremental`, `composite`, `--watch` or `--build` can't, so there only functions in the same file are used.
- The disk cache is no longer reused after a change to the `contracts` settings.
