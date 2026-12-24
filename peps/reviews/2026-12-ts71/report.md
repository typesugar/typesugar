# TypeScript 7.1 and typesugar: test results

Evidence for [PEP-071](../../PEP-071-typescript-7.md). Tested 22 and 23 December 2026 on `main` at `c0b096dc`, with TypeScript 7.1.2, 6.0.3
and 5.9.3, Node 22.23.2, macOS on Apple silicon. Node 26.13.0 was used where a line names it. The engine ran on 5.9.3, the version in this repository, unless a line says 6.0.3.

Words used here: **program A** is the program macros query, over the source; **program B** is the program over the text the macros
produced (the expanded text). The **check corpus** is `packages/transformer/tests/fixtures/check-corpus/cases`: 21 errors, marked in
place, across the macro constructs. The **dry-run examples** are the six projects in `examples/dry-runs`. The **eight rules** are what `check --strict` does to
program B's errors before it reports them, such as mapping each to the source.

## Running the prototypes

They are throwaway scripts in [`repros/`](repros/). Build the repository, then run `npm i` in `repros/`.

| Script            | What it does                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `b-hook.cjs`      | Runs typesugar's own CLI with program B on 7.1: `B_ENGINE=ts7 node --require ./b-hook.cjs <repo>/packages/transformer/dist/cli.js check --strict --project <tsconfig>`. `B_ENGINE=ts6` leaves program B as it is; `B_ENGINE=lsp` takes the errors from 7.1's language server; `B_CHECK=6` lets 7.1 only read `tsconfig.json`, as in Wave 1; `B_ENGINE_TS=ts6` puts the engine on 6.0.3; `B_JS=<dir>` writes the JavaScript. |
| `same.mjs`        | Compares the output of two `check` runs error by error: `node same.mjs <5.9 log> <7.1 log>`                                                                                                                                                                                                                                                                                                                                 |
| `maps.mjs`        | Compares source maps when 7.1 and 5.9 write the JavaScript: `node maps.mjs <repo> <tsconfig>`                                                                                                                                                                                                                                                                                                                               |
| `dts.sh`          | Compares the `.d.ts` files with today's: `./dts.sh <repo> <tsconfig> <name>`                                                                                                                                                                                                                                                                                                                                                |
| `watch-cycle.mjs` | CPU to expand and check again after an edit: `node watch-cycle.mjs <repo> <ts6\|ts7> <tsconfig> [edits]`                                                                                                                                                                                                                                                                                                                    |
| `typing.mjs`      | Cuts lines in the middle and compares the editor's errors with `check`'s: `node typing.mjs <repo> <project> <file> <name>`                                                                                                                                                                                                                                                                                                  |
| `macro-ts.cjs`    | Gives macro packages the engine's TypeScript, loaded with `node --require`                                                                                                                                                                                                                                                                                                                                                  |
| `install/`        | `pack.sh <repo> <out>` packs every package with its own TypeScript 6; `project.sh <npm\|pnpm\|yarn> <out>` installs and builds a project on 7.1.2 with them; `editor6.mjs <project>` tries the tsserver plugin there                                                                                                                                                                                                        |
| `ts-proxy.mjs`    | A language server that puts typesugar's expansion in front of `tsc --lsp`                                                                                                                                                                                                                                                                                                                                                   |
| `editor.mjs`      | Sends editor requests through the proxy: `node editor.mjs <repo>`                                                                                                                                                                                                                                                                                                                                                           |
| `extensions.sh`   | Which file extensions a content mapper may claim                                                                                                                                                                                                                                                                                                                                                                            |
| `engine-mapper/`  | A content mapper that runs the real engine for `.sts` files                                                                                                                                                                                                                                                                                                                                                                 |
| `macros.mjs`      | Three macros rewritten to run on both APIs: `node macros.mjs <ts6\|ts7-single\|ts7-batch\|ts7-wasm-single\|ts7-wasm-batch> <sites ÷ 4>`                                                                                                                                                                                                                                                                                     |
| `wasm-check.mjs`  | A full check of one project on one engine, with CPU and memory: `node wasm-check.mjs <ts6\|native\|wasm> <tsconfig>`                                                                                                                                                                                                                                                                                                        |
| `typed-wasm/`     | A macro package that types a `.wasm` file's exports, one correct project and three wrong files: `typed-wasm/run.sh <repo>`. `compare-dts.mjs <x_bg.wasm>` compares its reader with wasm-bindgen's declarations                                                                                                                                                                                                              |
| `after.ts`        | The hand-written code that the proposed `using` step and an erasable companion would expand to: `node after.ts` on Node 26                                                                                                                                                                                                                                                                                                  |

