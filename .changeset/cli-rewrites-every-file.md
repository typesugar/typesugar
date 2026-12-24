---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

`typesugar build` and `check` now handle these files as `watch` and the bundler plugins do, instead of reporting errors in correct code:

- A file with `F<A>` on a type parameter that only an import reaches (`tsconfig.json` often lists the entry alone).
- A file with an import below a labeled block in a template (`${let: { … } yield: { … }}`). The import of the label itself still has to come first.

`F<A>` below such a block is now rewritten too, also by `watch` and the bundler plugins, and so is `F<A>` in `.mts` and `.cts` files, by `typesugar preprocess` too. In a file without imports, `#!` and `// @ts-nocheck` stay above the import of `Kind` that typesugar adds.

`build`, `check` and `watch` report errors in a file with `F<A>` at the right line. Until now each was one line too low when typesugar added an import of `Kind` to the file. `--json` was right, and so was `--strict` except about declaration files.

`build` and `check` name a label that a file uses in expression position but doesn't import (TS9224), as the bundler plugins do. The fix that `--json` offers, and `typesugar fix` applies, adds the import after the file's last one.

`typesugar run` can load `.mts` and `.cts` files with macros, and `typesugar expand --ast` shows a labeled block in expression position as it is compiled.
