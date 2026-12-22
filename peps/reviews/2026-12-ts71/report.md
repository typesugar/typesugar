# TypeScript 7.1 and typesugar: test results

Evidence for [PEP-071](../../PEP-071-typescript-7.md). Tested 22 December 2026 on `main` at `c0b096dc`, with TypeScript 7.1.2, 6.0.3
and 5.9.3, Node 26.13.0, macOS on Apple silicon.

Words used here: **program A** is the program macros query, over the source; **program B** is the program over the text the macros
produced (the expanded text). The **check corpus** is `packages/transformer/tests/fixtures/check-corpus/cases`: 21 errors, marked in
place, across the macro constructs. The **dry-run examples** are the six projects in `examples/dry-runs`.

## Running the prototypes

They are throwaway scripts in [`repros/`](repros/). Build the repository, then run `npm i` in `repros/`.

| Script           | What it does                                                                                                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `b-hook.cjs`     | Runs typesugar's own CLI with program B on 7.1: `B_ENGINE=ts7 node --require ./b-hook.cjs <repo>/packages/transformer/dist/cli.js check --strict --project <tsconfig>`. `B_ENGINE_TS=ts6` puts the engine on 6.0.3; `B_JS=<dir>` writes the JavaScript and `.d.ts`. |
| `ts-proxy.mjs`   | A language server that puts typesugar's expansion in front of `tsc --lsp`                                                                                                                                                                                           |
| `editor.mjs`     | Sends editor requests through the proxy: `node editor.mjs <repo>`                                                                                                                                                                                                   |
| `extensions.sh`  | Which file extensions a content mapper may claim                                                                                                                                                                                                                    |
| `engine-mapper/` | A content mapper that runs the real engine for `.sts` files                                                                                                                                                                                                         |
| `macros.mjs`     | Three macros rewritten to run on both APIs: `node macros.mjs <ts6\|ts7-single\|ts7-batch\|ts7-wasm-single\|ts7-wasm-batch> <sites ÷ 4>`                                                                                                                             |
| `after.ts`       | The hand-written code that the proposed `using` step and an erasable companion would expand to: `node after.ts` on Node 26                                                                                                                                          |

## Program B on 7.1

**Same results as today.** With only program B's `ts.createProgram` replaced by a 7.1 snapshot over the expanded text:

| Input                           | B on 5.9.3 (today's `check --strict`)    | B on 7.1.2                                   |
| ------------------------------- | ---------------------------------------- | -------------------------------------------- |
| Check corpus                    | 22 errors                                | the same 22, same text; one position differs |
| `fp-domain`                     | 1 error, TS18047 at `src/main.ts` 336:39 | the same                                     |
| The other five dry-run examples | clean                                    | clean                                        |

The position that differs is "`util` is declared but its value is never read": 7.1 reports it on the name, 5.9 on the whole import.
Plain `tsc` differs the same way. Both versions miss one marked error (`opaque-violations` 12:39) and add two in `match-switch`; those are
known gaps in the expanded check. Results are the same with the engine on 6.0.3 (corpus and four examples; `parser-compiler` and `scientific-computing` were not rerun).

**Same programs.** 7.1 wrote JavaScript and `.d.ts` for all six examples from the expanded text. Run, they print the same output as today's
build, except for the build timestamps that `comptime` writes in four of them.

**Cost.** CPU seconds, node plus the `tsc` process: median (range) of 3 or 4 runs, with the two `--strict` columns interleaved. The machine was shared, at a load
average of 112 to 198.

| Project                                 | `check` (source, today's default) | `check --strict`, B on 5.9 | `check --strict`, B on 7.1 | of which `tsc` 7.1 |
| --------------------------------------- | --------------------------------- | -------------------------- | -------------------------- | ------------------ |
| `fp-domain`                             | 2.81 (2.69-3.39)                  | 3.62 (3.60-3.74)           | 3.34 (3.31-3.44)           | 0.22               |
| `rest-api`                              | 2.72 (2.64-2.76)                  | 3.89 (2.97-3.91)           | 3.35 (2.85-3.58)           | 0.20               |
| Check corpus                            | not run                           | 3.90 (3.34-3.98)           | 3.87 (3.22-3.99)           | 0.18               |
| 60 files, 20,000 lines (example copies) | 15.42 (13.68-18.86)               | 17.94 (16.60-22.56)        | 15.03 (14.83-15.25)        | 0.76               |

The first column was measured after the others, not interleaved with them. In one profile of the 60-file run with B on 7.1, about 60% of the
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

| Request                                                    | Result                                  |
| ---------------------------------------------------------- | --------------------------------------- |
| Diagnostics                                                | At the marked places                    |
| Hover on a `let:`, `match` or extension-method name        | The type, as the generated code sees it |
| Go to definition                                           | The source line                         |
| Completion on a `let:` name, also with the line unfinished | The right members                       |
| Rename of an ordinary name used inside macro code          | All uses edited                         |
| Rename of a name that `let:` or `match` binds              | Nothing happens                         |

Tested with a scripted client, not in VS Code. From its source, VS Code's TypeScript 7 extension (1.1.0) runs `tsc --lsp` from the folder named in
`js/ts.tsdk.path`. It uses a path set by a workspace only if the workspace is trusted and the user picks "Use Workspace Version". On Windows the file must be an `.exe`.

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
| 7.1's WebAssembly build, in process, either way | 2,747-3,191 ms, up to 1.1 GB of memory |

## Installing beside TypeScript 7

`npm i typescript@7.1.2 typesugar@0.4.0` fails with ERESOLVE and installs nothing.

Three stand-in packages that depend on `"typescript": "npm:@typescript/typescript6@6.0.2"`, installed in a project on 7.1.2, all loaded the same
TypeScript 6.0.3. The project kept 7.1.2, and there was one copy of the 6.x compiler. Tested with npm only.

Other tools pull both ways: ts-loader 10.0.0 requires TypeScript 7.1.2 or later, and typescript-eslint 8.77 stops below 6.1.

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
gives the wrong reason (TS9602, "mutable variable"). `let:` rejects `using conn = …` with a clear error.

**`erasableSyntaxOnly`.** With it on, `check --strict` reports TS1294 at every `@derive`, on 5.9 and 7.1, because the companion is a
`namespace`. The default `check` doesn't report it. Four of the six expanded examples have 9 to 30 such errors. Node strips types from `after.ts`, which uses a `const`
and a static member instead.

**`isolatedDeclarations`.** No errors in the expanded examples or a small test project. The examples export little, so this is weak evidence.

**Imports with types.** 7.1 lets a project declare `declare module "*" with { type: "text" }`. It doesn't check that the file exists. A JSON import still
widens: `"admin"` becomes `string`.

**Helpers in `std` that the language now has**, on Node 22 and 26: `createDeferred` (`Promise.withResolvers`), `groupBy` (`Object.groupBy`),
and the seven set functions in `extensions/map.ts`, such as `setUnion` (`Set.prototype.union`). Compared by reading the code, not by running both.

## Not tested

- Real projects larger than the 60-file copy, `.tsx` files, project references, `incremental` and `composite`.
- `--watch` with program B on 7.1.
- Windows and Linux; pnpm and yarn; VS Code itself.
- A macro package from outside this repository, on the engine's own TypeScript.
