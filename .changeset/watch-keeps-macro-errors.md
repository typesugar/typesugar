---
"@typesugar/transformer": patch
---

`typesugar watch` reports in every rebuild what `typesugar check` would.

- An error or a warning of a macro stays in the report, and in the count of `Found N errors`, until it is fixed. It used to be printed only by the rebuild that expanded its file, so the next one could say `Found 0 errors`.
- A file is expanded again when a file it imports, directly or through re-exports, may have fixed its error or changed a type that a macro read, also with `isolatedModules`.
- With `noEmit` or `emitDeclarationOnly`, macro errors are reported. The macros didn't run before.
- With `noEmitOnError`, nothing is written while a rebuild reports an error, a macro's error included. The first rebuild without errors writes the output. An error that only the expansion resolves, or that a `// @ts-expect-error` accepts, no longer stops it.
- With `incremental` or `composite`, the first rebuild of a new `watch` expands every file, so it doesn't miss errors that an earlier process reported.
