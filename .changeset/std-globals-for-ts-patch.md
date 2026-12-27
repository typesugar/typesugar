---
"@typesugar/std": minor
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/core": patch
---

`@typesugar/std` no longer declares its functions as methods of the built-in types. With an import of `isEven`, `(4).isEven()` works as before in `typesugar check`, `build`, `run`, the bundler plugins and the editor. Without the import, it is TypeScript's error TS2339, which now names the import to add, and `typesugar fix` adds it. TypeScript accepted it until now, and it threw when it ran.

**With a ts-patched `tsc`**, which checks the source before typesugar runs, add the declarations to the tsconfig: `"types": ["@typesugar/std/globals"]`. Where the import is missing, the call is then an error (TS9062) with the import to add.
