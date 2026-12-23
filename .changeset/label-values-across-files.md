---
"@typesugar/transformer": patch
---

A `const` whose value is a labeled block (`export const r = let: {…} yield: {…}`) has its type in other files, whichever file is expanded first. A bundler starts at the entry, so a file that used such a value from an import failed with "Could not infer type constructor". From the second build on, `strict: true` with the disk cache reported syntax errors in every file with a labeled block in an expression; it no longer does.
