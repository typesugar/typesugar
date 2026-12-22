---
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/std": minor
---

`typesugar check --json` and `build --json` print one JSON document with each diagnostic's
position in the source as written, notes, help, explanation and fixes, described by a JSON
Schema in `@typesugar/transformer`. `typesugar fix` applies the fixes that should leave
the rest of the program as it is, checks again and takes back any that add an error,
`typesugar explain TS9001` prints an error's explanation offline, and the
editor offers the same fixes.

`check` and `build` warn when a `tsconfig.json` lists only `references`, because nothing is
checked; the exit code stays 0. An unknown `--check` value is an error; it was ignored. A
file's TS9224 warnings come before its errors.

TS9106 on a JSDoc `@derive` is reported at the type instead of the top of the file, and names
the instance to import when a package has one (`eqDate` for a `Date` field). A JSDoc
`@derive` of a name that isn't imported is now a TS9060 warning instead of TS9999.

`build` with `noEmitOnError` reports an output it can't write (TS5033) and exits 1; it
reported success. `--project=<path>` works like `--project <path>`, and `types` in a
tsconfig are found from its directory when a command runs in another one.

With TypeScript 6, `typesugar build` now matches `tsc` for a project that sets `outDir`, has
all its files in a subdirectory such as `src`, and sets no `rootDir`: it reports TS5011, exits
1, and writes to `dist/src`. It used to pass and write to `dist`. To keep that output, add
`"rootDir": "./src"` to `compilerOptions`. TypeScript 5.9 is unaffected.
