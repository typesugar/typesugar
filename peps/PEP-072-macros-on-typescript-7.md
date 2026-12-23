# PEP-072: Macros on TypeScript 7.1's Type Checker

**Status:** Draft (D1–D3 pending)
**Date:** 2026-12-24
**Author:** Claude (with Dean Povey)
**Related:** [PEP-071](https://github.com/typesugar/typesugar/pull/161) (TypeScript 7 support; this replaces its Wave 5), [PEP-060](PEP-060-architecture-for-1.0.md) (item 3, checking the expanded program), [PEP-069](PEP-069-contract-facts.md) (refined types)
**Diagram:** [flow](PEP-072-macros-on-typescript-7-flow.html) (open in a browser; click a step)
**Evidence:** [measurements and prototype](reviews/2026-12-ts71-macros/README.md)

## Summary

Macros can use TypeScript 7.1's type checker without being rewritten. TypeScript 6 keeps parsing source files, building nodes and printing. Only the checker is replaced, by an object with TypeScript 6's shape that asks 7.1 for each answer (the **checker layer**).

A prototype expanded 22 projects with today's macros, unchanged. For 21 of them the code and the diagnostics are identical. The 22nd, the check corpus, gets four extra warnings, from one place in typesugar that builds a second TypeScript 6 program ([Wave 2](#plan) changes it).

The cost is compared with PEP-071 Wave 2, the accepted plan: macros on TypeScript 6, their output checked by 7.1.

- **CPU, expanding and checking a project:** at or below PEP-071 Wave 2 on 17 projects, from 40% less. On five it is 8–18% above.
- **Wall time:** lower on 14 projects and higher on eight, by up to 46%.
- **One edit:** wall time is higher on 15 projects.

The goal was no more CPU than PEP-071 Wave 2, so five projects miss it. One check, for refined types, causes most of the excess, and [Wave 4](#plan) makes it ask less. Until then the layer is an option, and TypeScript 6 stays the default.

It has two limits:

- **typesugar still needs TypeScript 6**, to parse, build nodes and print.
- **A file with macros can't use syntax newer than 6.0**, for the same reason.

## Ways to make macros fast on 7.1

7.1's checker runs in another process, so every question is a message. The table has the CPU time of Node and `tsc` for a 16-file project, expanded and then checked, relative to PEP-071 Wave 2 (two runs each). Each "+" row includes the rows above it.

| Option                                                                                            | CPU                                     | Macro code that changes                      | Use it  |
| ------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------- | ------- |
| Macros on TypeScript 6, check on 7.1 (PEP-071 Wave 2)                                             | 1                                       | None                                         | Default |
| Layer, nothing remembered                                                                         | 2.39–2.49                               | None                                         | No      |
| Layer, each answer remembered for the snapshot                                                    | 1.29–1.31                               | None                                         | **Yes** |
| + names in scope without sending every DOM global each time, and less garbage collection in `tsc` | 1.17–1.18                               | None                                         | **Yes** |
| + declaration files parsed only when something reads their syntax                                 | 1.09–1.11                               | None; typesugar's whole-program scans change | **Yes** |
| + the usual questions about a file asked in one message                                           | 0.97–0.99                               | None                                         | **Yes** |
| + a type's properties fetched as a list when a second one is looked up                            | 0.96–0.99; halves `contracts`' messages | None                                         | **Yes** |
| Replay: run a macro, collect its unanswered questions, ask them together, run it again            | Not built                               | Must be safe to run twice                    | Not now |
| Macros that yield their questions to a scheduler                                                  | Not built                               | Every macro, third-party ones too            | No      |
| Two processes with half the files each                                                            | 65% more instructions, 10% less time    | None                                         | No      |
| 7.1 in the same process, as WebAssembly                                                           | About 15 times                          | None                                         | No      |

Two costs remain:

- **A message costs Node more than it costs `tsc`.** On `fp`, Node uses 8.4 s of CPU and `tsc` 2.2 s, against 9.1 s for Node alone on TypeScript 6. So only fewer messages help.
- **`tsc` answers a batch one question at a time**, on one checker for each project. Batches save the wait between messages, not `tsc`'s work.

Replay stays possible as a later step inside the layer. Its limit is that questions depend on earlier answers, up to eight deep, so a macro could run up to eight times.

## Results by project

Expanding and checking each project, relative to PEP-071 Wave 2: the median of three paired runs, with the range for CPU. Four projects ran at a time on a busy machine. "Edit" is one file expanded and checked again.

| Project                        | Files |              CPU | Wall time | Edit, CPU | Edit, wall |
| ------------------------------ | ----: | ---------------: | --------: | --------: | ---------: |
| neverthrow's consumer          |     7 | 0.60 (0.55–0.64) |      0.67 |      0.94 |       0.86 |
| `units`                        |     4 | 0.63 (0.60–0.63) |      0.63 |      0.33 |       0.40 |
| `effect-service` example       |     1 | 0.63 (0.62–0.63) |      0.62 |      0.88 |       1.28 |
| `graph`                        |    19 | 0.68 (0.67–0.71) |      0.77 |      0.60 |       0.85 |
| `parser`                       |    14 | 0.71 (0.70–0.72) |      0.80 |      0.52 |       0.73 |
| remeda `stage-2`               |     3 | 0.77 (0.74–0.77) |      0.73 |      0.81 |       1.22 |
| `sql`                          |    18 | 0.81 (0.79–0.83) |      0.89 |      0.75 |       1.13 |
| `math`                         |    17 | 0.82 (0.82–0.87) |      0.89 |      0.74 |       1.22 |
| `parser-compiler` example      |     1 | 0.84 (0.79–0.84) |      0.88 |      0.93 |       1.66 |
| `data-pipeline` example        |     1 | 0.84 (0.84–0.85) |      0.83 |      0.87 |       1.13 |
| dinero's operators demo        |     3 | 0.85 (0.85–0.87) |      0.84 |      0.55 |       0.57 |
| `scientific-computing` example |     1 | 0.85 (0.82–0.88) |      0.80 |      0.57 |       0.85 |
| `validate`                     |    10 | 0.86 (0.86–0.87) |      0.95 |      1.28 |       1.52 |
| `effect`                       |    22 | 0.88 (0.87–0.89) |      0.98 |      0.81 |       1.09 |
| `std`                          |    62 | 0.90 (0.90–0.92) |      1.09 |      0.72 |       0.64 |
| `rest-api` example             |     1 | 0.94 (0.92–0.95) |      1.03 |      1.00 |       1.83 |
| 16 files copied from examples  |    16 | 0.99 (0.99–1.03) |      1.07 |      1.22 |       1.63 |
| `contracts`                    |    53 | 1.08 (1.06–1.13) |      1.41 |      1.10 |       1.65 |
| check corpus                   |    34 | 1.10 (1.09–1.10) |      1.23 |      1.45 |       2.19 |
| 60 files copied from examples  |    60 | 1.11 (1.10–1.12) |      1.16 |      1.44 |       1.49 |
| `fp-domain` example            |     1 | 1.11 (1.09–1.12) |      1.23 |      1.26 |       2.02 |
| `fp`                           |    64 | 1.18 (1.14–1.19) |      1.46 |      1.06 |       1.63 |

- **The refined-types check** (`refined-routes.ts`, PEP-069) asks about every value that is passed, assigned or returned. It sends 65% of `fp`'s single questions and 54% of the 60 files'. With it off in both engines (two runs), CPU is 0.88 on `contracts`, 0.91 on `fp`, 0.96 on `fp-domain`, 1.02 on the 60 files and 1.06 on the corpus. Wall time stays 1.09–1.41 on those five.
- **An edit takes longer** because each new snapshot starts with nothing remembered. The 16 files took 0.8 s instead of 0.5 s, and `fp` 0.45 s instead of 0.28 s.
- **Memory** moves from Node to `tsc`. The 16 files used 502 MB in Node and 301 MB in `tsc`, against 589 and 154. `fp` used 555 and 299, against 455 and 111.

## How it works

1. **Read the project.** The engine rewrites comprehensions and higher-kinded types in the source text, as today. It gives those texts to 7.1 as files laid over the ones on disk. 7.1 opens the project and returns a **snapshot**: one fixed state of the files and the program over them.
2. **Make program A**, the program macros query. Its file list, module resolution and file facts come from 7.1. TypeScript 6 parses the project's own files. A declaration file is parsed when something reads its syntax.
3. **Answer questions.** `program.getTypeChecker()` returns the layer. For a question about a TypeScript 6 node, the layer finds 7.1's node with the same position and kind, and asks about that. Types, symbols and signatures come back as objects with TypeScript 6's fields and flag numbers. One 7.1 object always gives the same object, so `===` works as it does today. Each answer is remembered until the next snapshot. Before a file is expanded, one message asks for the symbol, type and signature of its names, expressions and calls.
4. **Expand and print**, with TypeScript 6's factory and printer, unchanged.
5. **Check.** PEP-071 Wave 2 gives the expanded text to 7.1. Here that is an update of the same snapshot in the same process, so 7.1 doesn't read the declaration files again. On the 16 files the check takes a sixth of the instructions.

A macro asks `ctx.typeChecker` and `ctx.program` as it does now. Third-party macros get the same objects, so they need no change unless they use compiler internals.

## Decisions

| #      | Question                      | Recommendation                                                                                                                                                                | Alternative, and why not                                                                                                                                                                                                                                                                                     |
| ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D1** | How much of TypeScript 6 goes | Only the checker.                                                                                                                                                             | All of it. It removes both limits above. But 40 factory functions take different parameters in 7.1, 26 are missing, printing has no source maps, and every macro and macro package would have to change (size XL). The layer would still be used: macros could then move to 7.1's nodes a package at a time. |
| **D2** | Which checker is the default  | TypeScript 6. An option in `typesugar.config.ts` turns the layer on, for projects on 7.1 only. Decide again after Wave 5.                                                     | On by default for projects on 7.1. Macros and the check would then always agree about types. But five projects use more CPU, eight take longer, and the editor and node16 projects haven't been tested.                                                                                                      |
| **D3** | Memory or CPU in `tsc`        | Start `tsc` with `GOGC=200` (it collects garbage half as often), unless the user has set `GOGC`. On the 16 files it saves 2–4% of the instructions and uses about 80 MB more. | Leave Go's default. A higher number saves more CPU, but `GOGC=400` uses 270 MB more.                                                                                                                                                                                                                         |

## Plan

Each wave is one or more draft pull requests into `main`, each with an independent review. TypeScript 6 stays the default throughout, and its output must not change.

| Wave                                 | Size | What                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Done when                                                                                                                                                                           |
| ------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Ready on TypeScript 6**         | M    | Compiler internals that macros read (`links.checkFlags`, `getCheckFlags`, `intrinsicName`, `debugIntrinsicName`, `getTypeArgumentsForResolvedSignature`, `createArrayType`) move into one module in `@typesugar/core`. Whole-program scans ask one function for file facts (is it a module, what does it import, does it declare something for others) instead of walking each file's syntax.                                                           | All suites pass, and the output is unchanged on every project above                                                                                                                 |
| **2. The checker layer**             | L    | The layer behind the option, with every "Yes" row of the first table except the declaration files. `typeToTypeNode` converts 7.1's nodes one by one (the prototype prints and parses them). The `@opaque` probe (`representation-probe.ts`) asks a second snapshot instead of making a second TypeScript 6 program. A checker method the layer lacks is an error that names it, never `undefined`. Needs PEP-071 Wave 1, which finds the project's 7.1. | A test expands the check corpus and the examples with both checkers and compares code and diagnostics. The suites of `macros`, `transformer-core` and `std` pass with the option on |
| **3. The lazy program**              | L    | Program A from 7.1's file list, with declaration files parsed when read.                                                                                                                                                                                                                                                                                                                                                                                | The same tests, and no whole-program scan parses a declaration file it doesn't need                                                                                                 |
| **4. Fewer questions, one snapshot** | L    | The refined-types check asks only where a refined type can be the target, and asks in batches. The check of the expanded text updates the macros' snapshot. `watch` keeps one `tsc`. Answers about files that an edit can't affect are carried over, if that can be shown to be safe. Needs PEP-071 Wave 2.                                                                                                                                             | No project above uses more CPU than on TypeScript 6, for a whole check or an edit. If one still does, D2 stays as it is                                                             |
| **5. The editor, and D2**            | M    | The layer in `typesugar lsp` (PEP-071 Wave 3). Wall time on an idle machine. Turf, a project of a few hundred files, and a node16 project.                                                                                                                                                                                                                                                                                                              | Dean decides the default                                                                                                                                                            |

PEP-071 Waves 1–4 don't change.

## Risks

- **The CPU goal may stay out of reach on some projects.** With the refined-types check off, the corpus and the 60 files still cost 6% and 2% more, and wall time is higher on all five. Waves 1 and 2 are worth having without the rest: Wave 1 tidies code on TypeScript 6, and Wave 2 gives a checker that agrees with the project's own.
- **Two parsers.** The layer matches nodes by position and kind. If the two versions parse some text differently, a node has no counterpart. In the runs above that happened for one kind, an omitted array element, which has no type. The layer must report such a node rather than answer `any`.
- **Modules only typesugar resolves.** Under node16 and nodenext, typesugar also finds an import written without an extension, as a bundler would. 7.1 doesn't, so a macro would see an error type there. No project above does this. Wave 2 has to detect it, and fall back to TypeScript 6 or report it.
- **7.1's API is new.** Flag numbers already differ from 6.0 (18 object flags, for example), so the layer translates them by member name. A later 7.x can change more. The comparison test in Wave 2 is what notices.
- **A process that can die.** If `tsc` stops, expansion has to fail with that message, not with a broken pipe deep in a macro.
- **Macros that use internals** other than those in Wave 1 get an error that names the missing member. How many third-party macros do isn't known.

## Not tested

The editor. Turf. A project of more than 64 files. `check`'s own mapping and filtering of errors (the figures count 7.1's errors for the expanded text only). Windows and Linux. Third-party macro packages.
