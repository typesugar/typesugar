---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/testing": patch
---

Files a macro reads are dependencies of the file that calls it. Editing a file read by `includeStr`, `includeBytes`, `includeJson`, `includeText` or comptime's `fs.readFileSync` now re-expands the call. This works in the transform cache (including the disk cache), the bundler plugin's watch list, `typesugar watch` and the editor (once the file is saved), and also when a missing file is created. Before, the old contents stayed until the calling file itself changed. Macro authors record a read with the new `ctx.addDependency(absolutePath)`.
