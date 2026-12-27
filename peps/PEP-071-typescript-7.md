# PEP-071: TypeScript 7 and Newer Language Features

**Status:** Accepted (D1–D6 decided on 23 December 2026). Waves 1 and 2 and most of Wave 4 are built ([pull requests](#pull-requests)), and Wave 3 is next; [PEP-072](PEP-072-macros-on-typescript-7.md) replaces Wave 5
**Date:** 2026-12-23
**Author:** Claude (with Dean Povey)
**Related:** [PEP-060](PEP-060-architecture-for-1.0.md) (item 3, checking the expanded program; D4 and D5, the TypeScript strategy),
[PEP-047](PEP-047-remove-sts.md) (`.sts` removed), [PEP-055](PEP-055-macro-package-discovery.md) (macro approval),
[PEP-061](PEP-061-wasm-and-rust-backed-libraries.md) (WebAssembly), [PEP-067](PEP-067-schema-providers.md) (schema providers),
[PEP-070](PEP-070-one-form-per-feature.md) (one form per feature), [PEP-072](PEP-072-macros-on-typescript-7.md) (macros on 7.1's type checker)
**Diagram:** [flow](PEP-071-typescript-7-flow.html) (open in a browser; click a step)
**Evidence:** [test report and prototypes](reviews/2026-12-ts71/report.md)

## Summary

typesugar will support TypeScript 7.1 projects, on plain `.ts` files. Macros run on typesugar's own copy of TypeScript 6. The
project's TypeScript 7.1 then checks the expanded text (what the macros produced) and writes the JavaScript and `.d.ts`. Separately, [PEP-072](PEP-072-macros-on-typescript-7.md) lets macros ask 7.1's type checker, as an option.

A prototype of the checking and writing showed:

- **The errors are today's**, at the same places, for the example projects, ten of typesugar's own packages, and parts of the remeda, neverthrow and dinero ports. One error among them all is placed on another word.
- **The programs behave the same**: the six example projects print the same output, and remeda's behaviour check passes.
- **The `.d.ts` files are the same** for 542 of 545 files. The other three differ in ways that don't change a type.

What to know:

- **The editor gets a different answer.** PEP-060 D5 chose content mappers, TypeScript 7.1's way for a tool to supply the text of a file. They can't be used on `.ts`
  files: 7.1 refuses to register that extension. Instead, a language server of ours will sit in front of TypeScript's own.
- **It is about compatibility, not speed.** CPU time is 0-33% below today's `check --strict` (the check of the expanded text). Against today's default `check`, it is 2-11% less on the ports and packages, about the same on the docs examples, and 15-19% more on two small
  examples. Most of the work is still TypeScript 6 answering the macros' questions.
- **It has a limit.** A file that uses a macro can't use syntax newer than TypeScript 6.0, because TypeScript 6 has to parse it. [PEP-072](PEP-072-macros-on-typescript-7.md) doesn't change that: it replaces the type checker, not the parser.
- **typesugar 0.4.0 needs a workaround.** `npm i typescript typesugar` stops with ERESOLVE, because `latest` is 7.1.2. Installing TypeScript 6 as `typescript`, and 7
  under another name, works. The first release with Wave 1 installs beside 7.1.

Of the newer language features, three need work now: `await using` in comprehensions, and two compiler options that generated code breaks (`erasableSyntaxOnly` and `isolatedDeclarations`). The rest are not
ready in Node, or don't replace anything typesugar does.

7.1 also has two WebAssembly features. Its WebAssembly build of the compiler costs far more than the native one, so typesugar has no use for it now. Its `import source` doesn't check a `.wasm`
file's exports; a macro can, and that work belongs to PEP-061 ([below](#webassembly)).

## Three ways to support TypeScript 7

The check corpus is the repository's set of test files with 21 errors marked in place.

|                                       | A. Content mapper                                  | **B. Check the expanded text**                                                                      | C. Macros on the 7.1 API                                                               |
| ------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| How it works                          | `tsc` asks typesugar for each file's expansion     | typesugar expands with TypeScript 6 and hands the text to 7.1                                       | typesugar drops TypeScript 6, and macros query 7.1                                     |
| Plain `.ts` files                     | **No.** Needs an extension such as `.sts`          | Yes                                                                                                 | Yes                                                                                    |
| Corpus errors at the marked place     | 17 of 21, and 15 false errors                      | The same 22 errors as today: 20 of the 21, and 2 false ones. 7.1 puts one of the 20 on another word | Not built                                                                              |
| A macro error                         | Hides every other error in the project             | Reported beside the others                                                                          | Not built                                                                              |
| JavaScript output                     | None for mapped files                              | Yes                                                                                                 | Not built                                                                              |
| Syntax newer than 6.0 in a macro file | No, if macros still run on 6                       | No                                                                                                  | Yes                                                                                    |
| Editor                                | Works; stale when another file has unsaved changes | A language server of ours                                                                           | The same language server                                                               |
| CPU against `check --strict` today    | Not measured                                       | 0-33% less                                                                                          | At most about 2.5 times less (estimate from one profile)                               |
| Size                                  | L, plus setup in every tool a project uses         | M for the command line, L for the editor                                                            | XL                                                                                     |
| **Verdict**                           | **No**                                             | **Do this**                                                                                         | **Its type checker only**, as an option ([PEP-072](PEP-072-macros-on-typescript-7.md)) |

**Why not C alone.** It looks possible: three macros rewritten for the 7.1 API gave identical output. When their questions were sent in batches they used less CPU than on
TypeScript 6. Sent one at a time, as every macro does now, they used 2 to 3 times more than on TypeScript 6, and about 10 times more through 7.1's WebAssembly build. So C has to change how
macros ask for types. [PEP-072](PEP-072-macros-on-typescript-7.md) compared ways to do that, and only the type checker moves; TypeScript 6 still parses, builds nodes and prints.
Moving all of it would also need a layer over 7.1's node factory, where 40 of the functions typesugar uses take different parameters. B makes 1.0 install beside TypeScript 7 without waiting for that, and it isn't wasted: C's output goes
through the same check.

## How it works

1. **Expand.** The engine (the part of typesugar that runs macros) reads the project with its own TypeScript 6.0.x, runs the macros, and prints each changed file with a
   map back to the source. In a project on 7.1, it uses 7.1's library files and accepts 7.1's newer targets and options. Which macro packages may run is decided here, as today (PEP-055).
2. **Check.** `checkExpandedProgram` (PEP-060 item 3) gives the expanded text to the project's TypeScript. On 7.1 it lays the expanded files over the ones on disk,
   in memory. On 6.0 it calls `ts.createProgram`, as today.
3. **Report.** The errors go through the same eight rules as today (mapping, generated code, `@ts-expect-error` and so on), whichever TypeScript found them.
4. **Write.** The JavaScript and `.d.ts` come from the program that was checked. The JavaScript's source map is joined to typesugar's, so that it leads to the source. The checked text keeps
   `@opaque` types as declared since PEP-060 item 3 W2, so the `.d.ts` files can come from it. The prototype was built before W2 and gave 7.1 a second text for them.

On 7.1 this expanded check is the only one, for every command that checks with 7.1. In a project on 6.0 the check of the source stays the default until PEP-060 item 3 W6.

Bundlers and the ESLint plugin use only step 1, so they check nothing with 7.1 (the bundler plugin's type-check option, `strict` today, adds steps 2 and 3). In the editor, `typesugar lsp`
starts `tsc --lsp`, gives it the expanded text of each file, applies step 3 to its errors, and maps positions both ways.

## Decisions

Dean accepted all six as recommended on 23 December 2026, with one change: Wave 5 started at once instead of waiting for a reason to. [PEP-072](PEP-072-macros-on-typescript-7.md) came out of it, and on 24 December he accepted its three decisions: only the type checker moves to 7.1 (D1), as an option that is off by default (D2), and its process may use more memory to save CPU (D3). The same day he approved a package of our own, `@typesugar/typescript`, in place of Microsoft's `@typescript/typescript6`.

| #      | Question                                                  | Decision                                                                                                                                                                                                                                                                                                                                                              | Alternative, and why not                                                                                                                                                                                                                                 |
| ------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | How typesugar supports TypeScript 7                       | B: expand on TypeScript 6, check and write on the project's 7.1. C goes on beside it, for the type checker only ([PEP-072](PEP-072-macros-on-typescript-7.md)). TypeScript 6 stays the default.                                                                                                                                                                       | Keep today's workaround until C is ready: TypeScript 6 as `typescript`, 7 under another name. It costs nothing and works now. But every project has to know the trick, and tools that need 7 under its own name, such as ts-loader 10, can't be used.    |
| **D2** | The editor on TypeScript 7 (replaces PEP-060 D5's answer) | One server, `typesugar lsp`, for plain `.ts`. Editors that speak the language server protocol start it directly. In VS Code, our extension swaps its answers in through `registerLspMiddleware`, a hook 7.1 provides for this.                                                                                                                                        | No editor support on 7: users install TypeScript 6 as well and point their editor at it. In a scripted test, the tsserver plugin worked that way in a project on 7.1.2. Fine as the answer until Wave 3, but the editor and the build can then disagree. |
| **D3** | Bring back a typesugar file extension                     | No. See [the trade-off](#d3-the-trade-off-on-a-file-extension).                                                                                                                                                                                                                                                                                                       | `.sts` with a content mapper. `tsc --noEmit` would work, and editors would need no server of ours.                                                                                                                                                       |
| **D4** | Which TypeScript the engine runs on                       | Its own 6.0.x, the last line with the API macros use. Projects can be on 6.0 or 7.1, and **5.9 is dropped**. 5.9 numbers 64 type flags differently from 6.0, so an editor on 5.9 would misread the engine's types without an error. 6.0 also changed the default options: a small 5.9 project went from 0 errors to 3.                                                | The project's own when it is 5.9 or 6.0, and ours on 7. It keeps 5.9. But typesugar's own packages would then have to be redirected to the project's copy in every host, and each release would be tested on two engines.                                |
| **D5** | Before or after 1.0                                       | Waves 1 to 3 before 1.0, in 0.x releases. Wave 1 has to be: it drops 5.9 and moves `typescript` out of the peer dependencies, which are breaking changes. Waves 2 and 3 change no API, though a newer checker can report errors the old one missed. They were planned for after 1.0. Dean brought them forward, Wave 2 on 25 December 2026 and Wave 3 on 27 December. | All after 1.0. 1.0 would then need the workaround beside `typescript@latest`, and the breaking changes would wait for 2.0.                                                                                                                               |
| **D6** | Which language features to build                          | `await using` steps in comprehensions, and fixes for two options that generated code breaks: `erasableSyntaxOnly` and `isolatedDeclarations`. See [the table](#newer-language-features).                                                                                                                                                                              | Only the two fixes, which are defects. `await using` steps are new syntax to document and support.                                                                                                                                                       |

### D3: the trade-off on a file extension

PEP-047 removed `.sts` so that source files are ordinary TypeScript. Content mappers are a new reason to want an extension, which reopened the question.

|                              | Plain `.ts` (chosen)                         | `.sts` with a content mapper                                                                                                     |
| ---------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `tsc --noEmit` on the source | Reports errors in code that macros change    | Works, with `--runExternalCode`                                                                                                  |
| Editors                      | Need `typesugar lsp`                         | Any 7.1 editor that allows mappers to run, but stale while another file has unsaved changes                                      |
| Other tools                  | Read `.ts` as always                         | Node, tsx, esbuild, Vite and Prettier fail until configured. oxlint and Biome don't check the file, and ESLint skips it silently |
| Imports                      | As always                                    | Must say `./file.sts`                                                                                                            |
| Errors                       | typesugar's eight rules apply                | They don't: 4 of 21 corpus errors are lost or moved, 15 false ones appear, and one macro error hides the rest                    |
| JavaScript                   | From `typesugar build` or the bundler plugin | The same: `tsc` writes none for `.sts`                                                                                           |
| Moving existing code         | Nothing to do                                | Rename every file that uses a macro, and its imports                                                                             |

## Plan

Each wave goes into `main` as one or more pull requests with changesets, and updates the docs, examples and templates it affects. Waves 1 to 3 go into 0.x releases, in that order. Wave 4 doesn't wait for the others.

| Wave                                          | Size       | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Install beside TypeScript 7**            | M          | `@typesugar/core` depends on the real `typescript@^6`, and every other package gets core's through a small package of ours, `@typesugar/typescript`, installed under the name `typescript`. None declares a `typescript` peer: pnpm would then give the engine the project's 7.1. (Microsoft's `@typescript/typescript6` doesn't work for this in npm: its `tsc` command replaces the project's.) Other people's macro packages would get 7.1's main entry, where there is no compiler. So a resolve hook (Node's way to change which file an import loads) gives approved macro packages the engine's copy, and nothing else. It needs Node 22.15; on 22.12 to 22.14, a macro package from outside typesugar needs TypeScript 6 in the project, and a warning says so. A library that a macro package loads isn't covered if it loads `typescript` itself, so the macro-author guide says to bundle it. typesugar finds the project's compiler from the folder of its `tsconfig.json`. If that is 7.1, the engine takes its library files, and the targets and options that 6.0 doesn't know. typesugar also passes on where `tsconfig.json` is: without that, it misses errors today when a package imports itself by name and the file is in another folder, and reports false ones when it runs from outside the project's folder. The version guard, `doctor`, `init`, templates and docs change with it. Checking still runs on 6.0. | A new project on 7.1.2 installs with npm, pnpm and yarn; `check`, `build` and the Vite plugin work; `node_modules` has one 6.x compiler. With `"target": "es2026"` it still works: a method new in ES2026 type-checks, and the JavaScript is what 7.1 writes. A macro package from outside the repository works, as CommonJS and as ES modules, in the CLI, Vite, webpack, ESLint and the tsserver plugin, while another package in the same process still gets the project's 7.1. On Node 22.12, the oldest supported, the same project works without such a package, and with one it gets the warning. The tsserver plugin works with an editor on 6.0, in a pnpm project whose own `typescript` is 7.1.2. A project on 5.9 is checked with 6.0, and an editor on 5.9 gets a message that says what to do. CI also runs on the newest TypeScript 6. The docs name the oldest yarn that works (4.9.2 can't install 7.1.2). |
| **2. Check and write with the project's 7.1** | M          | `checkExpandedProgram` takes the expanded program from either API, for `check`, `build`, `watch` and the bundler plugin's type-check option. `watch` keeps one snapshot (7.1's view of the files and the program over them) and updates the edited file in it. For a file with no macros, syntax errors come from 7.1, so it can use newer syntax. It didn't wait for PEP-060 item 3 W6: on 7.1 the expanded check is the only one from this wave, and on 6.0 nothing changes. [As built](#wave-2-as-built).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The corpus and examples lose no error on 7.1, and any extra or moved one is listed. The built programs print the same output, `.d.ts` files match PEP-060 W2's golden files, errors found while writing them (such as TS4094) are reported at the source, and source maps lead where today's do, except for the constructor parameters that 7.1's own maps leave out. After an edit, `watch` reports what `check` reports, within PEP-060's time budget. A string that contains `// @ts-ignore` is written unchanged. A macro-free file with `import source` passes, and so does a macro in another file that derives from a type it exports. CI runs it on Linux and Windows. One of the ported libraries (Turf, neverthrow, dinero or remeda) passes its own tests on it.                                                                                                                                                 |
| **3. Editor on 7.1**                          | L          | `typesugar lsp`, with the eight rules applied to its errors, and the VS Code route. In `check`, a file with a syntax error reports nothing else. The editor shows the type errors too: the syntax errors come from the text as typed, and the type errors from the expansion. The cost is more errors while a function or class is broken (up to 192 against 85 in the test). Rename refuses an edit that isn't on text the user wrote, and handles names that `seq:` and `match` bind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | PEP-060 W5's corpus test (the editor reports what `check` reports) and the editor integration suite pass, through the server and through the VS Code route. It works in VS Code and one other editor, with two projects in one workspace. For a line cut in the middle of a statement, the syntax error shows where it was typed and type errors elsewhere in the file stay, unless the cut changes how the rest of the file is read, as an open template string does. After an edit, errors arrive no later than from the tsserver plugin on the same project. No macro package runs that the user hasn't approved, or in a workspace VS Code doesn't trust.                                                                                                                                                                                                                                                               |
| **4. Language features**                      | S, S, S, M | Four separate pull requests: the `erasableSyntaxOnly` fix; the `isolatedDeclarations` fix; functions with `using`, which weren't specialised, with a wrong reason (TS9602 blamed a "mutable variable"); `await using` steps, once PEP-070's work on `seq:` is done.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | See [the sections below the table](#newer-language-features).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **5. Macros on 7.1's type checker**           | XL         | Replaced by [PEP-072](PEP-072-macros-on-typescript-7.md). It compared ways to make macros fast on 7.1, and has its own plan. Macros don't change: an object with TypeScript 6's shape asks 7.1 for each answer. It is an option for projects on 7.1, off by default.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | See [PEP-072](PEP-072-macros-on-typescript-7.md). The option can become the default only if a whole check and an edit are both at least as fast as with Wave 2, and Dean decides that separately.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### Pull requests

| Part                                                                              | Pull request                                            |
| --------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Wave 1: `check` and `build` know where `tsconfig.json` is                         | [#248](https://github.com/typesugar/typesugar/pull/248) |
| Wave 1: typesugar brings TypeScript 6, and 5.9 is dropped                         | [#252](https://github.com/typesugar/typesugar/pull/252) |
| Wave 1: other people's macro packages get that TypeScript 6                       | [#254](https://github.com/typesugar/typesugar/pull/254) |
| Wave 1: a project on 7 is checked with its own library files, targets and options | [#255](https://github.com/typesugar/typesugar/pull/255) |
| Wave 1: `init`, `doctor`, the templates and the docs                              | [#257](https://github.com/typesugar/typesugar/pull/257) |
| Wave 2: the project's 7.1 checks and writes                                       | [#307](https://github.com/typesugar/typesugar/pull/307) |
| Wave 4: `erasableSyntaxOnly`                                                      | [#258](https://github.com/typesugar/typesugar/pull/258) |
| Wave 4: functions with `using`                                                    | [#259](https://github.com/typesugar/typesugar/pull/259) |
| Wave 4: `isolatedDeclarations`                                                    | [#240](https://github.com/typesugar/typesugar/pull/240) |
| Wave 4: `await using` steps                                                       | Not started: they wait for PEP-070's work on `seq:`     |

Prototypes have shown most of what Waves 1 and 2 need, and part of what Wave 3 needs. The [report](reviews/2026-12-ts71/report.md) says what each test covered and [what wasn't tested](reviews/2026-12-ts71/report.md#not-tested).

From Wave 2 on, a CI job should run the check corpus against `typescript@next`, because the API is new.

### Wave 3 in four pull requests

Each can be merged and released without the next. Together they meet the wave's "Done when".

| Pull request                             | Size | What it adds                                                                                                                                                                                                                                                                       | Done when                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. The server, with errors**           | L    | `typesugar lsp` for a project on 7.1, in any editor that speaks the protocol. It reports errors and offers nothing else. It covers edits not saved yet, changes to `tsconfig.json`, and several projects in one workspace. In a project on 6.0 it says to use the tsserver plugin. | The check corpus reports in the editor what `check` reports, also after an edit in another file. A line cut in the middle behaves as the table above says. Errors arrive no later than from the tsserver plugin on the same project. A macro package that isn't approved doesn't run. CI's Windows job runs the server too. |
| **2. Answers about a place in the text** | M    | Hover, completion, signature help, definition, references, inlay hints, quick fixes, and typesugar's own requests (Expand Macro, Show Transformed). Positions are mapped both ways, and a place that only generated code has gives no answer.                                      | The editor integration suite passes through the server, but for rename. One editor other than VS Code works, and the docs say how to set it up.                                                                                                                                                                             |
| **3. VS Code**                           | M    | The extension starts the server for projects on 7.1 and puts its answers in place of TypeScript's, through `registerLspMiddleware`. Projects on 6.0 keep the tsserver plugin.                                                                                                      | The same tests pass inside VS Code, with one project on 6.0 and one on 7.1 in the same workspace. Nothing of typesugar's starts in a workspace that VS Code doesn't trust.                                                                                                                                                  |
| **4. Rename**                            | S    | A rename of any name the user wrote, those that `seq:` and `match` bind too. One that would change text the user didn't write is refused, with the reason.                                                                                                                         | The suite's rename tests pass on both routes, with new ones for the bound names and the refusals. In VS Code, rename still can't start where TypeScript's own server refuses it ([microsoft/TypeScript#64700](https://github.com/microsoft/TypeScript/issues/64700)).                                                       |

The server's macros ask TypeScript 6. Having them ask 7.1 is [PEP-072](PEP-072-macros-on-typescript-7.md)'s Wave 5.

### Wave 2 as built

`check`, `build` and `watch`, `emitDeclarations()` and the bundler plugin's `strict` check use the project's 7.1. `fix` and `expand` still check with 6.0, and so do the editor and projects on 7.0.

Compared with TypeScript 6's `--check=expanded` on the corpus, the examples, fourteen of typesugar's own packages and the remeda, neverthrow and dinero ports:

- **Errors.** These projects get the same errors from both. In the corpus four differ in wording, order or column, and one does in neverthrow.
- **JavaScript** does the same. The text can differ: 7.1 leaves out a redundant `export {}` in a file with an import and an import used only for a `const enum`, keeps the `/** @impl … */` comments in a companion that `@derive` makes, and puts its helpers in another order.
- **`.d.ts`.** Seven files differ, each in how 7.1 prints a type.
- **Source maps** lead where TypeScript 6's do or, in a few places, to the text as written where they led to a line near it. Generated names in `sql` templates move.
- **`watch`.** An edit takes this long, against the default `watch` on 6.0:

| Project              | Wall, 6.0 | Wall, 7.1 | CPU, 6.0 | CPU, 7.1 |
| -------------------- | --------- | --------- | -------- | -------- |
| 60 files             | 1,035 ms  | 1,235 ms  | 1,410 ms | 1,560 ms |
| 60 files, writing    | 1,151 ms  | 1,655 ms  | 1,290 ms | 2,260 ms |
| `fp-domain`          | 370 ms    | 372 ms    | 310 ms   | 360 ms   |
| `fp-domain`, writing | 403 ms    | 398 ms    | 370 ms   | 380 ms   |

An edited file, and each file that imports it, directly or not, is expanded again. 7.1 gets only the texts that changed.

7.1's API writes whatever it is asked for, so typesugar leaves out what `tsc` doesn't write: an output that would replace a file of the project (TS5055), and one that two files share (TS5056). If the process of 7.1 has ended since the last check, typesugar starts another. If it ends during one, that run fails with TS9706 and the next starts another.

## Newer language features

Runtime support is from tests on Node 22 and 26, Chrome, Firefox and WebKit; the [report](reviews/2026-12-ts71/report.md#newer-language-features) has the full table.

| Feature                                | Verdict            | Why                                                                                                                                                                                                                                                                       |
| -------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `using`, `await using`                 | **Extend**         | Runs in Node 26 and the browsers, not Node 22; esbuild can lower it. It already works inside contracts, `match` and generic functions. A comprehension has no way to close what it opens ([below](#await-using-steps-in-comprehensions)).                                 |
| `erasableSyntaxOnly`                   | **Fix a conflict** | A project with this option on gets TS1294 at `@impl` under `check`, and at `@derive` too under `check --strict`, because the companion is a `namespace`. PEP-060 item 3 makes the strict check the default ([below](#derive-and-impl-under-erasablesyntaxonly)).          |
| Import attributes for macro activation | Ignore             | Node throws on an attribute it doesn't know. PEP-064 rejected it for the same reason.                                                                                                                                                                                     |
| Text, bytes and JSON imports           | Ignore for now     | Text doesn't work in Node or Firefox, and bytes only in bundlers. `includeStr` and `includeBytes` work everywhere, because they leave nothing to load. JSON works everywhere but still widens `"admin"` to `string`, so typing a file's contents stays a job for PEP-067. |
| `import source` for WebAssembly        | Not yet            | Node 24 and later (tested on 26), and no browser. TypeScript 6 can neither parse nor generate it, so files with macros can't use it. It doesn't check the module's exports ([below](#typed-imports-of-wasm-files)).                                                       |
| `Promise.allKeyed`                     | Wait               | No runtime tested has it. When Node does, `std`'s `props` helper can go, and `par:` could use it.                                                                                                                                                                         |
| `Iterator.zip`                         | Wait               | In the browsers but not in Node. `std`'s array `zip` stays.                                                                                                                                                                                                               |
| `import defer`                         | Ignore             | Only WebKit runs it.                                                                                                                                                                                                                                                      |
| `isolatedDeclarations`                 | **Fix a conflict** | A `@typeclass` that is exported with instances in its own file gets a companion whose getters have no type, so a library with this option on gets TS9009 ([below](#typeclass-under-isolateddeclarations)).                                                                |
| Node's type stripping                  | Nothing to do      | Source with macros has to be expanded first, which typesugar's Node loader does.                                                                                                                                                                                          |

**Retire from `std`** (S, together with PEP-070's removals), because Node 22 already has them: `createDeferred` (`Promise.withResolvers`), `groupBy`
(`Object.groupBy`) and the seven set functions such as `setUnion` (`Set.prototype.union`).

### `await using` steps in comprehensions

A comprehension that opens a connection can't close it when a later step fails. Today a `using` step is an error. The new step, with the `seq:` label that PEP-070
keeps:

```typescript
const count = seq: {
  conn << connect("db");
  await using _ = conn;
  rows << conn.query("select 1");
} yield: rows.length;
```

It would expand to code that closes the connection when the last step settles, also on failure:

```typescript
const count = connect("db").then(async (conn) => {
  await using _ = conn;
  return await conn.query("select 1").then((rows) => rows.length);
});
```

That output runs correctly on Node 26 and type-checks on 7.1; the macro isn't written.

The first version is for `Promise` in `seq:` only. Everything else is a compile error:

| Form                             | Why not                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `using` instead of `await using` | Not needed: `await using` also closes objects that have only `Symbol.dispose`                             |
| `par:`                           | If one of two opens fails, the one that succeeded is never closed                                         |
| `Option`, arrays                 | `await using` needs an async function, and these are not async                                            |
| `Effect`, `IO`                   | The connection would close before the work runs. The error names Effect's own `Scope`, or fp's `Resource` |

**Done when** the resource is still open while later steps and the `yield` run, a failing step still closes it, two resources close in reverse order, and each form in the table reports its error.

### `@derive` and `@impl` under `erasableSyntaxOnly`

```typescript
/** @derive(Eq) */
interface Point {
  x: number;
  y: number;
}
// check --strict: error TS1294: This syntax is not allowed when 'erasableSyntaxOnly' is enabled.
```

An `@impl` instance gets the same error, under the default `check` as well. The option asks people not to write such syntax, and the user didn't. So [#258](https://github.com/typesugar/typesugar/pull/258) drops TS1294 on code a macro generated, and still reports it on code the user
wrote. **Done when** the check corpus covers `@derive`, `@impl`, a `namespace` and an `enum` the user wrote, and a constructor with `public x: number` in a class that has a `@derive`.

### `@typeclass` under `isolatedDeclarations`

```typescript
export const Eq = {
  get number() {
    return eqNumber;
  }, // error TS9009: At least one accessor must have an explicit type annotation
};
```

This is generated code, so the macro should write the type: `get number(): Eq<number>`. [#240](https://github.com/typesugar/typesugar/pull/240) does that, and the same for `@impl` companions. **Done when** `std`'s `typeclasses/index.ts` builds with the option on without TS9009 (it has 49 today), and its `.d.ts` is unchanged.

## WebAssembly

### The compiler as WebAssembly

7.1 has an experimental WebAssembly build, which Microsoft publishes as `@typescript/typescript-wasip1-wasm`. It runs inside the Node process or a browser worker, so a question doesn't
have to go to another process. It still costs more, except for a repeated check:

|                                                        | TypeScript 6 | 7.1, native  | 7.1, WebAssembly |
| ------------------------------------------------------ | ------------ | ------------ | ---------------- |
| CPU, 1,000 macro calls that ask one question at a time | 0.2-0.4 s    | 0.6-1.0 s    | 2.9-3.2 s        |
| CPU, first check of 60 expanded files                  | 7.1 s        | 0.65 s       | 13.8 s           |
| CPU, second check in the same process                  | 5.2 s        | not measured | 3.5 s            |
| Peak memory                                            | 0.72 GB      | 0.13 GB      | 0.89 GB          |

**The playground page** compiles and checks on a server today. Native 7.1 there is the cheaper way to move it, once Wave 2 is done. In a browser the WebAssembly build could do the checking, with TypeScript 6
beside it for the macros. That is a further 13.6 MB to download, and a check that took about a second in Chrome and WebKit took over 40 seconds in Firefox.

### Typed imports of `.wasm` files

This is use case 2 of [PEP-061](https://github.com/typesugar/typesugar/pull/112) (build-time binding checks), and work on it belongs there. A prototype macro reads the file when the project builds, and
compares its exports with an interface the user wrote:

```typescript
interface Physics {
  add(a: number, b: number): number;
}
const physics = await wasmModule<Physics>("./physics.wasm")({ env });

physics.ad(1, 2); // error TS2339
physics.add("1", 2); // error TS2345
```

Both errors come from the default `check`. If the interface doesn't match the file, the error says what the file has: `"add_wide" doesn't match ./physics.wasm, where it is (i64, i64) -> i64`. The output runs on
Node 22 and 26 and in Chrome, Firefox and WebKit, because it doesn't use `import source`.

A core WebAssembly signature holds only numbers (`i64` is a `bigint`) and opaque references. So the check can't tell an `i32` from an `f64`, or a handle to a body from a handle to a shape. Strings and records need
wasm-bindgen's `.d.ts`, or the WIT description of a WebAssembly component.

**PEP-061's order stands:** Rapier first, SIMD kernels second. 7.1 changes neither the speed of WebAssembly nor the cost of calling it. The report lists
[what the prototype means for that PEP](reviews/2026-12-ts71/report.md#what-this-means-for-pep-061).

## Risks

- **Newer syntax.** Each TypeScript 7 release can add syntax and options that TypeScript 6 doesn't know. Waves 1 and 2 cover options, and files without macros. Files with macros stay
  at TypeScript 6's syntax.
- **TypeScript 6 won't be maintained for ever**, and B depends on it. [PEP-072](PEP-072-macros-on-typescript-7.md) makes typesugar depend on less of it, but its parser, node factory and printer stay. Replacing those is not planned.
- **Two compilers can disagree.** Macros see types as 6.0 computes them, and the check uses 7.1. [Wave 2](#wave-2-as-built) lists where their errors and output differ. The largest test had about 20,000 lines, and most of them were copies. The
  check is on the final text, so a disagreement shows as an error or a poorer expansion, not as unchecked code.
- **The 7.1 API is new.** 7.0 had only an unstable one, and a minor release could change it. typesugar uses a small part (snapshots, diagnostics, emit), in one file.
- **Editor work could grow.** The prototypes used a scripted client, not VS Code. There, rename can't start where TypeScript's own server refuses it
  ([microsoft/TypeScript#64700](https://github.com/microsoft/TypeScript/issues/64700), open). Each edit also has to be expanded before 7.1 can check it, which took about 0.5 s of CPU on 60 files, against 0.2 s for the check itself.
- **Project references** aren't supported today. 7.1 has a build API that accepts substituted text, which could make them possible later.

## Not covered

- [What was not tested](reviews/2026-12-ts71/report.md#not-tested): VS Code itself, Windows and Linux, and projects over about 20,000 lines.
