# PEP-072: Macros on TypeScript 7.1's Type Checker

**Status:** Accepted (D1–D3 accepted by Dean on 24 December 2026). Waves 1 to 4 are built
**Date:** 2026-12-24
**Author:** Claude (with Dean Povey)
**Related:** [PEP-071](PEP-071-typescript-7.md) (TypeScript 7 support; this replaces its Wave 5), [PEP-060](PEP-060-architecture-for-1.0.md) (item 3, checking the expanded program), [PEP-069](PEP-069-contract-facts.md) (refined types)
**Diagram:** [flow](PEP-072-macros-on-typescript-7-flow.html) (open in a browser; click a step)
**Evidence:** [measurements and prototype](reviews/2026-12-ts71-macros/README.md)

## Summary

Macros can use TypeScript 7.1's type checker without being rewritten. TypeScript 6 keeps parsing source files, building nodes and printing. Only the checker is replaced, by an object with TypeScript 6's shape that asks 7.1 for each answer (the **checker layer**).

A prototype expanded 24 projects with today's macros, unchanged. The code and the source maps are identical on all of them, and the diagnostics on 23. The 24th, the check corpus, gets four extra warnings, from a place in typesugar that builds a second TypeScript 6 program out of the first ([Wave 3](#plan) changes it). Six of the projects have no file that a macro changes, so they test the cost and little else.

The cost is compared with PEP-071 Wave 2, the accepted plan: macros on TypeScript 6, their output checked by 7.1.

- **CPU, expanding and checking a project:** 19 projects use the same or less, by up to 37% where there are macros. Five use 7–13% more.
- **Wall time:** lower on 12 projects and higher on 12, by up to 66%.
- **One edit, after the first:** nine projects use more CPU, by up to 34%. Wall time is higher on 13, by up to about 0.14 s at the median and 0.29 s in the worst round.

The goal was no more CPU than PEP-071 Wave 2, so five projects miss it. The check for refined types accounts for that on four of them, and [Wave 4](#plan) makes it ask less. Edits need more than that: with that check off, they still cost more on `fp-domain` and the 60 files, because every edit starts with nothing remembered. So the layer is an option, off by default, and TypeScript 6 stays the default engine. That can change only when a whole check and an edit are both at least as fast as with PEP-071 Wave 2, and Dean decides it then ([D2](#decisions)).

It has two limits:

- **typesugar still needs TypeScript 6**, to parse, build nodes and print.
- **A file with macros can't use syntax newer than 6.0**, for the same reason.

## Ways to make macros fast on 7.1

7.1's checker runs in another process, so every question is a message. The table has the cost for a 16-file project, expanded and then checked, relative to PEP-071 Wave 2 run at the same time (the median of three pairs, ten for the last "Yes" row). CPU is Node's and `tsc`'s together. Each "+" row includes the rows above it. Each row was run against its own baseline, at a load of 11–21, so a difference of a few hundredths means little.

| Option                                                                                            | CPU                                            | Wall time         | Macro code that changes                      | Use it  |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------- | -------------------------------------------- | ------- |
| Macros on TypeScript 6, check on 7.1 (PEP-071 Wave 2)                                             | 1                                              | 1                 | None                                         | Default |
| Layer, nothing remembered                                                                         | 2.35                                           | 3.23              | None                                         | No      |
| Layer, each answer remembered for the snapshot                                                    | 1.33                                           | 1.61              | None                                         | **Yes** |
| + names in scope without sending every DOM global each time, and less garbage collection in `tsc` | 1.19                                           | 1.50              | None                                         | **Yes** |
| + declaration files parsed only when something reads their syntax                                 | 1.11                                           | 1.30              | None; typesugar's whole-program scans change | **Yes** |
| + the usual questions about a file asked in one message                                           | 1.01                                           | 1.12              | None                                         | **Yes** |
| + a type's properties fetched as a list when a second one is looked up                            | 1.00 (nearly halves `contracts`' messages)     | 1.13              | None                                         | **Yes** |
| Replay: run a macro, collect its unanswered questions, ask them together, run it again            | Not built                                      | Not built         | Must be safe to run twice                    | Not now |
| Macros that yield their questions to a scheduler                                                  | Not built                                      | Not built         | Every macro, third-party ones too            | No      |
| Two processes with half the files each                                                            | 65% more instructions than one, expansion only | 10% less than one | None                                         | No      |
| 7.1 in the same process, as WebAssembly                                                           | 14 times native 7.1                            | Not measured      | None                                         | No      |

