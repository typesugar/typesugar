---
"@typesugar/core": minor
"@typesugar/fusion": minor
"@typesugar/transformer-core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
---

PEP-068: a library can declare its lazy `pipe` steps with `defineLazyPipe` (from `@typesugar/fusion/macros`), and typesugar compiles each `pipe` call into one loop with the library's semantics (`"remeda"` implemented). A declaration's package now comes from its `package.json` name (outside `node_modules`), not from a `packages/<name>` path segment, so a monorepo's `packages/core` is no longer taken for `@typesugar/core`. `fused()` recognises `lazy()` through the checker (renamed and namespace imports fuse; a local function called `lazy` does not). `take(n)`/`drop(n)` count like `slice` compiled or not (`take(NaN)` takes nothing, `take(2.5)` takes 2). New in `@typesugar/core`: `packageNameOfFile`, `declaredExportOf`. A package's own files importing it by its own name (Node's self-reference, or a tsconfig `paths` entry onto its source) now load its macros as project code, without approval.
