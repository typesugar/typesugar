---
"@typesugar/core": patch
"@typesugar/effect": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

`check`, `build` and `watch` expand the macros in the source of a workspace package that the project imports (a folder linked into `node_modules`, whose `exports` name a `.ts` file). TypeScript checks that source with the project, but its macros weren't expanded, so `--strict` reported correct code there, and a labeled block used as a value was a syntax error with or without it.

What a macro reports in such a package is now part of the project's result, and `build` fails on its errors. Declarations that rest on it, also those of `emitDeclarations` and `withTypesugar`, now have the type that the macro makes instead of `any`. The method syntax of an `@opaque` type in a linked package works: the function behind a method is imported from the package entry that exports it, and it is an error when none does. `resolveLayer` finds the layers of a linked package, and an `import "typesugar/required"` there covers the files that load it, in the bundler plugins too.
