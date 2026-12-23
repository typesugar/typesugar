---
"@typesugar/transformer": patch
---

The value of a labeled block in an expression (`export const r = let: {…} yield: {…}`) has its type in other files, whichever file is expanded first. A bundler starts at the entry, so a file that used such a value from an import failed with "Could not infer type constructor". `strict: true` with the disk cache no longer reports syntax errors in a file with such a block from the second build on.
