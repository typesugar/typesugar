---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

When a project has two versions of a macro package installed, each file runs the macros of the version that it imports. The version that was loaded first used to run for every file, so another order of the files could give other code.

This is so for every macro package that is loaded by an import, `@typesugar/std` included. Only the macros of `@typesugar/macros`, which come with `typesugar` itself, are still those of the transformer. An import that leads to another version of them is now a warning, TS9708.

`typesugar doctor` names the macro packages that have several versions, and `typesugar doctor --verbose` lists every version that is loaded, with its folder.

For macro authors, `MacroRegistry` has two new methods: `loadFrom(folderOf, load)` and `copyFor(macro, files, label?)`.
