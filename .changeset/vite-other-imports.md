---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"unplugin-typesugar": patch
---

Vite's dev server, `vite build --watch` and Rollup's watch transform a file again when an edit of another file's imports changes its output. A call of an `@opaque` type's method can take the import of its function from what another file imports; the old import was kept until the calling file itself was edited. In a watch build, so does a file, at the next rebuild, whose types come from a package that was installed or removed since. Vite's dev server sends a hot update for an edit where it loaded the page again before, if no file that imports the edited one changes its output. From Vite 6, it also transforms a file again when a file that its macros rest on is deleted.

For macro authors, `recordProjectRead("imports")` in `@typesugar/core` says that an expansion rests on which files the project has and on what they import from packages and declaration files, and on nothing else in them.
