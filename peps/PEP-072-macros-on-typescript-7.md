# PEP-072: Macros on TypeScript 7.1's Type Checker

**Status:** Draft (D1–D3 pending)
**Date:** 2026-12-24
**Author:** Claude (with Dean Povey)
**Related:** [PEP-071](https://github.com/typesugar/typesugar/pull/161) (TypeScript 7 support; this replaces its Wave 5), [PEP-060](PEP-060-architecture-for-1.0.md) (item 3, checking the expanded program), [PEP-069](PEP-069-contract-facts.md) (refined types)
**Diagram:** [flow](PEP-072-macros-on-typescript-7-flow.html) (open in a browser; click a step)
**Evidence:** [measurements and prototype](reviews/2026-12-ts71-macros/README.md)

## Summary

Macros can use TypeScript 7.1's type checker without being rewritten. TypeScript 6 keeps parsing source files, building nodes and printing. Only the checker is replaced, by an object with TypeScript 6's shape that asks 7.1 for each answer (the **checker layer**).

A prototype expanded 24 projects with today's macros, unchanged. The code and the source maps are identical on all of them, and the diagnostics on 23. The 24th, the check corpus, gets four extra warnings, from a place in typesugar that builds a second TypeScript 6 program out of the first ([Wave 3](#plan) changes it). Six of the projects have no file that a macro changes, so they test the cost and little else.

The cost is compared with PEP-071 Wave 2, the accepted plan: macros on TypeScript 6, their output checked by 7.1.

- **CPU, expanding and checking a project:** 19 projects use the same or less, by up to 37% where there are macros. Five use 8–18% more.
- **Wall time:** lower on 12 projects and higher on 12, by up to 74%.
- **One edit, after the first:** nine projects use more CPU, by up to 41%. Wall time is higher on 13, by up to about 0.16 s at the median and 0.29 s in the worst round.

The goal was no more CPU than PEP-071 Wave 2, so five projects miss it. The check for refined types accounts for that on four of them, and [Wave 4](#plan) makes it ask less. Edits need more than that: with that check off, they still cost more on `fp-domain` and the 60 files, because every edit starts with nothing remembered. Until the goal is met the layer is an option, and TypeScript 6 stays the default.

It has two limits:

- **typesugar still needs TypeScript 6**, to parse, build nodes and print.
- **A file with macros can't use syntax newer than 6.0**, for the same reason.

## Ways to make macros fast on 7.1

7.1's checker runs in another process, so every question is a message. The table has the cost for a 16-file project, expanded and then checked, relative to PEP-071 Wave 2 run at the same time (the median of three pairs, five for the last "Yes" row). CPU is Node's and `tsc`'s together. Each "+" row includes the rows above it. Each row was run against its own baseline, at a load of 11–20, so a difference of a few hundredths means little.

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
| 7.1 in the same process, as WebAssembly                                                           | About 15 times native 7.1                      | Not measured      | None                                         | No      |

All the layer's rows check the expanded text in the `tsc` that answered the macros, which the plan adds in Wave 4. With a `tsc` of its own for the check, the last "Yes" row is 1.04 instead of 1.00. The layer as Wave 2 leaves it, without the lazy program either, is 1.14 on the 16 files, 0.96 on `std` and 1.14 on `fp`.

Two costs remain:

- **A message costs Node more than it costs `tsc`.** On `fp`, Node uses about as much CPU as it does with TypeScript 6's checker in it, and `tsc` comes on top. So only fewer messages help.
- **`tsc` answers a batch one question at a time**, on one checker for each project. Batches save the wait between messages, not `tsc`'s work.

Replay stays possible as a later step inside the layer. Its limit is that questions depend on earlier answers, up to eight deep, so a macro could run up to eight times.

## Results by project

Expanding and checking each project, relative to PEP-071 Wave 2: the median of five pairs, with the range for CPU. One pair ran at a time, on a machine with other work (load 14–20 on 18 cores). "Edit" is a line added to one file, which is then expanded and checked again: the mean of four edits, after one that isn't counted. Both engines use 7.1's own `lib` files for the check. `GOGC=200` ([D3](#decisions)) is set for the layer only.

| Project                        | Files | Changed by macros |              CPU | Wall time | Edit, CPU |          Edit, wall |
| ------------------------------ | ----: | ----------------: | ---------------: | --------: | --------: | ------------------: |
| `units`                        |     4 |                 0 | 0.62 (0.61–0.62) |      0.66 |      0.46 |   0.57 (68 → 37 ms) |
| neverthrow's consumer          |     7 |                 2 | 0.63 (0.61–0.64) |      0.74 |      0.88 | 1.08 (164 → 181 ms) |
| `effect-service` example       |     1 |                 1 | 0.63 (0.61–0.68) |      0.65 |      1.02 | 1.14 (247 → 290 ms) |
| `graph`                        |    19 |                 1 | 0.69 (0.69–0.70) |      0.85 |      0.55 | 0.74 (135 → 100 ms) |
| `parser`                       |    14 |                 1 | 0.70 (0.68–0.73) |      0.83 |      0.74 | 0.87 (119 → 100 ms) |
| remeda `stage-2`               |     3 |                 2 | 0.75 (0.75–0.77) |      0.78 |      0.81 | 0.92 (262 → 243 ms) |
| `sql`                          |    18 |                 0 | 0.80 (0.79–0.82) |      0.95 |      0.71 | 0.95 (105 → 102 ms) |
| `math`                         |    17 |                 5 | 0.83 (0.82–0.87) |      1.03 |      0.71 | 0.93 (118 → 108 ms) |
| `parser-compiler` example      |     1 |                 0 | 0.83 (0.81–0.86) |      0.92 |      0.87 |   0.87 (37 → 32 ms) |
| `data-pipeline` example        |     1 |                 1 | 0.85 (0.83–0.85) |      0.93 |      0.80 | 1.20 (155 → 189 ms) |
| Rewritten syntax               |     3 |                 3 | 0.86 (0.85–0.88) |      0.90 |      1.12 |   1.41 (66 → 93 ms) |
| dinero's operators demo        |     3 |                 2 | 0.86 (0.85–0.87) |      0.95 |      0.64 |   0.67 (39 → 25 ms) |
| `validate`                     |    10 |                 2 | 0.87 (0.85–0.88) |      1.16 |      1.07 | 1.05 (132 → 138 ms) |
| `effect`                       |    22 |                 0 | 0.87 (0.87–0.92) |      1.11 |      0.82 | 1.02 (251 → 266 ms) |
| `scientific-computing` example |     1 |                 0 | 0.88 (0.84–0.88) |      0.94 |      0.72 |   0.85 (38 → 31 ms) |
| `std`                          |    62 |                 2 | 0.89 (0.88–0.91) |      1.19 |      0.91 | 0.92 (184 → 160 ms) |
| `rest-api` example             |     1 |                 1 | 0.96 (0.94–0.97) |      1.09 |      1.16 | 1.63 (187 → 305 ms) |
| Documentation examples         |    33 |                32 | 1.00 (0.98–1.02) |      1.07 |      0.75 | 0.79 (200 → 153 ms) |
| 16 files copied from examples  |    16 |                16 | 1.00 (0.99–1.02) |      1.13 |      1.13 | 1.28 (311 → 404 ms) |
| `contracts`                    |    53 |                 0 | 1.08 (1.02–1.14) |      1.51 |      1.07 | 1.48 (188 → 298 ms) |
| `fp-domain` example            |     1 |                 1 | 1.09 (1.09–1.16) |      1.30 |      1.41 | 1.95 (198 → 359 ms) |
| 60 files copied from examples  |    60 |                60 | 1.13 (1.11–1.15) |      1.29 |      1.24 | 1.35 (455 → 570 ms) |
| Check corpus                   |    34 |                25 | 1.15 (1.08–1.16) |      1.48 |      1.27 | 1.37 (109 → 159 ms) |
| `fp`                           |    64 |                19 | 1.18 (1.11–1.19) |      1.74 |      0.98 | 1.17 (265 → 312 ms) |

- **The refined-types check** (`refined-routes.ts`, PEP-069) asks about every value that is passed, assigned or returned. It sends 73% of `fp`'s messages and 48% of the 60 files'. With it off in both engines, CPU is 0.88 on `contracts`, 0.89 on `fp`, 0.96 on `fp-domain`, 1.00 on the 60 files and 1.08 on the corpus. Wall time is still 1.10–1.35.
- **An edit takes longer** where macros ask a lot, because each new snapshot starts with nothing remembered. With the refined-types check off, an edit still costs 1.36 times the CPU on `fp-domain` and 1.31 times on the 60 files. Only answers carried over from the last snapshot can change that.
- **Memory** moves from Node to `tsc`. The 16 files used 535 MB in Node and 301 MB in `tsc`, against 625 and 156. `fp` used 531 and 325, against 467 and 227.

## How it works

1. **Read the project.** The engine rewrites comprehensions and higher-kinded types in the source text, as today. It gives those texts to 7.1 as files laid over the ones on disk. 7.1 opens the project and returns a **snapshot**: one fixed state of the files and the program over them.
2. **Make program A**, the program macros query. Its file list, module resolution and file facts come from 7.1. TypeScript 6 parses the project's own files. A declaration file is parsed when something reads its syntax.
3. **Answer questions.** `program.getTypeChecker()` returns the layer. For a question about a TypeScript 6 node, the layer finds 7.1's node with the same position and kind, and asks about that. Types, symbols and signatures come back as objects with TypeScript 6's fields and flag numbers. One 7.1 object always gives the same object, so `===` works as it does today. Each answer is remembered until the next snapshot. Before a file is expanded, one message asks for the symbol, type and signature of its names, expressions and calls. A node a macro made, which 7.1 has never seen, gets what TypeScript 6 gives for it: its error type.
4. **Expand and print**, with TypeScript 6's factory and printer, unchanged.
5. **Check.** PEP-071 Wave 2 gives the expanded text to 7.1. Here that is an update of the same snapshot in the same process, so 7.1 doesn't read the declaration files again. On the 16 files the check then takes a sixth of the instructions.

A macro asks `ctx.typeChecker` and `ctx.program` as it does now. Third-party macros get the same objects, so they need no change unless they use compiler internals.

## Decisions

| #      | Question                      | Recommendation                                                                                                                                                             | Alternative, and why not                                                                                                                                                                                                                                                                                     |
| ------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D1** | How much of TypeScript 6 goes | Only the checker.                                                                                                                                                          | All of it. It removes both limits above. But 40 factory functions take different parameters in 7.1, 26 are missing, printing has no source maps, and every macro and macro package would have to change (size XL). The layer would still be used: macros could then move to 7.1's nodes a package at a time. |
| **D2** | Which checker is the default  | TypeScript 6. An option in `typesugar.config.ts` turns the layer on, for projects on 7.1 only. Decide again after Wave 5.                                                  | On by default for projects on 7.1. Macros and the check would then always agree about types. But five projects use more CPU, 12 take longer, and the editor and node16 projects haven't been tested.                                                                                                         |
| **D3** | Memory or CPU in `tsc`        | Start `tsc` with `GOGC=200` (it collects garbage half as often), unless the user has set `GOGC`. On the 16 files it saves 2–4% of the instructions and uses 20–80 MB more. | Leave Go's default. A higher number saves more CPU, but `GOGC=400` uses 270 MB more.                                                                                                                                                                                                                         |

## Plan

Each wave is one or more draft pull requests into `main`, each with an independent review. TypeScript 6 stays the default throughout, and its output must not change. The gates that name CPU or wall time mean the median of five pairs of runs, one pair at a time, measured as above. "No more" allows 6% for a whole check: on nine projects of ten, the median of five pairs is known at least that well. An edit is shorter and its median is only known to about 18%, so its gate needs more edits in each run, until repeats agree within 6% too.

| Wave                                 | Size | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Done when                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Ready on TypeScript 6**         | S    | What macros read of a type, symbol or signature through compiler internals (`intrinsicName`, `debugIntrinsicName`, `links.checkFlags`, `constraintType`, `getIndexType`, `createArrayType`, and the symbol of a name the checker printed) moves into one module in `@typesugar/core`. The one cache keyed by a type's internal `id` is keyed by the type. A test fails when another file reads one.                                                                                                                                                                                                                                                                                                                                                   | All suites pass, and the output is unchanged on every project above                                                                                                                                                                                                                                                           |
| **2. The checker layer**             | L    | The layer behind the option, with every "Yes" row of the first table except the declaration files. It covers `check`, `build` and `expand`; [the other hosts](#which-commands-use-the-layer) come later or not at all. `typeToTypeNode` converts 7.1's nodes one by one, with the symbol each name stands for (the prototype prints and parses them). A checker method the layer lacks is an error that names it, never `undefined`. `signatureToSignatureDeclaration` and `typePredicateToString`, which macros use, exist in 7.1 and have to be added to the prototype's list. `createArrayType` doesn't exist there. Needs PEP-071 Wave 1, which finds the project's 7.1.                                                                          | A test expands the check corpus, the examples and the documentation examples with both checkers and finds no difference in code, source maps or diagnostics. Others show what the user sees when an import resolves only for typesugar (node16), when `tsc` dies, when a node has no counterpart and when a method is missing |
| **3. The lazy program**              | L    | Program A from 7.1's file list, with declaration files parsed when read. Whole-program scans ask one function for a file's facts (is it a module, what does it import, does it declare something for others) instead of walking its syntax. Two places that make a TypeScript 6 program out of program A stop doing so: the `@opaque` probe (`representation-probe.ts`) asks a second snapshot, and `check` uses PEP-071 Wave 2 (`expanded-check.ts` reuses A today). Program A also answers `getSemanticDiagnostics` from 7.1: `check` asks it about code a macro discarded, and fusion's `pipe` about its own call. What each import resolved to, which `watch` compares, comes from 7.1, and `watch` starts using the layer. Needs PEP-071 Wave 2. | The same test finds no difference, the corpus's warnings included, and covers a type error inside `pipe` and one in discarded code. No whole-program scan parses a declaration file: in the prototype they account for nearly all of the 256 parsed on the 16 files. `watch` notices an import that now leads to another file |
| **4. Fewer questions, one snapshot** | L    | The refined-types check asks only where a refined type can be the target, and asks in batches. The check of the expanded text updates the macros' snapshot. `watch` keeps one `tsc`. Answers about files that an edit can't affect are carried over, if that can be shown to be safe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | No project above uses more CPU than PEP-071 Wave 2, for a whole check or an edit, and none takes more than 1.25 times as long. If one does, the wave isn't done, or Dean accepts the exception by name                                                                                                                        |
| **5. The editor, and D2**            | M    | The layer in `typesugar lsp` (PEP-071 Wave 3). Turf, a project of a few hundred files, a node16 project, a JavaScript project and one with project references. A second run with the disk cache on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Dean decides the default                                                                                                                                                                                                                                                                                                      |

**Order with PEP-071.** Its Waves 1–4 don't change. Wave 1 here needs none of them, Wave 2 needs its Wave 1, and Waves 3 and 4 need its Wave 2, which that PEP puts after typesugar 1.0. D1 also changes how PEP-071 ends: typesugar keeps depending on TypeScript 6 when projects no longer do.

### Which commands use the layer

| Host                                                       | Its program                           | Engine                                                        |
| ---------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------- |
| `check`, `build`, `expand`                                 | From a `tsconfig.json`                | Layer, from Wave 2                                            |
| `watch`                                                    | From a `tsconfig.json`                | Layer, from Wave 3                                            |
| Bundler plugins, `typesugar run`, the Node loader          | From a `tsconfig.json`                | TypeScript 6. After Wave 5, if D2 makes the layer the default |
| `typesugar lsp`                                            | From a `tsconfig.json`                | Layer, from Wave 5                                            |
| The `tsserver` plugin                                      | The editor's own TypeScript 6 program | TypeScript 6. 7.1 has no `tsserver`                           |
| `transformCode`, the ESLint processor, the testing helpers | From text in memory                   | TypeScript 6                                                  |

## Risks

- **The CPU goal may stay out of reach on some projects.** With the refined-types check off, the corpus still costs 8% more, and wall time is higher on all five of those projects. Waves 1 and 2 are worth having without the rest: Wave 1 tidies code on TypeScript 6, and Wave 2 gives a checker that agrees with the project's own.
- **Wave 2 alone makes edits slow.** Without the lazy program an edit costs 1.7–5 times the CPU in the prototype, which asks about every file again. So `watch` waits for Wave 3.
- **Two parsers.** The layer matches nodes by position and kind. If the two versions parse some text differently, a node has no counterpart. In the runs above that happened for one kind, an omitted array element, which has no type. In JavaScript it also happens for JSDoc comments, so a `@typedef` there has no declaration. The layer must report such a node of the program rather than answer `any`.
- **Modules only typesugar resolves.** Under node16 and nodenext, typesugar also finds an import written without an extension, as a bundler would. 7.1 doesn't, so a macro would see an error type there. No project above does this. Wave 2 has to detect it, and fall back to TypeScript 6 or report it.
- **No array types on demand.** 7.1's API has no `createArrayType`. One place needs it: a contract's condition that spreads its subject (`[...xs]`). Without it the elements stay `any`, so a method on one isn't resolved. Wave 2's test has to include such a contract, and the layer has to report it if there is no other way to ask.
- **7.1's API is new.** Flag numbers already differ from 6.0 (18 object flags, for example), so the layer translates them by member name. A later 7.x can change more. The comparison test in Wave 2 is what notices.
- **A process that can die.** If `tsc` stops, expansion has to fail with that message, not with a broken pipe deep in a macro.
- **Macros that use internals** other than those in Wave 1 get an error that names the missing member. How many third-party macros do isn't known.

## Not tested

- The command line itself. The figures come from calling the engine as `expand` does and then asking 7.1 for the errors, not from `typesugar check` or `build`.
- The editor, bundler plugins, Turf, a project of more than 64 files, Windows and Linux.
- JavaScript projects (beyond one small probe) and project references.
- Third-party macro packages.
- `check`'s own mapping and filtering of errors. The figures count 7.1's errors for the expanded text only.
- A second run with the disk cache of expansions on. It was off in every run.
