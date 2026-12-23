# Macros on TypeScript 7.1: measurements

Evidence for [PEP-072](../../PEP-072-macros-on-typescript-7.md). The prototype in `repros/` runs typesugar's real engine and macros, with either TypeScript 6's checker or the checker layer over TypeScript 7.1.

**Setup.** Commit `b49765b83`, TypeScript 6.0.3 and 7.1.2, Node 22, an 18-core Mac shared with other work (load 3–21). The PEP has the results by project.

## What was compared

- **PEP-071 Wave 2:** the macros run on TypeScript 6, then a new `tsc` 7.1 process reports semantic errors for the expanded text.
- **The proposal:** the macros run on the layer, then the same `tsc` process reports the same errors after an update of its snapshot.
- **"Same output"** means the same code, source map and diagnostics (text and position) for every file, with build dates and random build IDs left out.
- **The 16 and 60 files** are 4 and 15 copies of the `data-pipeline`, `effect-service`, `fp-domain` and `rest-api` examples (`examples/dry-runs/`) in one project. "Documentation examples" is `docs/examples/`, and the check corpus is `packages/transformer/tests/fixtures/check-corpus/cases/`. "Rewritten syntax" is `repros/rewritten/`: higher-kinded types and expression-position blocks, which typesugar rewrites as text before anything is parsed, among characters of two to four bytes.
- **An edit** adds an exported constant to the project's middle-sized file. The script stops if the constant isn't in the expanded code.

## How to read the figures

CPU milliseconds move by up to 40% with the machine's load, so each ratio comes from two runs made at the same time, one pair at a time. Four pairs at a time made the layer's wall time look better than it is. Instructions retired repeat within about 2% but understate the layer's cost, because they leave out what it takes for Node and `tsc` to wait for each other. On `fp` the layer uses 0.99 times the instructions of PEP-071 Wave 2, 1.13 times its CPU time and 1.66 times its wall time.

Each project's pairs were resampled to see how well their median is known. With ten pairs, whole-check CPU is within 2.2% on nine projects of ten and within 3.5% on all, and wall time within 5.9% on nine of ten. For an edit it is 6.7% and 11%. Five pairs are not enough: 5–6% for a whole check and about 18% for an edit.

## Measurements behind the design

| Measurement                                                | Result                                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Questions on the 16 files, nothing remembered              | 129,428 messages                                                                                                   |
| The same, remembered for the snapshot                      | 24,459                                                                                                             |
| The same, with every step the PEP adopts                   | 8,930                                                                                                              |
| A question `tsc` can answer from memory, sent alone        | 0.17–0.21 million instructions                                                                                     |
| The same, in a batch of 64 or more                         | About 0.05 million                                                                                                 |
| `getSymbolsInScope` on the 16 files                        | 44 answers, 64 MB, nearly all DOM globals                                                                          |
| TypeScript 6's `createProgram` on the 16 files             | 2.2–2.5 s of CPU. With declaration files parsed late, 0.2 s, and about 1 s later on for those that something reads |
| Declaration files still parsed then                        | 256 of 469, nearly all for whole-program scans that need one fact from each                                        |
| `contracts`, a type's properties fetched as a list         | 29,885 messages to 16,653                                                                                          |
| Two processes with half the 16 files each (expansion only) | 78.6 against 47.6 billion instructions, 2.9 s against 3.2 s                                                        |

