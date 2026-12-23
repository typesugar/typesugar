---
"@typesugar/transformer": patch
---

`check`, `build` and `watch` expand the macros in the source of a workspace package that the project imports (a folder linked into `node_modules`, whose `exports` name a `.ts` file). TypeScript checks that source with the project, but its macros weren't expanded, so `--strict` reported correct code there, and a labeled block used as a value was a syntax error with or without it.
