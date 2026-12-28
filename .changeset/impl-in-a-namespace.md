---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

An `@impl` in a namespace works, such as `export const show: Show<Point>` in `namespace Point`. Its file built without a message, and then failed to load with `SyntaxError: Identifier 'Point' has already been declared`. The file's own exported members of a namespace are now instances of the file too, for `summon`, `= implicit()`, methods, a derived `Eq` or `Clone` and operators. Before, only other files found them.