## Program B on 7.1

**Same results as today.** With only program B's `ts.createProgram` replaced by a 7.1 snapshot over the expanded text:

| Input                                                             | B on 5.9.3 (today's `check --strict`) | B on 7.1.2                                           |
| ----------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| Check corpus                                                      | 22 errors                             | the same 22, same text; one position differs         |
| `fp-domain`                                                       | 1 error, TS18047 at 336:39            | the same                                             |
| The other five dry-run examples                                   | no errors                             | no errors                                            |
| 33 examples from the docs                                         | 20 errors                             | the same                                             |
| remeda port: stage 1, stage 2, experiments                        | 52, 70 and 2 errors                   | the same                                             |
| neverthrow port: its example consumer                             | 25 errors                             | the same; one message lists a union in another order |
| dinero port: its operators demo                                   | no errors                             | no errors                                            |
| A `.tsx` project with four planted errors                         | 4 errors, at the marked places        | the same                                             |
| A project with `@ts-ignore`, `@ts-expect-error` and `@ts-nocheck` | 2 errors                              | the same                                             |
| Ten typesugar packages (`std`, `fp`, `effect`, `sql` and others)  | no errors                             | no errors                                            |

- **The corpus position that differs** is "`util` is declared but its value is never read": 7.1 reports it on the name, 5.9 on the whole import. Plain `tsc` differs the same way.
- **The corpus itself** has one marked error that both miss (`opaque-violations` 12:39) and two extra ones in `match-switch`. Those are known gaps in the expanded check.
- **The ports' errors aren't new.** remeda's come from its fused pipes. neverthrow's come from `match` instances that the current typesugar doesn't find.
- **The packages say little about macros:** each has 0 to 18 files that macros change.
- **One defect in today's typesugar turned up.** With `sql`'s `tsconfig.json` outside the package's folder, 7.1 reports 15 errors that `typesugar check` misses. The package imports itself by name. `tsc` 5.9, 6.0 and 7.1 resolve that import to `dist`, and
  typesugar resolves it to `src`, because it reads `tsconfig.json` as plain JSON and so never sets TypeScript's internal `configFile` option. With the file in its usual place there is no difference.
- **With the engine on 6.0.3**, the corpus, four of the dry-run examples and eight of the other projects give the same errors again.

**Same programs.** 7.1 wrote the JavaScript for all six dry-run examples from the expanded text. Run, they print the same output as today's build, except for the build timestamps that `comptime` writes in four of
them. remeda's own behaviour check passes on it too: all 18 scenarios match remeda's runtime `pipe`, with 16 of the 18 calls compiled.

**`.d.ts` files.** 542 of 545 files are identical to today's: the ten packages, the 60-file copy, the `.tsx` project, and remeda's stage 2 with its sources (where 7.1, like 6.0, needs `rootDir` to be set). The other three are in `fp`, and differ as plain
`tsc` 7.1 differs from 6.0: the order of members that come from a spread, and `typeof constant` as the type of an alias. Errors found while writing them match too: with `isolatedDeclarations` on, all 432 in `std` and all 29 in `effect`. `fp`'s differ (321 and 313) as plain `tsc` 7.1 and 6.0 differ on its source.

This needs a text that keeps `@opaque` types. The text that is checked today has `Option<A>` as `A | null`, and `.d.ts` files written from it lose all of `Option`'s methods. Today's build writes them from a second text, and so does the prototype, in
a snapshot of its own (0.01 to 0.19 s of elapsed time). [PEP-060](../../PEP-060-architecture-for-1.0.md) item 3 W2 stops changing the checked text, so the second one can then go.

**Source maps.** The map 7.1 writes leads to the expanded text. Joined with typesugar's own map, by the function today's build uses, it leads to the source. On `rest-api`, 918 of 932 names map to the same
position as today (446 to the same name, 435 to other text, such as the macro call that made it, and 37 to nothing). The other 14 are constructor parameters declared `public` or `readonly`, which 7.1's own maps leave out. On remeda, all 557 match.
A stack trace through a `match` names the right line for all five frames.

**Directives.** The printer can move a `@ts-ignore` comment, and 7.1 would then apply it to the wrong line. So the prototype turns those comments off in the text, and the eight rules apply them where they were written. The
same words inside strings, templates, regular expressions and JSX text stay as they are.

**Newer options work; newer syntax doesn't.** TypeScript 6.0.3 rejects `"target": "es2026"`. In the prototype 7.1 reads `tsconfig.json`, the engine gets the nearest target it knows, and macros use 7.1's own library
files. Methods new in ES2026 then type-check, and a target that doesn't exist is still an error. Each library file has to be listed for the engine: they refer to each other by names that it doesn't know, and it skips those
without a word. Giving six projects 7.1's library files changed none of their errors. This works whether 7.1 or 6.0.3 then does the checking. `import source mod from "./x.wasm"` still fails, because TypeScript 6 has to parse the file.

**Not in the prototype:** options that the command line adds, because 7.1 reads `tsconfig.json` from the disk.

**An edit.** 7.1's API has no builder program, but a snapshot (7.1's fixed view of the files and the program over them) can be updated with one changed file. On 60 expanded files, CPU seconds, median (range) of six edits:

