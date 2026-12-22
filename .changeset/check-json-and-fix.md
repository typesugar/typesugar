---
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/std": minor
---

`typesugar check --json` and `build --json` print one JSON document with each diagnostic's
position in the source as written, notes, help, explanation and fixes, described by a JSON
Schema in `@typesugar/transformer`. `typesugar fix` applies the fixes that need no review
and checks again, `typesugar explain TS9001` prints an error's explanation offline, and the
editor offers the same fixes.

TS9106 on a JSDoc `@derive` is reported at the type instead of the top of the file, and names
the instance to import when a package has one (`eqDate` for a `Date` field). A JSDoc
`@derive` of a name that isn't imported is now a TS9060 warning instead of TS9999.
