---
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/core": patch
"unplugin-typesugar": minor
---

In a project on TypeScript 7.1 or later, the project's own TypeScript checks the expanded code and writes the JavaScript and `.d.ts` files, for `typesugar check`, `build` and `watch`, for `emitDeclarations()`, and for the bundler plugin's `strict` check. Macros still run on typesugar's TypeScript 6.

There, these always make the check that `--check=expanded` makes: errors that only the source as written has are no longer hidden by rules, and errors in the expansion that the default check missed are reported. Projects on TypeScript 6 or 7.0 are checked as before. A file with no macro can now use syntax TypeScript 6 doesn't know, such as `import source`.

The expanded check also reports an import that leads nowhere when a macro removed the import from its output.
