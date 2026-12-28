---
"@typesugar/core": minor
"@typesugar/macros": patch
"@typesugar/transformer-core": minor
"@typesugar/transformer": patch
---

An `@opaque` tag in a file that doesn't import typesugar is an error, TS9237, with the import as its fix. It did nothing there, without a word: in other files `Cents(1).value + 2` was `NaN`, and a method of the type threw.

`import "@typesugar/core/required"` now also brings typesugar's own tags into scope, for a package that can't depend on `typesugar`.

New for macro authors: an attribute macro with `isUseWithoutImport` says when a JSDoc tag of its name is surely meant for it, also in a file that doesn't import its package.
