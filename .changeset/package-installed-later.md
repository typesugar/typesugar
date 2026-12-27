---
"@typesugar/transformer": patch
---

A file is expanded again when a package that it rests on, or that package's types, is installed later. With packages that no package manager's list names, as after an install by Bun, a file that was expanded in the middle of an install could keep `any` for the missing types, in the editor and in the cache, even after an edit.
