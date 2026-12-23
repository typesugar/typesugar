---
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

`typesugar check`, `build` and `watch`, the bundler plugin's `strict` check and `emitDeclarations()` know where the
`tsconfig.json` is, as `tsc` does. A package that imports itself by name gets the errors `tsc` reports when the
tsconfig is outside the package's folder; typesugar reported none. A wrong compiler option is reported at its line in
the tsconfig, and a tsconfig that isn't valid JSON gets every syntax error, not the first. `emitDeclarations()` finds
`types` from the tsconfig's folder, not the current one.
