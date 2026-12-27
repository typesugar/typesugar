---
"@typesugar/transformer": patch
---

A file's expansion is made again once a package, or its types, arrives that another installed package or the file itself imports. With packages that no package manager's list names, as after an install by Bun, a file that was expanded in the middle of an install could keep `any` for the missing types, in the editor and in the cache, even after an edit.