| Step                   | Bundler plugin's incremental check, on 5.9 | 7.1              |
| ---------------------- | ------------------------------------------ | ---------------- |
| Expand the edited file | 0.48 (0.45-0.69)                           | 0.54 (0.42-0.59) |
| Check                  | 0.44 (0.39-0.47)                           | 0.16 (0.12-0.22) |
| Both                   | 0.93 (0.85-1.15)                           | 0.69 (0.55-0.78) |

The 7.1 column leaves out the eight rules. Only the edited file is sent. `update` needs `openProjects` again: without it, 7.1 returns the old program and says nothing. `typesugar watch` with the expanded check wasn't measured: its code expands every file again after each edit, so it should cost more than either column.

**Cost.** CPU seconds, node plus the `tsc` process: median (range) of 3 or 4 interleaved runs, except that the first column of the last four rows was measured after the other two. The machine was shared, at a load average of 112 to 198.

| Project                                 | `check` (source, today's default) | `check --strict`, B on 5.9 | `check --strict`, B on 7.1 | of which `tsc` 7.1 |
| --------------------------------------- | --------------------------------- | -------------------------- | -------------------------- | ------------------ |
| remeda port, stage 2                    | 7.63 (7.03-7.82)                  | 10.25 (10.06-10.48)        | 6.86 (6.74-7.83)           | 0.53               |
| neverthrow port                         | 4.71 (4.51-4.97)                  | 4.94 (4.76-5.22)           | 4.39 (4.19-4.54)           | 0.24               |
| `std`                                   | 6.68 (6.30-7.14)                  | 9.57 (8.95-9.93)           | 6.55 (6.49-6.83)           | 0.36               |
| `fp`                                    | 9.39 (8.90-9.77)                  | 10.67 (10.53-11.12)        | 8.39 (8.09-8.62)           | 0.49               |
| 33 examples from the docs               | 7.55 (7.32-7.91)                  | 7.72 (7.69-7.77)           | 7.70 (6.72-7.83)           | 0.61               |
| `fp-domain`                             | 2.81 (2.69-3.39)                  | 3.62 (3.60-3.74)           | 3.34 (3.31-3.44)           | 0.22               |
| `rest-api`                              | 2.72 (2.64-2.76)                  | 3.87 (2.97-3.91)           | 3.12 (2.85-3.58)           | 0.20               |
| Check corpus                            | not run                           | 3.87 (3.34-3.98)           | 3.86 (3.22-3.99)           | 0.18               |
| 60 files, 20,000 lines (example copies) | 15.42 (13.68-18.86)               | 17.94 (16.60-22.56)        | 15.03 (14.83-15.25)        | 0.76               |

So B on 7.1 costs 0-33% less than on 5.9. Against today's default `check` it costs from 11% less to 2% more on the projects in the first five rows, 3% less on the 60 files, and 15-19% more on the two small examples. In one profile of the
60-file run with B on 7.1, about 60% of the time was TypeScript 6 or 5.9 running in JavaScript for program A, 16% typesugar, 13% Node and 10% garbage collection. So moving program A
to 7.1 as well could cut CPU by at most about 2.5 times.

## Content mappers

**They can't claim TypeScript's own extensions.** `.ts`, `.tsx`, `.mts`, `.d.ts`, `.sugar.ts` and `.sugar.tsx` are all TS18066, "cannot be
registered because it ends in a built-in extension", and the mapper never starts. `.sts`, `.stsx`, `.ts.sugar` and `.tsugar` work.

With an extension of its own, such as `.sts`:

| Question                                | Result                                                                                                                                                                                                               |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Imports                                 | Must name the extension: `./lib.sts`. `./lib` and `./lib.js` don't resolve.                                                                                                                                          |
| JavaScript output                       | None for mapped files. `.d.ts` is written.                                                                                                                                                                           |
| Can the mapper query types?             | Yes, by holding its own program through `typescript/sync`.                                                                                                                                                           |
| Does it notice a type edited elsewhere? | `tsc --build` yes. `--watch` and the editor only if the mapper lists every source file as watched, and then every mapped file is mapped again. An edit not yet saved in another file is never seen.                  |
| Error positions (corpus as `.sts`)      | 17 of 21 marked errors at the marked place. The other 4, and 15 extra errors, come from rules typesugar applies and `tsc` doesn't: imports only a macro uses, moved `@ts-expect-error` lines, `@opaque` conversions. |
| Macro errors                            | Hide every other error in the run, including those in plain `.ts` files, because `tsc` stops after syntax errors. There is no warning level.                                                                         |
| Rename                                  | Renaming a name bound in a `match` pattern proposed edits to unrelated names and to `lib.dom.d.ts`, unless rename is switched off for that span.                                                                     |

**Other tools don't know `.sts`:**

| Tool          | By default             | Once configured                        |
| ------------- | ---------------------- | -------------------------------------- |
| Node 26, tsx  | error                  | not tried                              |
| esbuild       | error                  | works (`--loader:.sts=ts`)             |
| Vite          | error                  | not tried                              |
| Prettier      | error                  | works (parser override)                |
| ESLint        | skips it, says nothing | works (`files`, `extraFileExtensions`) |
| oxlint, Biome | don't check it         | not tried                              |

## Editor support on plain `.ts`

`ts-proxy.mjs` (34 lines, dense) starts `tsc --lsp`, sends it expanded text instead of the buffer, and maps positions both ways. On four corpus files:

| Request                                                    | Result                                                                                                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Diagnostics                                                | 4 of the 5 marked errors in place. One is reported at the start of the statement, and two errors are false (imports only a macro uses) |
| Hover on a `let:`, `match` or extension-method name        | The type, as the generated code sees it                                                                                                |
| Go to definition                                           | The right line for a function and an extension method; for a `let:` name, the line of the `let:` above it                              |
| Completion on a `let:` name, also with the line unfinished | The right members                                                                                                                      |
| Rename of an ordinary name used inside macro code          | All uses edited                                                                                                                        |
| Rename of a name that `let:` or `match` binds              | Nothing happens                                                                                                                        |

**With the eight rules, the errors are right.** The misplaced and false errors come from what the proxy leaves out. When the rules run on the language server's errors, they report what `check --strict` reports, at the same places with the same
text: the corpus (22), the docs examples (20), remeda stage 2 (70), `fp-domain` (1), the `.tsx` project (4), the directives project (2) and neverthrow's example consumer (23 of its 25; the others are in library sources that weren't opened). Two things to know:

