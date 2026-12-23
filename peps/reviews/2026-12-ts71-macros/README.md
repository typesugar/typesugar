# Macros on TypeScript 7.1: measurements

Evidence for [PEP-072](../../PEP-072-macros-on-typescript-7.md). The prototype in `repros/` runs typesugar's real engine and macros, with either TypeScript 6's checker or the checker layer over TypeScript 7.1.

**Setup.** Commit `b49765b83`, TypeScript 6.0.3 and 7.1.2, Node 22, an 18-core Mac shared with other work (load 11–66). The PEP has the results by project.

## What was compared

- **PEP-071 Wave 2:** the macros run on TypeScript 6, then a new `tsc` 7.1 process reports semantic errors for the expanded text.
- **The proposal:** the macros run on the layer, then the same `tsc` process reports the same errors after an update of its snapshot.
- **"Same output"** means the same code and diagnostics (text and position) for every file, with build timestamps left out.
- **The 16 and 60 files** are 4 and 15 copies of the `data-pipeline`, `effect-service`, `fp-domain` and `rest-api` examples (`examples/dry-runs/`) in one project.

## How to read the figures

CPU milliseconds move by up to 40% with the machine's load, so each ratio comes from two runs made at the same time. Instructions retired repeat within about 2% but understate the layer's cost, because they leave out what it takes for Node and `tsc` to wait for each other. On the 60 files the layer without batched questions used 1.01–1.03 times the instructions of PEP-071 Wave 2 and 1.39 times its CPU time.

## Measurements behind the design

| Measurement                                                | Result                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| Questions on the 16 files, nothing remembered              | 129,428 messages                                                            |
| The same, remembered for the snapshot                      | 24,459                                                                      |
| The same, with every step the PEP adopts                   | 8,930                                                                       |
| A question `tsc` can answer from memory, sent alone        | 0.17–0.21 million instructions                                              |
| The same, in a batch of 64 or more                         | About 0.05 million                                                          |
| `getSymbolsInScope` on the 16 files                        | 44 answers, 64 MB, nearly all DOM globals                                   |
| TypeScript 6's `createProgram` on the 16 files             | 2.2–2.5 s of CPU; 0.2 s when declaration files are parsed late              |
| Declaration files still parsed then                        | 256 of 469, nearly all for whole-program scans that need one fact from each |
| `contracts`, a type's properties fetched as a list         | 29,885 messages to 16,653                                                   |
| Two processes with half the 16 files each (expansion only) | 78.6 against 47.6 billion instructions, 2.9 s against 3.2 s                 |

**Tried without gain:** all questions about one node or type in one message (fewer messages, 6% more CPU); the parts of every type fetched in advance (most aren't read); `tsc` limited to one or two threads (at most 3% less CPU).

## Which code asks the most

Messages sent alone, with the usual questions about each file already asked in one message:

| Project     | All    | Refined-types check (`refined-routes.ts`) | `checkImportedSymbolForExtension` |
| ----------- | ------ | ----------------------------------------- | --------------------------------- |
| `fp`        | 54,744 | 35,695                                    | 7,251                             |
| `contracts` | 31,592 | 10,987                                    | 13,562                            |
| 60 files    | 28,412 | 15,330                                    | Not counted                       |
| 16 files    | 10,251 | 4,231                                     | Not counted                       |

Fetching a type's properties as a list answers most of the third column. These counts were made without it.

## Known differences

- **The check corpus** gets four extra warnings with the lazy program. `representation-probe.ts` makes a second TypeScript 6 program from the first, and the lazy program can't be reused that way. With a TypeScript 6 program the output is the same.
- **One node kind has no counterpart** in 7.1's tree: an omitted array element. It has no type.

## Running it

Needs a built checkout, a C compiler, macOS (`rusage.c` reads macOS process counters) and bash.

```sh
cd repros
npm install
cc -O2 -o rusage rusage.c
export REPO=<built typesugar checkout>
export NO_ROUTES=1   # optional: the refined-types check off, in both engines
./variants.sh fp-domain "proposal|ts7:prefetch|SCOPE=1 GOGC=200 LAZY=1 PROPS=1"   # variants side by side
./final.sh 3 all units std fp; node final-report.mjs out/final/all              # paired rounds on several projects
```

A project is a package, an example in `examples/dry-runs/`, or a directory you put in `repros/projects/`.

| Setting        | What it turns on                                                    |
| -------------- | ------------------------------------------------------------------- |
| `ts7:single`   | Nothing remembered                                                  |
| `ts7:cache`    | Each answer remembered for the snapshot                             |
| `ts7:prefetch` | The same, and the usual questions about a file asked in one message |
| `SCOPE=1`      | Names in scope from TypeScript 6's binder, globals fetched once     |
| `GOGC=200`     | Less garbage collection in `tsc`                                    |
| `LAZY=1`       | Declaration files parsed only when something reads their syntax     |
| `PROPS=1`      | A type's properties fetched as a list                               |
