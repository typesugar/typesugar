---
"@typesugar/transformer": minor
---

In a project whose `typescript` is version 7, `typesugar check`, `build` and `watch`, the bundler plugin and `emitDeclarations()` use that version's library files. So code and macros see the built-in types that the project's `tsc` sees, such as `Math.sumPrecise` in 7.1's `es2026`. They also accept its targets, library names and options: `"target": "es2026"` and `deduplicatePackages` were errors in the tsconfig.

`typesugar watch` now reports the errors in the tsconfig, as `check` and `build` do. It left them out.
