# TypeScript 7.1 and typesugar: test results

Evidence for [PEP-071](../../PEP-071-typescript-7.md). Tested 22 December 2026 on `main` at `c0b096dc`, with TypeScript 7.1.2, 6.0.3
and 5.9.3, Node 26.13.0, macOS on Apple silicon. The engine ran on 5.9.3, the version in this repository, unless a line says 6.0.3.

Words used here: **program A** is the program macros query, over the source; **program B** is the program over the text the macros
produced (the expanded text). The **check corpus** is `packages/transformer/tests/fixtures/check-corpus/cases`: 21 errors, marked in
place, across the macro constructs. The **dry-run examples** are the six projects in `examples/dry-runs`.

## Running the prototypes

They are throwaway scripts in [`repros/`](repros/). Build the repository, then run `npm i` in `repros/`.

| Script           | What it does                                                                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `b-hook.cjs`     | Runs typesugar's own CLI with program B on 7.1: `B_ENGINE=ts7 node --require ./b-hook.cjs <repo>/packages/transformer/dist/cli.js check --strict --project <tsconfig>`. `B_ENGINE=ts6` leaves program B as it is; `B_ENGINE_TS=ts6` puts the engine on 6.0.3; `B_JS=<dir>` writes the JavaScript and `.d.ts`. |
| `ts-proxy.mjs`   | A language server that puts typesugar's expansion in front of `tsc --lsp`                                                                                                                                                                                                                                     |
| `editor.mjs`     | Sends editor requests through the proxy: `node editor.mjs <repo>`                                                                                                                                                                                                                                             |
| `extensions.sh`  | Which file extensions a content mapper may claim                                                                                                                                                                                                                                                              |
| `engine-mapper/` | A content mapper that runs the real engine for `.sts` files                                                                                                                                                                                                                                                   |
| `macros.mjs`     | Three macros rewritten to run on both APIs: `node macros.mjs <ts6\|ts7-single\|ts7-batch\|ts7-wasm-single\|ts7-wasm-batch> <sites ÷ 4>`                                                                                                                                                                       |
| `wasm-check.mjs` | A full check of one project on one engine, with CPU and memory: `node wasm-check.mjs <ts6\|native\|wasm> <tsconfig>`                                                                                                                                                                                          |
| `typed-wasm/`    | A macro package that types a `.wasm` file's exports, one correct project and three wrong files: `typed-wasm/run.sh <repo>`. `compare-dts.mjs <x_bg.wasm>` compares its reader with wasm-bindgen's declarations                                                                                                |
| `after.ts`       | The hand-written code that the proposed `using` step and an erasable companion would expand to: `node after.ts` on Node 26                                                                                                                                                                                    |

## Program B on 7.1

**Same results as today.** With only program B's `ts.createProgram` replaced by a 7.1 snapshot over the expanded text:

| Input                           | B on 5.9.3 (today's `check --strict`)    | B on 7.1.2                                   |
| ------------------------------- | ---------------------------------------- | -------------------------------------------- |
| Check corpus                    | 22 errors                                | the same 22, same text; one position differs |
| `fp-domain`                     | 1 error, TS18047 at `src/main.ts` 336:39 | the same                                     |
| The other five dry-run examples | clean                                    | clean                                        |

The position that differs is "`util` is declared but its value is never read": 7.1 reports it on the name, 5.9 on the whole import.
Plain `tsc` differs the same way. Both versions miss one marked error (`opaque-violations` 12:39) and add two in `match-switch`; those are
known gaps in the expanded check. With the engine on 6.0.3, the corpus gives the same 22 errors, whether program B is on 6.0.3 or on 7.1; four of the examples
also give the same result (`parser-compiler` and `scientific-computing` were not rerun).

**Same programs.** 7.1 wrote JavaScript and `.d.ts` for all six examples from the expanded text. Run, they print the same output as today's
build, except for the build timestamps that `comptime` writes in four of them.

**What the prototype skips.** 7.1 reads `tsconfig.json` from the disk, so options that the command line adds are ignored. The source maps it writes point at the
expanded text, not at the source. To stop 7.1 applying `@ts-ignore` comments the printer moved, the prototype changes that text everywhere, also inside strings:
`"add // @ts-ignore above"` comes out as `"add // @ts_ignore above"`.

**Newer syntax and options fail.** The engine's TypeScript 6.0.3 stops at `"target": "es2026"` ("Argument for '--target' option must be…"), and reports TS1005 for
`import source mod from "./x.wasm"`. Plain `tsc` 7.1.2 accepts both.

**Cost.** CPU seconds, node plus the `tsc` process: median (range) of 3 or 4 runs, with the two `--strict` columns interleaved. The machine was shared, at a load
average of 112 to 198.

| Project                                 | `check` (source, today's default) | `check --strict`, B on 5.9 | `check --strict`, B on 7.1 | of which `tsc` 7.1 |
| --------------------------------------- | --------------------------------- | -------------------------- | -------------------------- | ------------------ |
| `fp-domain`                             | 2.81 (2.69-3.39)                  | 3.62 (3.60-3.74)           | 3.34 (3.31-3.44)           | 0.22               |
| `rest-api`                              | 2.72 (2.64-2.76)                  | 3.87 (2.97-3.91)           | 3.12 (2.85-3.58)           | 0.20               |
| Check corpus                            | not run                           | 3.87 (3.34-3.98)           | 3.86 (3.22-3.99)           | 0.18               |
| 60 files, 20,000 lines (example copies) | 15.42 (13.68-18.86)               | 17.94 (16.60-22.56)        | 15.03 (14.83-15.25)        | 0.76               |

So B on 7.1 costs 0-19% less than on 5.9, and on the two small projects 15-19% more than today's default `check`. The first column was measured after the others, not interleaved with them. In one profile of the 60-file run with B on 7.1, about 60% of the
time was TypeScript 6 or 5.9 running in JavaScript for program A, 16% typesugar, 13% Node and 10% garbage collection. So moving program A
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

The misplaced and false errors come from what the proxy leaves out: it passes 7.1's errors on without the eight rules that `check --strict` applies.

It was tested with a scripted client, not in VS Code. There are two ways into VS Code's TypeScript 7 extension (1.1.0), both read and not run:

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

What the engine loads when a package brings its own TypeScript 6 (`"typescript": "npm:@typescript/typescript6@6.0.2"` as a dependency) into a project on 7.1.2:

| The package declares                             | npm   | pnpm 12.16 |
| ------------------------------------------------ | ----- | ---------- |
| The dependency only                              | 6.0.3 | 6.0.3      |
| The dependency and an optional `typescript` peer | 6.0.3 | **7.1.2**  |

Three such packages shared one TypeScript instance under npm, with one copy of the compiler.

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
`namespace`. The default `check` doesn't report it. In four of the examples there are 7 to 19 such errors. Of `fp-domain`'s 19, 5 are from macros and 14 are constructor parameters the
user declared `public` or `readonly`, which the option forbids too. Node strips types from `after.ts`, which uses a `const` and a static member instead.

**`isolatedDeclarations`.** No errors in the expanded examples or a small test project. The examples export little, so this is weak evidence.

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

- Real projects larger than the 60-file copy, `.tsx` files, project references, `incremental` and `composite`.
- `--watch` with program B on 7.1; source maps back to the source.
- Windows and Linux; yarn; VS Code itself.
- A macro package from outside this repository, on the engine's own TypeScript.
- The WebAssembly build on Windows, Linux or mobile browsers; GC types, `v128` values, tables and components in the `.wasm` reader.
- A `.wasm` file that Vite writes as a separate file (it put the small test file inside the JavaScript), and bundled output in a browser.
