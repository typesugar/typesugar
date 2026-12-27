---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

When a project has two versions of a macro package installed, each file runs the macros of the version that it imports. The version that was loaded first used to run for every file, so another order of the files could give other code.

This is so for every macro package that is loaded by an import, `@typesugar/std` included. The macros that come with `typesugar` itself are still those of the transformer.

For macro authors, `MacroRegistry` has two new methods: `loadFrom(folderOf, load)` and `copyFor(macro, files, label?)`.