- typesugar changes some library `.d.ts` files for the check. The server needs those texts too; without them, 11 false errors about `Option` appear.
- The server gives unused names and labels as warnings, where `check` gives errors (18 in these projects). That is VS Code's usual behaviour.

**While typing.** 12 lines of `fp-domain` and `data-pipeline` were cut in the middle, one at a time. The server's errors after the rules are the same as `check --strict`'s on the same text. But one rule says that a file with a syntax error reports only its
syntax errors. In an editor that would make every type error in the file disappear until the line is finished. An editor can show both: the syntax errors TypeScript 6 finds in the text as typed, and 7.1's type errors for the expansion. Then no syntax error is
lost, and `fp-domain`'s real error stays visible in four of its six cuts. The other two change the rest of the file: one leaves a template string open, and one takes the name off a class. Where a cut broke a function's or a class's structure, this gave 11 to 192
errors, against 2 to 85 with the rule. How many plain TypeScript would show wasn't compared.

All of this was tested with a scripted client, not in VS Code. There are two ways into VS Code's TypeScript 7 extension (1.1.0), both read and not run:

- `registerLspMiddleware`, in `typescript/vscode`, lets another extension change the answers to diagnostics, hover, completion, definition and rename. It can't change an
  error answer, so rename stays blocked where TypeScript's own server refuses it
  ([microsoft/TypeScript#64700](https://github.com/microsoft/TypeScript/issues/64700), which describes a project that uses this hook in VS Code and a proxy elsewhere).
- `js/ts.tsdk.path` names the folder that `tsc` is started from. A path set by a workspace counts only if the workspace is trusted and the user picks "Use Workspace
  Version". On Windows the file must be an `.exe`.

## Macros on the 7.1 API

| Question                                             | Result                                                                                                                                                                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Are the checker methods there?                       | 46 of the 47 typesugar uses, by name; the other was renamed (`tryGetMemberInModuleExports`).                                                                                                                |
| Is `ts.factory` there?                               | 120 functions (2,128 uses) take the same parameters. 40 (1,303 uses) have the same name and different parameters, among them `createCallExpression` and `createStringLiteral`. 26 (270 uses) have no match. |
| What is missing?                                     | Transformers, a printer that makes source maps, `setTextRange`, `createCompilerHost`, watch and builder programs.                                                                                           |
| How many checker calls does the engine make?         | 367 to 4,959 for a dry-run example (`fp-domain`, 459 lines: 4,959, of which 2,308 distinct).                                                                                                                |
| Do macros give the same output?                      | Yes: `@derive(Eq)`, an operator rewrite and `match`, rewritten for the test, gave identical text at 1,000 call sites.                                                                                       |
| Does a node made by the 7.1 factory print correctly? | Yes, also when mixed with nodes from the program.                                                                                                                                                           |

CPU for those 1,000 sites (about 5,250 checker questions), node plus the `tsc` process, range of 6 runs (wasm: 3):

| How the macros ask                              | Expand                                 |
| ----------------------------------------------- | -------------------------------------- |
| TypeScript 6, in process                        | 232-350 ms                             |
| 7.1, one question at a time                     | 573-950 ms                             |
| 7.1, questions batched across call sites        | 155-203 ms                             |
| 7.1's WebAssembly build, one question at a time | 2,874-3,191 ms, up to 1.1 GB of memory |
| 7.1's WebAssembly build, batched                | 2,747-2,870 ms                         |

## Installing beside TypeScript 7

`npm i typescript@7.1.2 typesugar@0.4.0` fails with ERESOLVE and installs nothing. This works today, with npm: TypeScript 6 as `typescript`
(`npm:@typescript/typescript6@6.0.2`) and 7.1.2 as `typescript-7`; `typesugar check` and `build` ran, and so did the result.

**The packages as first proposed.** All 31 were packed locally with `"typescript": "npm:@typescript/typescript6@6.0.2"` as a dependency and no `typescript` peer, and installed beside `typescript@7.1.2`. Nothing was published. What was built differs: with npm, a dependency of `@typescript/typescript6` puts its own `tsc` command in place of the project's, which this test didn't look at. So [#252](https://github.com/typesugar/typesugar/pull/252) has a package of ours, `@typesugar/typescript`, and its description has the same test for that.

| Package manager | Installs                          | The project gets | typesugar gets | 6.x compilers on disk | `check`, `build` and a Vite 7 build |
| --------------- | --------------------------------- | ---------------- | -------------- | --------------------- | ----------------------------------- |
| npm 10.9        | yes                               | 7.1.2            | 6.0.3          | 1                     | work                                |
| pnpm 12.16      | yes                               | 7.1.2            | 6.0.3          | 1                     | work                                |
| yarn 4.19       | yes, with a warning about a patch | 7.1.2            | 6.0.3          | 1                     | work                                |
| yarn 4.9.2      | **no**                            |                  |                |                       |                                     |

- **Yarn** patches every package named `typescript`. 4.19 can't patch `@typescript/typescript6` and says so. 4.9.2 stops, at 7.1.2 and at `@typescript/typescript6`, so with it a project on TypeScript 6 would fail too. Yarn was run with a `node_modules` folder, not in its
  default Plug'n'Play mode. Yarn 1 hung while it resolved the local files, which says nothing about published packages.
- **Later versions.** `@typescript/typescript6` depends on `typescript@^6`, so a 6.1 would be picked up without a release of typesugar.

**Macro packages from other people need help.** Such a package calls `require("typescript")` and gets the project's 7.1.2, whose main entry holds only the version, so each macro fails ("Cannot read properties of undefined"). An ES
module that imports a name from it doesn't load. `macro-ts.cjs` adds a resolve hook, Node's way to change which file an import loads. It gives macro packages the engine's TypeScript, and both kinds then work, unchanged, in the CLI, Vite and the
tsserver plugin. The table's results are with it. Other packages in the same process still get the project's 7.1.2.

- **Older Node.** Node before 22.15 has no single hook for both kinds. There the prototype uses two, `Module._resolveFilename` and `Module.register`. Tried on 22.23 with the newer hook removed, in the CLI and Vite, both kinds work. On a real 22.12, `require()` of an ES module ignores `Module.register`, so [#254](https://github.com/typesugar/typesugar/pull/254) has the hook only from 22.15, and older versions get a warning.
- **A gap.** A library that a macro package loads, and that loads `typescript` itself, still gets 7.1's empty entry.
- **Not checked.** The prototype recognises a macro package by the `typesugar.macros` field in its `package.json`. It doesn't ask whether the user approved it.

**An editor on TypeScript 6.** The tsserver plugin works with an editor on 6.0.3 in a project whose own `typescript` is 7.1.2, installed by npm or pnpm: no errors in a correct file, and a planted error in its place. It needs `macro-ts.cjs` as
well. A TypeScript server from outside the project loads the plugin only with `--allowLocalPluginLoads`. typesugar's VS Code extension brings the plugin itself; that wasn't run.

**Why there must be no peer dependency.** What the engine loads in a project on 7.1.2:

| The package declares                             | npm   | pnpm 12.16 |
| ------------------------------------------------ | ----- | ---------- |
| The dependency only                              | 6.0.3 | 6.0.3      |
| The dependency and an optional `typescript` peer | 6.0.3 | **7.1.2**  |

**TypeScript 5.9 projects.** `ts.TypeFlags` has 64 names with different values in 5.9.3 and 6.0.3; `SyntaxKind` and `SymbolFlags` are the same. A project on 5.9 with few
options set went from 0 errors to 3 under `check --strict` with the engine on 6.0.3, because 6.0 changed the defaults.

Other tools pull both ways: ts-loader 10.0.0 requires TypeScript 7.1.2 or later, and typescript-eslint 8.77 stops below 6.1.

**Project references.** 7.1's API can build two projects that reference each other from substituted text (`createBuildOrchestrator`, not in the published types).

## Newer language features

"Yes" means the unmodified code ran, or for bundlers that it built and the output ran on Node 26. Tools: esbuild 0.28.2, rollup 5.2.0, webpack 5.114.2.

| Feature                     | Node 22.23 | Node 26.13 | Chrome 159 | Firefox 150 | WebKit 27.2 | esbuild               | rollup          | webpack |
| --------------------------- | ---------- | ---------- | ---------- | ----------- | ----------- | --------------------- | --------------- | ------- |
| `using`, `await using`      | no         | yes        | yes        | yes         | yes         | yes, lowers to ES2022 | yes             | yes     |
| `with { type: "json" }`     | yes        | yes        | yes        | yes         | yes         | yes                   | needs a plugin  | yes     |
| `with { type: "text" }`     | no         | no         | yes        | no          | yes         | yes                   | no              | yes     |
| `with { type: "bytes" }`    | no         | no         | no         | no          | no          | yes                   | no              | yes     |
| An attribute key of our own | throws     | throws     | not run    | not run     | not run     | not run               | not run         | not run |
| `import source`             | no         | yes        | no         | no          | no          | external only         | external only   | no      |
| `import defer`              | no         | no         | no         | no          | yes         | external only         | runs it eagerly | no      |
| `Promise.allKeyed`          | no         | no         | no         | no          | no          | not run               | not run         | not run |
| `Iterator.zip`              | no         | no         | yes        | yes         | yes         | not run               | not run         | not run |
| Decorators, not compiled    | no         | no         | no         | no          | no          | not run               | not run         | not run |

**`using` with typesugar.** It passes through `match`, contracts and generic functions. `ensures:` runs after the function's cleanup, so it
catches a function that returns a handle it has already closed. A generic function whose body has `using` isn't specialised, and the warning
gives the wrong reason (TS9602, "mutable variable"). `let:` rejects `using conn = …` with a clear error. In `after.ts`, the code for an
`await using` step closes the connection after the last step, and also when a step fails; two connections close in reverse order. If one of two parallel opens fails, the other is never closed.

**`erasableSyntaxOnly`.** With it on, `check --strict` reports TS1294 at every `@derive` and `@impl` that gets a companion, on 5.9 and 7.1, because the companion is a
`namespace`. The default `check` reports it at `@impl` only. In four of the examples there are 7 to 19 such errors. Of `fp-domain`'s 19, 5 are from macros and 14 are constructor parameters the
user declared `public` or `readonly`, which the option forbids too. Node strips types from `after.ts`, which uses a `const` and a static member instead.

**`isolatedDeclarations`.** One conflict. A `@typeclass` that is exported with instances in its own file gets a companion object whose getters have no type, which is TS9009: 49 times in `std`. The other errors with the option on (383 in `std`,
321 in `fp`, 29 in `effect`) are in code the packages wrote: `tsc` 6.0.3 gives the same number on the source.

**Imports with types.** 7.1 lets a project declare `declare module "*" with { type: "text" }`. It doesn't check that the file exists. A JSON import still
widens: `"admin"` becomes `string`.

**Helpers in `std` that the language now has**, on Node 22 and 26: `createDeferred` (`Promise.withResolvers`), `groupBy` (`Object.groupBy`),
and the seven set functions in `extensions/map.ts`, such as `setUnion` (`Set.prototype.union`). Compared by reading the code, not by running both.

## WebAssembly

### The compiler as WebAssembly

`@typescript/typescript-wasip1-wasm` 7.1.2, from Microsoft's npm account and named in the 7.1 announcement. `lib/tsc.wasm` is 53.7 MB, 13.6 MB gzipped; `typescript.js` 6 is 9.1 MB and 1.6 MB.

A full check of expanded text. All engines report the same number of errors. CPU seconds, median (range) or both runs, at a load average of 155 to 290. TypeScript 6 and the WebAssembly build check twice in one
process; native 7.1 is a separate `tsc --noEmit --singleThreaded`, because the WebAssembly build has no threads.

| Project                                           | TypeScript 6.0.3 | 7.1, one thread  | 7.1 as WebAssembly |
| ------------------------------------------------- | ---------------- | ---------------- | ------------------ |
| `rest-api`, 130 files with libraries, first check | 2.1 (2.1-2.6)    | 0.16 (0.14-0.18) | 6.6 (6.4-6.7)      |
| The same, second check                            | 0.9 (0.9-1.1)    | not run          | 1.2 (0.8-1.5)      |
| 60 example copies, 514 files, first check         | 7.1, 7.2         | 0.58, 0.72       | 13.0, 14.6         |
| The same, second check                            | 4.9, 5.6         | not run          | 3.4, 3.6           |
| Peak memory, 60 example copies                    | 0.72 GB          | 0.13 GB          | 0.89 GB            |

How much of the first check is V8 compiling the module wasn't measured.

**In browsers.** `typescript/sync` over `typescript/wasm`, bundled for a worker, checks a file held in memory and finds the planted errors. One file of 40 interfaces, with `lib.dom`:

| Browser                    | Open the program | First check   | Check after an edit |
| -------------------------- | ---------------- | ------------- | ------------------- |
| Chrome 159                 | 0.5 s            | 1.0 and 1.2 s | 0.6 s               |
| WebKit 27.2                | 0.3 and 0.4 s    | 1.0 and 1.1 s | 0.5 s               |
| Firefox 150 (Playwright's) | 13 and 16 s      | 47 and 66 s   | 41 and 62 s         |

Two runs each. Fetching, compiling and starting took 2 to 14 s from the same machine. The module used 95 MB of WebAssembly memory. The cause of Firefox's time wasn't looked into.

### Typed imports of `.wasm` files

`physics.wasm` in `typed-wasm/` exports functions over `i32`, `i64`, `f64` and `externref`, one function with two results, a global and a memory, and has one import.

| Mistake                                                                  | Default `check` | `check --strict`, on 5.9 and on 7.1 |
| ------------------------------------------------------------------------ | --------------- | ----------------------------------- |
| Declared interface: a misspelled call, a wrong argument                  | both reported   | both reported                       |
| Declared interface: a misspelled import                                  | not reported    | reported                            |
| Declared interface that doesn't match the file, 10 ways                  | all reported    | all reported                        |
| Inferred types: a misspelled call, a wrong argument, a misspelled import | none reported   | all reported                        |

The ten ways are a missing export (also from an interface in another file), wrong or missing parameters, a wrong value type, an `any` parameter, a `never` result, a wrong overload, a single result for two, and a global
or memory declared as something else. A type that would accept every call (a type parameter, a union, an index signature) is an error too. An `i32` declared for an `f64` can't be reported, because both are `number`.

The correct project runs on Node 22.23 and 26.13, and frees both handles at the end of their block. `typesugar build` doesn't copy the `.wasm` file; the test script does.

| How the file is loaded                                     | Node 22.23 | Node 26.13 | Chrome, Firefox, WebKit | Vite    | webpack | esbuild                    | rollup            |
| ---------------------------------------------------------- | ---------- | ---------- | ----------------------- | ------- | ------- | -------------------------- | ----------------- |
| `new URL("./x.wasm", import.meta.url)`, the macro's output | yes        | yes        | yes                     | yes     | yes     | file isn't copied          | file isn't copied |
| `import * as w from "./x.wasm"`                            | yes        | yes        | no                      | yes     | yes     | with `--loader:.wasm=copy` | needs a plugin    |
| `import source mod from "./x.wasm"`                        | no         | yes        | no                      | not run | no      | external only              | external only     |

[Node's documentation](https://nodejs.org/api/esm.html#wasm-modules) says plain imports lost their flag in 22.19 and 24.5, and `import source` came in 24.0. typesugar supports Node from 22.12, which has neither; it wasn't run on that version.

**Without a macro.** A `physics.d.wasm.ts` file and `allowArbitraryExtensions` type a plain import on 6.0.3 and 7.1.2, and both mistakes are reported. Nothing checks that file against the module, and 7.1 ignores it for `import source`.

**On a real module.** The reader agrees with all 900 raw declarations in `@dimforge/rapier3d` 0.21.0 (`rapier_wasm3d_bg.wasm.d.ts`, generated by wasm-bindgen). The file has two more exports, both globals. An interface for
Rapier wasn't written or compared.

### What this means for PEP-061

- **Start with a declared interface** (use case 2). TypeScript itself then reports wrong calls, in any editor, and branded number types keep handles apart. With inferred types, today's default `check` misses all three mistakes, and so
  does an editor without typesugar's plugin. Once PEP-060 W6 makes the expanded check the default, inferring could be added.
- **Load with `new URL(…, import.meta.url)`**, not `import source`. #112 says `import source` could later replace `includeBytes`. That holds only for Node 24 and later, and not for browsers.
- **Rapier needs a layout check more than an export check.** wasm-bindgen's raw declarations are generated with the module, so plain `tsc` already reports a changed name or number of parameters in code that imports them. What can go wrong in the hand-written
  getters is the order of the values in the shared buffer (use case 1), and no signature shows that. PEP-061 should say which changes to an export must fail the build.
- **The export check fits modules with hand-written TypeScript**, such as the SIMD kernels.
- **`using` needs only a five-line helper** (use case 4), and wasm-bindgen already generates one.

## Not tested

- VS Code itself, and any other editor.
- Windows and Linux.
- Projects over about 20,000 lines, project references, `incremental` and `composite`.
- Published packages, yarn 1, and yarn's Plug'n'Play mode.
- The resolve hook in ESLint and webpack.
- The WebAssembly build on Windows, Linux or mobile browsers; GC types, `v128` values, tables and components in the `.wasm` reader.
- A `.wasm` file that Vite writes as a separate file (it put the small test file inside the JavaScript), and bundled output in a browser.