**Tried without gain:** all questions about one node or type in one message (fewer messages, 6% more CPU); the parts of every type fetched in advance (most aren't read); `tsc` limited to one or two threads (at most 3% less CPU).

## Which code asks the most

Messages with every step the PEP adopts, and with the refined-types check (`refined-routes.ts`) off:

| Project     | All    | Without that check |
| ----------- | ------ | ------------------ |
| `fp`        | 39,142 | 10,496             |
| 60 files    | 24,220 | 12,541             |
| `contracts` | 16,653 | 6,778              |

With the check off in both engines (five pairs, load 11–14), CPU and wall time relative to PEP-071 Wave 2: `contracts` 0.88 and 1.20, `fp` 0.89 and 1.17, `fp-domain` 0.96 and 1.11, the 60 files 1.00 and 1.10, the corpus 1.08 and 1.35. For an edit: `fp-domain` 1.36 and 1.69, the 60 files 1.31 and 1.20.

## Without the later waves

CPU and wall time of a whole check, relative to PEP-071 Wave 2. Three rounds, with the rows interleaved in one session (load 3–9), so they compare with each other. The machine was quieter than for the PEP's table by project, and the layer does a little better on a quiet machine.

| What is left out                            | 16 files    | `std`       | `fp`        |
| ------------------------------------------- | ----------- | ----------- | ----------- |
| Nothing                                     | 1.01 / 1.11 | 0.87 / 1.14 | 1.09 / 1.49 |
| `GOGC=200`                                  | 1.05 / 1.11 | 0.91 / 1.15 | 1.13 / 1.56 |
| The shared `tsc`: the check starts its own  | 1.07 / 1.11 | 0.90 / 1.16 | 1.11 / 1.50 |
| The lazy program                            | 1.05 / 1.21 | 0.95 / 1.22 | 1.10 / 1.52 |
| Both of those (what the PEP's Wave 2 gives) | 1.13 / 1.28 | 0.98 / 1.22 | 1.12 / 1.57 |

Without the lazy program an edit costs 1.8–5.6 times the CPU, because the prototype then asks about every file again.

## Known differences

- **The check corpus** gets four extra warnings with the lazy program. `representation-probe.ts` makes a second TypeScript 6 program from the first, and the lazy program can't be reused that way. With a TypeScript 6 program the output is the same.
- **Nodes with no counterpart** in 7.1's tree: an omitted array element, which has no type, and JSDoc comments in JavaScript files.
- **The prototype's lazy program takes shortcuts.** It answers two whole-program scans from a file's text with regular expressions, and recognises one of them by the call stack (`lazy.cjs`). The PEP's Wave 3 changes the scans instead.

## Running it

Needs a built checkout, a C compiler, macOS (`rusage.c` reads macOS process counters) and bash.

```sh
cd repros
export REPO=<built typesugar checkout>
npm install
./projects.sh        # makes the projects that aren't packages or examples
cc -O2 -o rusage rusage.c
export NO_ROUTES=1   # optional: the refined-types check off, in both engines
./variants.sh fp-domain "proposal|ts7:prefetch|SCOPE=1 GOGC=200 LAZY=1 PROPS=1"   # variants side by side
./final.sh 3 all units std fp; node final-report.mjs out/final/all              # paired rounds on several projects
./same-session.sh 3                  # each later part left out in turn; then final-report.mjs out/final/s-full, s-own-tsc, ...
node table.mjs out/final/all         # the PEP's table; spread.mjs shows how well its medians are known
```

A project is a package, an example in `examples/dry-runs/`, or a directory in `repros/projects/`. neverthrow, dinero and remeda come from typesugar's forks and aren't made by `projects.sh`.

PEP-071's report has the count of factory functions that differ in 7.1. `strategies/trace.cjs` counts how deep questions depend on each other.

| Setting        | What it turns on                                                    |
| -------------- | ------------------------------------------------------------------- |
| `ts7:single`   | Nothing remembered                                                  |
| `ts7:cache`    | Each answer remembered for the snapshot                             |
| `ts7:prefetch` | The same, and the usual questions about a file asked in one message |
| `SCOPE=1`      | Names in scope from TypeScript 6's binder, globals fetched once     |
| `GOGC=200`     | Less garbage collection in `tsc`                                    |
| `LAZY=1`       | Declaration files parsed only when something reads their syntax     |
| `OWN_TSC=1`    | The check in a `tsc` of its own                                     |
| `PROPS=1`      | A type's properties fetched as a list                               |
