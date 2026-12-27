---
"@typesugar/core": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

When a project has two versions of a macro package installed, each file runs the macros of the version that it imports. The version that was loaded first used to run for every file, so another order of the files could give other code. Where the version that a file imports isn't loaded, its functions stay ordinary calls; another version's macros don't stand in for them.

This holds for every macro package that an import loads, `@typesugar/std` included. The exception is `@typesugar/macros`, which has the macros of `typesugar` itself: the transformer's version always runs, and an import that leads to another version is now a warning, TS9708.

If a package of your workspace still has `@typesugar/std` 0.4.0, its files now give the error TS9707, whatever else is installed: macros of that version don't name their module. Update it to 0.5.0 or later.

`typesugar doctor` names the macro packages that have several versions, and `typesugar doctor --verbose` lists every version that is loaded, with its folder.

For macro authors, `MacroRegistry` has five new members, `loadFrom`, `copyFor`, `shareMacros`, `loadedFolders` and `filesFoundFor`, and `getLabelMacro` takes the files that the import leads to. A macro that your code registers itself, before the loader brings one with the same module and name, is kept without a conflict.
