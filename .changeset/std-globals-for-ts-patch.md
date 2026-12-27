---
"@typesugar/std": minor
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/core": patch
---

`@typesugar/std` no longer declares its functions as methods of the built-in types. With an import of `isEven`, `(4).isEven()` works as before in `typesugar check`, `build`, `run`, the bundler plugins and the editor. Without the import, it is TypeScript's error TS2339. TypeScript accepted it until now, and it threw when it ran. In a program that uses std, the error names the import to add. The editor's quick fix adds it, and so does `typesugar fix` in a file that already imports from typesugar. The editor completes such a method once its function is imported.

**With a ts-patched `tsc`**, which checks the source before typesugar runs, add the declarations to the tsconfig: `"types": ["@typesugar/std/globals"]`. Where the import is missing, the call is then an error (TS9062) that says what to import.

A project that relied on std's declaration for a method that it adds to the prototype itself now declares that method itself.
