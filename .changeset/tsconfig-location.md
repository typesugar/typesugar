---
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

`typesugar check`, `build` and `watch`, the bundler plugin's `strict` check and `emitDeclarations()` know where the
`tsconfig.json` is, as `tsc` does. A package that imports itself by name gets the errors `tsc` reports when the
tsconfig is outside the package's folder; typesugar reported none. A wrong compiler option is reported at its line in
the tsconfig. A tsconfig that isn't valid JSON gets every syntax error, not the first, each with its file and line.
An error that has no file is printed as `error TS…: …`, with its code.

`emitDeclarations()` finds `types` from the tsconfig's folder, not the current one. For a `composite` project without
a `rootDir`, it lays out the files as `tsc` does, starting at the tsconfig's folder.

`typesugar build` and `emitDeclarations()` leave the `.tsbuildinfo` of an `incremental` project alone. They replaced it
with an empty one, so the next `tsc` checked everything again.
