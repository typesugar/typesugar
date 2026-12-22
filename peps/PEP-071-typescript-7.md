# PEP-071: TypeScript 7 and Newer Language Features

**Status:** Draft (decisions D1–D6 pending)
**Date:** 2026-12-22
**Author:** Claude (with Dean Povey)
**Related:** [PEP-060](PEP-060-architecture-for-1.0.md) (item 3, checking the expanded program; D4 and D5, the TypeScript strategy),
[PEP-047](PEP-047-remove-sts.md) (`.sts` removed), [PEP-055](PEP-055-macro-package-discovery.md) (macro approval),
[PEP-061](PEP-061-wasm-and-rust-backed-libraries.md) (WebAssembly), [PEP-067](https://github.com/typesugar/typesugar/pull/113) (schema providers),
[PEP-070](https://github.com/typesugar/typesugar/pull/146) (one form per feature)
**Diagram:** [flow](PEP-071-typescript-7-flow.html) (open in a browser; click a step)
**Evidence:** [test report and prototypes](reviews/2026-12-ts71/report.md)

## Summary

typesugar can support TypeScript 7.1 projects, on plain `.ts` files. Macros keep running on typesugar's own copy of TypeScript 6. The
project's TypeScript 7.1 then checks the expanded text and writes the JavaScript and `.d.ts`. A prototype does this today for all six dry-run
examples: the same errors, at the same places in the source, and programs that print the same output.

- **It needs a new decision on the editor.** PEP-060 D5 chose content mappers for TypeScript 7. They can't be used on `.ts` files: 7.1 refuses to
  register that extension. The replacement proposed here is a language server that sits in front of TypeScript's own.
- **It is about compatibility, not speed.** CPU time is 1-16% below today's `check --strict`, because most of the work is still TypeScript 6
  answering the macros' questions.
- **It is urgent for new users.** `typescript@latest` is 7.1.2, and `npm i typescript typesugar` fails.

Of the newer language features, two need work now (`using` in comprehensions, and `erasableSyntaxOnly`, which breaks `@derive`). The rest are not
ready in Node or don't replace anything typesugar does.

## Three ways to support TypeScript 7

|                                         | A. Content mapper                                  | **B. Check the expanded text**                                | C. Macros on the 7.1 API                                 |
| --------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------- |
| How it works                            | `tsc` asks typesugar for each file's expansion     | typesugar expands with TypeScript 6 and hands the text to 7.1 | typesugar drops TypeScript 6, and macros query 7.1       |
| Plain `.ts` files                       | **No.** Needs an extension such as `.sts`          | Yes                                                           | Yes                                                      |
| Errors in the right place (21 expected) | 17                                                 | 20, as today                                                  | Not built                                                |
| A macro error                           | Hides every other error in the project             | Reported beside the others, as today                          | Not built                                                |
| JavaScript output                       | None for mapped files                              | Yes, same behaviour as today's                                | Not built                                                |
| Editor                                  | Works; stale when another file has unsaved changes | Works through a language server of our own                    | The same language server                                 |
| CPU against `check --strict` today      | Not measured                                       | 1-16% less                                                    | At most about 2.5 times less (estimate from one profile) |
| Size                                    | L, plus setup in every tool a project uses         | M for the command line, L for the editor                      | XL                                                       |
| **Verdict**                             | **No**                                             | **Do this**                                                   | **Later, if a trial passes**                             |

**Why C isn't first.** It works: three macros rewritten for the 7.1 API gave identical output, and used less CPU than on TypeScript 6 once their
questions were batched. Asked one at a time, as every macro does now, they used 2 to 3 times more. So C means changing how every macro asks for types.
It also needs a layer over 7.1's node factory, where 40 of the functions typesugar uses take different parameters. B is needed for C anyway, because
C's output goes through the same check.

## How it works

1. **Expand.** The engine reads the project with its own TypeScript 6.0.x, runs the macros, and prints each changed file with a map back to the source.
   Which macro packages may run is decided here, as today (PEP-055).
2. **Check.** `checkExpandedProgram` (PEP-060 item 3) gives the expanded text to the project's TypeScript. On 7.1 that is a snapshot with a file-system layer: the
   expanded files replace the ones on disk, and nothing is written. On 5.9 and 6.0 it is `ts.createProgram`, as today.
3. **Report.** The errors go through the same eight rules as today (mapping, generated code, `@ts-expect-error` and so on), so the project's
   TypeScript version doesn't change what typesugar reports.
4. **Write.** The JavaScript and `.d.ts` come from the program that was checked.

Bundlers and the ESLint plugin use only step 1, so they need nothing from 7.1 (the bundler plugin's `strict` option adds steps 2 and 3). In the editor, a `typesugar lsp` command starts `tsc --lsp`, gives it the expanded text
of each open file, and maps positions both ways.

## Decisions

| #      | Question                                                  | Recommendation                                                                                                                                                                    | Alternative, and why not                                                                                                                                                                     |
| ------ | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | How typesugar supports TypeScript 7                       | B: expand on TypeScript 6, check and write on the project's 7.1.                                                                                                                  | Wait for C, and stay on TypeScript 6 until then. Less to build, but new projects can't install typesugar meanwhile.                                                                          |
| **D2** | The editor on TypeScript 7 (replaces PEP-060 D5's answer) | `typesugar lsp`, a language server in front of `tsc --lsp`, for plain `.ts`. The tsserver plugin stays for TypeScript 5.9 and 6.                                                  | No editor support on 7: users keep their editor on TypeScript 6 while they build with 7. That costs nothing and may be enough for a first release, but the two versions can disagree.        |
| **D3** | Bring back a typesugar file extension                     | No. See [the trade-off](#d3-the-trade-off-on-a-file-extension).                                                                                                                   | `.sts` with a content mapper. `tsc --noEmit` and any 7.1 editor would then work with no language server of ours.                                                                             |
| **D4** | Which TypeScript the engine runs on                       | Its own 6.0.x, installed with typesugar, whatever the project has. Projects can then use 6.0 or 7.1. 5.9 stays supported if Wave 1 shows the same results with the engine on 6.0. | The project's own when it is 5.9 or 6.0, and ours only on 7. No second compiler for those projects, but two setups to test, and an ordinary `import "typescript"` can't choose between them. |
| **D5** | Before or after 1.0                                       | Waves 1 and 2 before 1.0, the editor (Wave 3) in the first release after. A 1.0 that can't be installed beside `typescript@latest` would look broken.                             | All after 1.0. It keeps 1.0 smaller, and the peer range could still be widened later without a breaking change.                                                                              |
| **D6** | Which language features to build                          | `using` steps in comprehensions, and `@derive` under `erasableSyntaxOnly`. See [the table](#newer-language-features).                                                             | Only the `erasableSyntaxOnly` fix, which is a defect. `using` steps are new syntax to document and support.                                                                                  |

### D3: the trade-off on a file extension

PEP-047 removed `.sts` so that source files are ordinary TypeScript. A content mapper is the one thing that would now make an extension worth more than it was.

|                              | Plain `.ts` (recommended)                    | `.sts` with a content mapper                                                                                                     |
| ---------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `tsc --noEmit` on the source | Reports errors in code that macros change    | Works, with `--runExternalCode`                                                                                                  |
| Editors                      | Need `typesugar lsp`                         | Any 7.1 editor that allows mappers to run                                                                                        |
| Other tools                  | Read `.ts` as always                         | Node, tsx, esbuild, Vite and Prettier fail until configured. oxlint and Biome don't check the file, and ESLint skips it silently |
| Imports                      | As always                                    | Must say `./file.sts`                                                                                                            |
| Errors                       | typesugar's rules apply                      | They don't: 4 of 21 expected errors are lost or moved, 15 false ones appear, and one macro error hides the rest                  |
| JavaScript                   | From `typesugar build` or the bundler plugin | The same: `tsc` writes none for `.sts`                                                                                           |
| Moving existing code         | Nothing to do                                | Rename every file that uses a macro, and its imports                                                                             |

## Plan

Each wave is one pull request into `main` with a changeset, and updates the docs, examples and templates it affects.

| Wave                                          | Size       | What                                                                                                                                                                                                                                                                                                                        | Done when                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Install beside TypeScript 7**            | M          | The packages that run macros depend on `"typescript": "npm:@typescript/typescript6@…"` instead of a peer. The project's `typescript` becomes an optional peer, `>=5.9 <8`. The version guard tests the engine's copy. `doctor`, `init`, the templates and the TypeScript 7 docs change with it. Checking still runs on 6.0. | A new project on 7.1.2 installs with npm, pnpm and yarn, and `check`, `build` and the Vite plugin work. There is one 6.x compiler in `node_modules`. A macro package from outside the repository works. The check corpus gives the same results on 5.9 projects as before; if it doesn't, 5.9 is dropped (D4). The tsserver plugin works when the editor's TypeScript isn't the engine's. |
| **2. Check and write with the project's 7.1** | M          | `checkExpandedProgram` takes program B from either API. `check`, `build` and `watch` use the project's compiler. Starts after PEP-060 item 3 W3, which makes `build` write from program B.                                                                                                                                  | The corpus and examples give the same errors on 5.9, 6.0 and 7.1, except for listed differences. The built programs print the same output. `watch` reuses the snapshot, and a one-file edit costs no more CPU than on 6.0. CI runs it on Linux and Windows. One of the case-study forks passes its own tests.                                                                             |
| **3. Editor on 7.1**                          | L          | `typesugar lsp`. Start with how VS Code launches it, above all on Windows, where it must be an `.exe`. Rename refuses an edit that isn't on text the user wrote, and handles names that `let:` and `match` bind.                                                                                                            | The editor integration suite passes against it. It works in VS Code and one other editor, with two projects in one workspace. No macro package runs that the user hasn't approved, or in a workspace VS Code doesn't trust.                                                                                                                                                               |
| **4. Language features**                      | S, S, M    | Three separate pull requests: the `erasableSyntaxOnly` fix, the wrong TS9602 reason, and `using` steps. Independent of Waves 1-3.                                                                                                                                                                                           | See [the table](#newer-language-features).                                                                                                                                                                                                                                                                                                                                                |
| **5. Trial of macros on 7.1**                 | M, then XL | Move the macros that ask most (extension methods, operators) to batched questions, behind functions with TypeScript 6's signatures, with program A on 7.1. Measure on a large project. Only if Wave 2's users find `check` too slow.                                                                                        | Go on only if the trial cuts CPU for a whole `check` by at least half, with the same output on the corpus. Otherwise stop, and record why.                                                                                                                                                                                                                                                |

A CI job should run the check corpus against `typescript@next` from Wave 2 on, because the API is new.

## Newer language features

What each runtime supports was tested, not taken from release notes; the [report](reviews/2026-12-ts71/report.md#newer-language-features) has the full table.

| Feature                                | Verdict            | Why                                                                                                                                                                                                                                                                       |
| -------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `using`, `await using`                 | **Extend**         | Runs in Node 26 and the browsers tested, not Node 22; bundlers can lower it. It already works inside contracts, `match` and generic functions. A comprehension has no way to close what it opens ([below](#using-steps-in-comprehensions)).                               |
| `erasableSyntaxOnly`                   | **Fix a conflict** | A project with this option on gets TS1294 at every `@derive` under `check --strict`, because the companion is a `namespace`. PEP-060 item 3 makes that check the default ([below](#derive-under-erasablesyntaxonly)).                                                     |
| Import attributes for macro activation | Ignore             | Node throws on an attribute it doesn't know. PEP-064 rejected it for the same reason.                                                                                                                                                                                     |
| Text, bytes and JSON imports           | Ignore for now     | Text doesn't work in Node or Firefox, and bytes only in bundlers. `includeStr` and `includeBytes` work everywhere, because they leave nothing to load. JSON works everywhere but still widens `"admin"` to `string`, so typing a file's contents stays a job for PEP-067. |
| `import source` for WebAssembly        | Adopt in PEP-061   | Node 26 only. TypeScript types the module but doesn't check its exports, so PEP-061's build-time check is still worth having. Generated code should use it only when the target is Node 26.                                                                               |
| `Promise.allKeyed`                     | Wait               | No runtime tested has it. When Node does, `std`'s `props` helper can go, and `par:` could use it.                                                                                                                                                                         |
| `Iterator.zip`                         | Wait               | In the browsers but not in Node. `std`'s array `zip` stays.                                                                                                                                                                                                               |
| `import defer`                         | Ignore             | Only WebKit runs it.                                                                                                                                                                                                                                                      |
| `isolatedDeclarations`                 | Nothing found      | No conflict in the examples, which export little. Wave 2 should run it on `std`.                                                                                                                                                                                          |
| Node's type stripping                  | Nothing to do      | Source with macros has to be expanded first, which typesugar's Node loader does.                                                                                                                                                                                          |

**Retire from `std`** (S, in PEP-070's removal wave), because Node 22 and the language already have them: `createDeferred` (`Promise.withResolvers`), `groupBy`
(`Object.groupBy`) and the seven set functions such as `setUnion` (`Set.prototype.union`).

### `using` steps in comprehensions

A step that opens a connection has no way to close it when a later step fails. Today `let:` rejects a `using` step with an error. Proposed, with PEP-070's label:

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

That output runs correctly on Node 26 and type-checks on 7.1; the macro isn't written. A lazy type such as Effect or `IO` would close the connection before
the work runs, so the step must be an error for a type that has no typeclass instance saying how to do it. **Done when** a failing step still
closes the resource, two resources close in reverse order, and `Effect` without an instance is a compile error that names Effect's own `Scope`.

`@derive(Disposable)`, which would write a class's `[Symbol.dispose]` from its fields, was considered. By hand it is one `using` line per field, so it isn't
worth a macro.

### `@derive` under `erasableSyntaxOnly`

```typescript
/** @derive(Eq) */
interface Point {
  x: number;
  y: number;
}
// check --strict: error TS1294: This syntax is not allowed when 'erasableSyntaxOnly' is enabled.
```

The option asks people not to write such syntax. The user didn't. So TS1294 inside generated code should be dropped, and still reported for a `namespace` or `enum`
the user wrote. **Done when** both cases are in the check corpus.

The larger change, a `const` for an interface and a static member for a class, would make expanded code run in Node without a build. It isn't needed
for the fix, and nobody has asked for it.

## Risks

- **The 7.1 API is new.** 7.0 had only an unstable one, and a minor release could change it. typesugar uses a small part (snapshots, diagnostics, emit), in one file.
- **Two compilers can disagree.** Macros see types as 6.0 computes them, and the check uses 7.1. No case was found in the corpus or the examples, but they are small. The
  check is on the final text, so a disagreement shows as an error or a poorer expansion, not as unchecked code.
- **TypeScript 6 won't be maintained for ever.** B depends on it for as long as macros run on it. That is the main reason to do the Wave 5 trial even if speed
  is fine.
- **Macro authors import `typescript` too.** Their packages need the same 6.x copy, or nodes come from two compilers. Wave 1 has to settle how a macro package declares it.
- **Editor work could grow.** The prototype handled four files and a scripted client. Large projects, project references and unsaved edits across files are the unknowns.

## Not covered

- What was not tested is listed [in the report](reviews/2026-12-ts71/report.md#not-tested): real projects, `.tsx`, `--watch` on 7.1, Windows, VS Code itself.
- The playground. 7.1's WebAssembly build runs in process, but used 4 to 16 times the CPU of the native one and up to 1.1 GB, so the playground stays on TypeScript 6.