The WebAssembly figure is for 1,000 macro calls whose questions go in batches, as the layer sends them, and compares CPU with native 7.1, not with Wave 2. It is 3.8 times when the calls ask one question at a time, because native 7.1 then pays for each message, and 21 times for the first check of 60 expanded files ([PEP-071](PEP-071-typescript-7.md#the-compiler-as-webassembly)).

All the layer's rows check the expanded text in the `tsc` that answered the macros, which the plan adds in Wave 4. The layer as Wave 2 leaves it, with a `tsc` of its own for the check and without the lazy program, costs more: 1.13 instead of 1.01 on the 16 files, 0.98 instead of 0.87 on `std` and 1.12 instead of 1.09 on `fp`, all measured in one session on a quieter machine.

Two costs remain:

- **A message costs Node more than it costs `tsc`.** On `fp`, Node uses about as much CPU as it does with TypeScript 6's checker in it, and `tsc` comes on top. So only fewer messages help.
- **`tsc` answers a batch one question at a time**, on one checker for each project. Batches save the wait between messages, not `tsc`'s work.

Replay stays possible as a later step inside the layer. Its limit is that questions depend on earlier answers, up to eight deep, so a macro could run up to eight times.

## Results by project

Expanding and checking each project, relative to PEP-071 Wave 2: the median of ten pairs, with the range for CPU. One pair ran at a time, in two sessions on a machine with other work (load 11–21 on 18 cores). "Edit" is a line added to one file, which is then expanded and checked again: the mean of four edits, after one that isn't counted. Both engines use 7.1's own `lib` files for the check. `GOGC=200` ([D3](#decisions)) is set for the layer only.

| Project                        | Files | Changed by macros |              CPU | Wall time | Edit, CPU |          Edit, wall |
| ------------------------------ | ----: | ----------------: | ---------------: | --------: | --------: | ------------------: |
| neverthrow's consumer          |     7 |                 2 | 0.62 (0.60–0.64) |      0.70 |      0.85 | 1.06 (145 → 156 ms) |
| `units`                        |     4 |                 0 | 0.62 (0.61–0.67) |      0.65 |      0.48 |   0.56 (60 → 35 ms) |
| `effect-service` example       |     1 |                 1 | 0.63 (0.61–0.68) |      0.63 |      1.02 | 1.11 (228 → 237 ms) |
| `graph`                        |    19 |                 1 | 0.69 (0.67–0.71) |      0.82 |      0.53 |  0.76 (128 → 95 ms) |
| `parser`                       |    14 |                 1 | 0.70 (0.68–0.73) |      0.83 |      0.72 |  0.88 (104 → 94 ms) |
| remeda `stage-2`               |     3 |                 2 | 0.77 (0.75–0.82) |      0.80 |      0.81 | 0.92 (223 → 188 ms) |
| `sql`                          |    18 |                 0 | 0.80 (0.78–0.82) |      0.98 |      0.71 |  0.94 (99 → 101 ms) |
| `math`                         |    17 |                 5 | 0.83 (0.81–0.87) |      1.01 |      0.73 | 0.93 (111 → 107 ms) |
| `parser-compiler` example      |     1 |                 0 | 0.84 (0.81–0.87) |      0.92 |      0.84 |   0.83 (36 → 31 ms) |
| `data-pipeline` example        |     1 |                 1 | 0.84 (0.83–0.85) |      0.92 |      0.79 | 1.14 (141 → 158 ms) |
| Rewritten syntax               |     3 |                 3 | 0.86 (0.84–0.88) |      0.91 |      1.11 |   1.37 (64 → 90 ms) |
| `scientific-computing` example |     1 |                 0 | 0.86 (0.84–0.88) |      0.94 |      0.71 |   0.80 (37 → 32 ms) |
| dinero's operators demo        |     3 |                 2 | 0.86 (0.85–0.89) |      0.95 |      0.64 |   0.66 (35 → 23 ms) |
| `validate`                     |    10 |                 2 | 0.87 (0.85–0.90) |      1.18 |      1.06 | 1.02 (122 → 124 ms) |
| `effect`                       |    22 |                 0 | 0.88 (0.86–0.92) |      1.11 |      0.83 | 1.01 (232 → 234 ms) |
| `std`                          |    62 |                 2 | 0.89 (0.88–0.91) |      1.18 |      0.88 | 0.93 (171 → 153 ms) |
| `rest-api` example             |     1 |                 1 | 0.95 (0.93–0.97) |      1.08 |      1.15 | 1.60 (176 → 288 ms) |
| Documentation examples         |    33 |                32 | 1.00 (0.98–1.02) |      1.07 |      0.75 | 0.79 (181 → 142 ms) |
| 16 files copied from examples  |    16 |                16 | 1.00 (0.98–1.02) |      1.12 |      1.12 | 1.24 (294 → 376 ms) |
| `contracts`                    |    53 |                 0 | 1.07 (1.02–1.15) |      1.55 |      1.04 | 1.40 (185 → 271 ms) |
| `fp-domain` example            |     1 |                 1 | 1.09 (1.05–1.16) |      1.25 |      1.34 | 1.72 (186 → 324 ms) |
| Check corpus                   |    34 |                25 | 1.12 (1.06–1.16) |      1.43 |      1.19 | 1.32 (102 → 129 ms) |
| 60 files copied from examples  |    60 |                60 | 1.13 (1.10–1.16) |      1.29 |      1.21 | 1.27 (438 → 569 ms) |
| `fp`                           |    64 |                19 | 1.13 (1.05–1.19) |      1.66 |      0.93 | 1.11 (238 → 276 ms) |

- **The refined-types check** (`refined-routes.ts`, PEP-069) asks about every value that is passed, assigned or returned. It sends 73% of `fp`'s messages and 48% of the 60 files'. With it off in both engines (five pairs), CPU is 0.88 on `contracts`, 0.89 on `fp`, 0.96 on `fp-domain`, 1.00 on the 60 files and 1.08 on the corpus. Wall time is still 1.10–1.35.
- **An edit takes longer** where macros ask a lot, because each new snapshot starts with nothing remembered. With the refined-types check off, an edit still costs more CPU on `fp-domain` (1.36 times) and on the 60 files (about 1.3 times, less well known: five pairs). Only answers carried over from the last snapshot can change that.
- **Memory** moves from Node to `tsc`. The 16 files used 535 MB in Node and 301 MB in `tsc`, against 625 and 156. `fp` used 531 and 325, against 467 and 227.

## How it works

1. **Read the project.** The engine rewrites comprehensions and higher-kinded types in the source text, as today. It gives those texts to 7.1 as files laid over the ones on disk. 7.1 opens the project and returns a **snapshot**: one fixed state of the files and the program over them.
2. **Make program A**, the program macros query. Its file list, module resolution and file facts come from 7.1. TypeScript 6 parses the project's own files. A declaration file is parsed when something reads its syntax.
3. **Answer questions.** `program.getTypeChecker()` returns the layer. For a question about a TypeScript 6 node, the layer finds 7.1's node with the same position and kind, and asks about that. Types, symbols and signatures come back as objects with TypeScript 6's fields and flag numbers. One 7.1 object always gives the same object, so `===` works as it does today (with one exception: inside a distributive conditional type, 7.1 has another object for the type parameter than for its declaration). Each answer is remembered until the next snapshot. Before a file is expanded, one message asks for the symbol, type and signature of its names, expressions and calls. A node a macro made, which 7.1 has never seen, gets what TypeScript 6 gives for it: its error type.
4. **Expand and print**, with TypeScript 6's factory and printer, unchanged.
5. **Check.** PEP-071 Wave 2 gives the expanded text to 7.1. Here that is an update of the same snapshot in the same process, so 7.1 doesn't read the declaration files again. On the 16 files the check then takes a sixth of the instructions.

A macro asks `ctx.typeChecker` and `ctx.program` as it does now. Third-party macros get the same objects, so they need no change unless they use compiler internals.

## Decisions

| #                 | Question                      | Decision or recommendation                                                                                                                                                                                                                                                                                                                                 | Alternative, and why not                                                                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D1** (accepted) | How much of TypeScript 6 goes | Only the checker.                                                                                                                                                                                                                                                                                                                                          | All of it. It removes both limits above. But 40 factory functions take different parameters in 7.1, 26 are missing, printing has no source maps, and every macro and macro package would have to change (size XL). The layer would still be used: macros could then move to 7.1's nodes a package at a time. |
| **D2** (accepted) | Which checker is the default  | TypeScript 6. An option in `typesugar.config.ts`, off by default, turns the layer on, for projects on 7.1 only. It can become the default only if a whole check and an edit are both at least as fast as with PEP-071 Wave 2. That is a separate decision, after Wave 5. Today neither holds: a check takes longer on 12 projects of 24 and an edit on 13. | On by default for projects on 7.1. Macros and the check would then always agree about types. But five projects use more CPU, 12 take longer, and the editor and node16 projects haven't been tested.                                                                                                         |
| **D3** (accepted) | Memory or CPU in `tsc`        | Start `tsc` with `GOGC=200` (it collects garbage half as often), unless the user has set `GOGC`. Wave 4 adds `GOMAXPROCS=4` in the same way, on a machine with more than four cores. It lowers the whole check's CPU by 0.04 of PEP-071 Wave 2's on `std`, `fp` and the 16 files, and uses 27–48 MB more.                                                  | Leave Go's default. A higher number saves more CPU, but `GOGC=400` uses 270 MB more.                                                                                                                                                                                                                         |

## Plan

Each wave is one or more draft pull requests into `main`, each with an independent review. TypeScript 6 stays the default throughout, and its output must not change. The gates that name CPU or wall time mean the median of ten pairs of runs, one pair at a time, measured as above. "No more" allows 3% for a whole check and 7% for an edit, because that is how well ten pairs give the median on nine projects of ten.

| Wave                                         | Size | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Done when                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Ready on TypeScript 6** (done, #253)    | S    | What macros read of a type, symbol or signature through compiler internals (`intrinsicName`, `debugIntrinsicName`, `links.checkFlags`, `constraintType`, `getIndexType`, `createArrayType`, and the symbol of a name the checker printed) moves into one module in `@typesugar/core`. The one cache keyed by a type's internal `id` is keyed by the type. A test fails when another file reads one.                                                                                                                                                                                                                                                                                                                                                   | All suites pass, and the output is unchanged on every project above                                                                                                                                                                                                                                                           |
| **2. The checker layer** (built, #284)       | L    | The layer behind the option, with every "Yes" row of the first table except the declaration files. It covers `check`, `build`, `fix` and `expand`; [the other hosts](#which-commands-use-the-layer) come later or not at all. `typeToTypeNode` converts 7.1's nodes one by one, with the symbol each name stands for (the prototype prints and parses them). A checker method the layer lacks is an error that names it, never `undefined`. `signatureToSignatureDeclaration` and `typePredicateToString`, which macros use, exist in 7.1 and have to be added to the prototype's list. `createArrayType` doesn't exist there. Needs PEP-071 Wave 1, which finds the project's 7.1.                                                                   | A test expands the check corpus, the examples and the documentation examples with both checkers and finds no difference in code, source maps or diagnostics. Others show what the user sees when an import resolves only for typesugar (node16), when `tsc` dies, when a node has no counterpart and when a method is missing |
| **3. The lazy program** (built)              | L    | Program A from 7.1's file list, with declaration files parsed when read. Whole-program scans ask one function for a file's facts (is it a module, what does it import, does it declare something for others) instead of walking its syntax. Two places that make a TypeScript 6 program out of program A stop doing so: the `@opaque` probe (`representation-probe.ts`) asks a second snapshot, and `check` uses PEP-071 Wave 2 (`expanded-check.ts` reuses A today). Program A also answers `getSemanticDiagnostics` from 7.1: `check` asks it about code a macro discarded, and fusion's `pipe` about its own call. What each import resolved to, which `watch` compares, comes from 7.1, and `watch` starts using the layer. Needs PEP-071 Wave 2. | The same test finds no difference, the corpus's warnings included, and covers a type error inside `pipe` and one in discarded code. No whole-program scan parses a declaration file: in the prototype they account for nearly all of the 256 parsed on the 16 files. `watch` notices an import that now leads to another file |
| **4. Fewer questions, one snapshot** (built) | L    | The refined-types check asks only where a refined type can be the target, and asks in batches. The check of the expanded text updates the macros' snapshot. `watch` keeps one `tsc`. Answers about files that an edit can't affect are carried over, if that can be shown to be safe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | No project above uses more CPU than PEP-071 Wave 2, for a whole check or an edit, and none takes more than 1.25 times as long. If one does, the wave isn't done, or Dean accepts the exception by name                                                                                                                        |
| **5. The editor, and D2**                    | M    | The layer in `typesugar lsp` (PEP-071 Wave 3). Turf, a project of a few hundred files, a node16 project, a JavaScript project and one with project references. A second run with the disk cache on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The figures for D2 are in: wall time and CPU of a whole check and of an edit, for the projects above and the new ones. Dean decides the default                                                                                                                                                                               |

**Order with PEP-071.** Its Waves 1–4 don't change. Wave 1 here needs none of them, Wave 2 needs its Wave 1, and Waves 3 and 4 need its Wave 2, which Dean brought forward on 25 December 2026. D1 also changes how PEP-071 ends: typesugar keeps depending on TypeScript 6 when projects no longer do.

### Wave 2 as built

`checker: "project"` in the configuration turns the layer on ([reference](../docs/reference/config.md#checker)). `check` gives the same expanded code, errors and exit code with both checkers on 36 projects: the check corpus, the examples, the documentation examples, the 164 modules of the test that derives see every field, 13 of typesugar's packages, projects of 16 and 60 files, and code from the neverthrow, dinero and remeda ports. `project-checker.test.ts` keeps the first three that way, and compares the source maps and declarations that `build` writes too.

- **It costs more than TypeScript 6's checker until Waves 3 and 4.** The median of three pairs, load 20–50, one pair at a time, with `tsc`'s CPU counted: `units` 1.12, the corpus 1.22, the 16 files 1.23, `rest-api` 1.28, `std` 1.40, `contracts` 1.49 and `fp` 1.56 times the CPU, and 1.15 to 2.27 times the wall time. That is against the same `check` with the option off, not against PEP-071 Wave 2.
- **A union's members can be in another order,** so text made from one can be too, such as a validation message or an inferred type in a declaration. Where the order changes what code does, macros take it from the source: `Ord` for a union (#239) and now for the fields of `Omit`, `Pick` and `Record`, whose order depended on the rest of the program with TypeScript 6 as well. `Ord` refuses a type with no such order, and one whose source 7.1 doesn't show.
- **A declaration can keep a rest parameter as written,** `(...a: Parameters<typeof load>)`, where TypeScript 6 writes `(id: number)`. It means the same.
- **An unanswered question ends the command** with one error, TS9706, before it checks the expanded code or writes declarations or a cache. `build` may have written JavaScript by then, unless `noEmitOnError` is set.
- **A contract that spreads a `Set`, a `Map` or another iterable** is such a question, when what it spreads is `result` or comes from an invariant's `self`. Arrays, tuples and strings work, and so does `[...(result as Set<number>)]`.
- **7.1 doesn't say what a name in a printed type stands for.** The layer finds it among the symbols the type is made of. A name that isn't there comes from a declaration, which 7.1 repeats only where the name means the same. It reports TS9706 if two could be meant.
- **7.1 can't give the keys of a type** (`keyof` for a type the program doesn't write). So `is<…>()` refuses a mapped type whose `as` clause mentions a type parameter, also where the keys don't depend on it.
- **An extension of `User | null` isn't found further on in a `?.` chain,** as in `o?.user.label()`, where `o.user` can be `null`. 7.1 has no type to give for `User | null` without the `undefined` of the `?.`, so the call is an error, TS2339. It works when the extension takes `undefined` too, or as `o ? o.user.label() : undefined`.
- **After a syntax error the two versions can make different nodes.** A macro then gets no answer about such a node, as for one that a macro made, and the command reports the syntax error. In a file that only TypeScript 6 can't read, it is TS9706.
- **A project where 7.1 can't be given the same files and imports** falls back to TypeScript 6 with a warning. One with `moduleResolution: "node10"`, which 7.1 has removed, did too. Since Wave 3 its macros ask 7.1, which reads it as `bundler`, and the check reports 7.1's error about the option.
- **Not tested:** JavaScript projects, project references, Windows, and third-party macro packages.

### Waves 3 and 4 as built

- **Declaration files.** `check` makes program A from the project's files. A declaration file is an object with TypeScript 6's shape whose syntax is parsed when something first reads it. Its imports, and whether it is a module, come from a scan of its tokens. A search of the whole program first looks for the word it needs in a file's text, so it parses the few files that have it.
- **The `@opaque` probe and the errors in code a macro discards** come from 7.1. For a bundler plugin's `strict` check, errors in discarded code are still not reported.
- **One `tsc`, one snapshot.** The expanded text is an update of the snapshot that answered the macros. `watch` updates the same one at each edit.
- **What an edit can't change is kept.** `watch` compares each file's text and where its imports lead. A fact or an error about a file is kept when neither that file nor any it can see, by import or as a global, has changed. When a file is added, removed or resolves elsewhere, everything is asked again. What is kept is text, numbers and places in files, never an object of a checker. The graph of which file sees which is itself carried over, and only the edited files' edges are found again.
- **Questions are asked together.** The layer learns which kinds of question a run of macros asks about a file, a list of types or a union's members. At the second question of a kind it asks for the whole list in one message, or at the first when the list has 16 or fewer. In a declaration file the list stops at 256.
- **A question whose answer can't matter isn't asked.** Whether a refined type can be the target is decided from the declared type first, and a name that a file's own scopes explain needs no checker.
- **Refined values are looked for only where one can come from.** A refined type reaches a file through a name that the file declares or imports. The check follows such names through imports, exports and declarations, and skips a file that none of them reaches. An import that can't be followed by name, such as a default one, counts as reaching the file. If a global declaration has a refined type, every file is looked at.
- **What a comment names counts as an import.** An `@impl import("./point.js").Show<Point>` tag leads to a module that no `import` names, and an edit of it can change the file with the tag.
- **`watch` lists a folder again when a file in it is deleted.** macOS reports the deleted file reliably but can lose the event for its folder, which left `watch` with TS6053 for a file that was gone. This happened with TypeScript 6's checker too.
- **After an edit, only the exports that had instances are looked at again.** `parser` imports TypeScript, whose 1,268 exports were all sent again for one possible instance.
- **After an edit, what was asked before is asked again in one message.** A file that is expanded again gets the same questions as last time, but for the statements that changed. `std`'s edits took 1.09 times the CPU without it.
- **A name is asked about once.** A local name is asked about at its declaration. An imported one is asked about where it is first used as a value and where it is first used as a type, because the file doesn't say which the import is.
- **Names are looked up one at a time.** Listing every name in scope sent each DOM global. What a name stands for at some place is asked about at the file, unless something around that place can declare the name.
- **What an `@opaque` tag's type means is kept over an edit** while the file, all it can see, and every module that the tags name with `import("…")` stay the same. It is kept only where the graph of which file sees which has the link from the tag to that module, so a tag that names a module outside the program is asked about each time.
- **Calls of extensions are looked for only in files that an edit can reach.** That goes for the search before the macros run, and for methods that are still there after expansion. An edit of a file that declares something global, or that such a file sees, reaches every file.
- **The checker of the expanded program doesn't ask ahead.** Most files are the same in both programs, so it repeated the questions that macros had asked of the first one, for a few that it needed.
- **An extension called as a method needs a second program,** in which `p.same(q)` is `same(p, q)`. It is an update of the first one's snapshot, so 7.1 reads only the changed files again.

The questions that macros no longer ask are saved with TypeScript 6's checker too, so the baseline below has them.

### Which commands use the layer

| Host                                                       | Its program                           | Engine                                                        |
| ---------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------- |
| `check`, `build`, `fix`, `expand`                          | From a `tsconfig.json`                | Layer, from Wave 2                                            |
| `watch`                                                    | From a `tsconfig.json`                | Layer, since Wave 3                                           |
| Bundler plugins, `typesugar run`, the Node loader          | From a `tsconfig.json`                | TypeScript 6. After Wave 5, if D2 makes the layer the default |
| `typesugar lsp`                                            | From a `tsconfig.json`                | Layer, from Wave 5                                            |
| The `tsserver` plugin                                      | The editor's own TypeScript 6 program | TypeScript 6. 7.1 has no `tsserver`                           |
| `transformCode`, the ESLint processor, the testing helpers | From text in memory                   | TypeScript 6                                                  |

## Risks

- **The CPU goal may stay out of reach on some projects.** With the refined-types check off, the corpus still costs 8% more, and wall time is higher on all five of those projects. Waves 1 and 2 are worth having without the rest: Wave 1 tidies code on TypeScript 6, and Wave 2 gives a checker that agrees with the project's own.
- **Wave 2 alone makes edits slow.** Without the lazy program an edit costs 1.8–5.6 times the CPU in the prototype, which asks about every file again. So `watch` waits for Wave 3.
- **Two parsers.** The layer matches nodes by position and kind. If the two versions parse some text differently, a node has no counterpart. Over 1,370 files they differ in three places, which the layer knows: the type in `extends Eq<A>`, where a JSDoc comment starts, and an omitted array element. A node of the program without a counterpart is TS9706, never `any`. A `@typedef` in a JavaScript file is untested.
- **Modules only typesugar resolves.** Under node16 and nodenext, typesugar also finds an import written without an extension, as a bundler would. 7.1 doesn't by itself. The layer tells 7.1 where each such import leads. If the two programs still differ in a file or an import, the command says so once and macros ask TypeScript 6's checker.
- **No array types on demand.** 7.1's API has no `createArrayType`. One place needs it: a contract's condition that spreads its subject (`[...xs]`). For an array, a tuple or a string, the array type is found on the subject itself. For a `Set`, a `Map` or another iterable there is no such type to find, so the layer reports TS9706 and the command fails.
- **7.1's API is new.** Flag numbers already differ from 6.0 (18 object flags, for example), so the layer translates them by member name. A later 7.x can change more. The comparison test in Wave 2 is what notices.
- **A process that can die.** If `tsc` stops, expansion has to fail with that message, not with a broken pipe deep in a macro.
- **Macros that use internals** other than those in Wave 1 get an error that names the missing member. How many third-party macros do isn't known.

## Not tested

- The command line itself. The figures come from calling the engine as `expand` does and then asking 7.1 for the errors, not from `typesugar check` or `build`.
- The editor, bundler plugins, Turf, and a project of more than 64 files.
- Speed on Windows and Linux. The tests run on both in CI.
- JavaScript projects (beyond one small probe) and project references.
- Third-party macro packages.
- `check`'s own mapping and filtering of errors. The figures count 7.1's errors for the expanded text only.
- A second run with the disk cache of expansions on. It was off in every run.
