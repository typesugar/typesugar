---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"unplugin-typesugar": patch
---

Vite's dev server transforms a file again when an edit of another file's imports changes its output. A call of an `@opaque` type's method can take the import of its function from what another file imports; the page kept the old import until its own file was edited.

For macro authors, `recordProjectRead("imports")` in `@typesugar/core` says that an expansion rests on which modules the project's files import, and on nothing else in them.
