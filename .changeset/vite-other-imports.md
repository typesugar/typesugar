---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"unplugin-typesugar": patch
---

Vite's dev server, `vite build --watch` and Rollup's watch transform a file again when an edit of another file's imports changes its output. A call of an `@opaque` type's method can take the import of its function from what another file imports; the old import was kept until the calling file itself was edited.

For macro authors, `recordProjectRead("imports")` in `@typesugar/core` says that an expansion rests on which modules the project's files import, and on nothing else in them.
