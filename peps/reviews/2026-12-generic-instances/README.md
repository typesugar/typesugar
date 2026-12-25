# Generic instances: what works today, and a prototype of the matching

Evidence for [PEP-073](../../PEP-073-generic-instances.md). Run on 25 December 2026 with the published typesugar 0.5.0 and TypeScript 5.9.3, on Node 22. `main` was 31 commits ahead of 0.5.0, with about six changed lines in the code that finds instances.

`repros/run.sh <path to node_modules>` runs everything here; add a case's number to run only that one. It took 24 s.

## Programs (`repros/cases/`)

Each goes through `typesugar check` and `typesugar expand`.

| Program                     | What 0.5.0 does                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-derive-containers`      | TS9106 for fields of `Set`, `Record`, `Map` and `Set[]`, with `eqSet`, `eqRecord` and `eqMap` imported. `Date`, arrays and a `[string, number]` work |
| `02-impl-on-function`       | `@impl Eq<Set<A>>` on a generic function: a warning that the tag was ignored, then TS9001 and TS9106                                                 |
| `02b-impl-on-const-arrow`   | The same tag on a generic arrow function: TS9001                                                                                                     |
| `02c-bare-impl-function`    | `@impl` alone on a function: ignored, with the same warning                                                                                          |
| `03-derived-in-generic`     | TS9011 for `derived<Clone<Feature<G>>>()`                                                                                                            |
| `04-hand-written`           | One hand-written `Eq<Set<string>>` serves fields, optional fields, arrays and `summon`, with two warnings                                            |
| `05-operator`               | `===` uses that instance for `Set<string>`; on `Set<number>` and `string[]` it stays reference equality, with no message                             |
| `06-derive-generic`         | `@derive(Eq)` on `Box<T>`: TS9106, "T lacks Eq"                                                                                                      |
| `06b-derive-generic-clone`  | `@derive(Clone)` on `Box<T>`: accepted. `clone` copies the `T` by reference, and its type is written `Box`, without an argument                      |
| `06c-derive-generic-debug`  | The same for `Debug`                                                                                                                                 |
| `07-summon`                 | TS9001 for `summon<Eq<string[]>>()`, although `@derive(Eq)` accepts a `string[]` field                                                               |
| `08-implicit`               | TS9001 for an `= implicit()` parameter at `Set<string>`                                                                                              |
| `08b-implicit-in-generic`   | TS9001 for `Eq<Set<A>>` with an `Eq<A>` parameter in scope                                                                                           |
| `09-recursive-array`        | Works                                                                                                                                                |
| `09b-recursive-set`         | Works with a hand-written `Eq<Set<Tree>>`                                                                                                            |
| `09c-mutual`                | Works                                                                                                                                                |
| `10-other-derives`          | `Clone`, `Debug` and `Json` accept containers; `Hash`, `Ord` and `Show` give TS9106                                                                  |
| `11-ambiguous`              | Two `Eq<Set<string>>` in scope: `summon` says ambiguous (TS9999); `@derive` says "Set<string> lacks Eq"                                              |
| `12-fp-option`              | TS9106 for fields of `Option<string>` and `Either<string, number>`                                                                                   |
| `13-readonly`               | An `Eq<Set<string>>` doesn't serve `ReadonlySet<string>`                                                                                             |
| `20-box-clone-wrong`        | `summon<Clone<Box<Date>>>()` doesn't find the `Clone` derived on `Box<T>`: TS9001                                                                    |
| `21-hand-array-ignored`     | An `Eq<string[]>` in scope is ignored by `@derive(Eq)`, with no message                                                                              |
| `22-holes`                  | Derived `Eq` calls `[, 1]` and `[0, 1]` equal; `eqArray(eqNumber)` doesn't                                                                           |
| `23-lossy`                  | Derived `Debug` prints a `Set` as `{}`; derived `Json` writes `{}` and reads back a plain object typed `Set`                                         |
| `24-summon-A`               | `summon<Eq<A>>()` doesn't see the function's own `Eq<A>` parameter: TS9001                                                                           |
| `24b-op-A`                  | `x === y` on `A` does see it                                                                                                                         |
| `25-date-home`              | With `Eq` imported from `typesugar`, `summon<Eq<Date>>()` works and a derived `Date` field gives TS9106                                              |
| `25b-date-std`              | With `Eq` imported from `@typesugar/std`, both work                                                                                                  |
| `27-self-ref-first`         | `eqSet(Tree.Eq)` written above `Tree` passes `check` and throws when the module loads                                                                |
| `27b-self-ref-after`        | Written below `Tree`, it works                                                                                                                       |
| `28-summon-derived-generic` | TS9001 and TS9106 for `Eq<Box<number>>`                                                                                                              |
| `28b-derived-box`           | `derived<Eq<Box<number>>>()` as a `const` works                                                                                                      |
| `30-mixed-tuple`            | `[Money, number]` with a derived `Eq<Money>`: TS9106. `Money[]` works                                                                                |
| `31-rec-index`              | An `Eq<Record<string, number>>` also serves `{ [k: string]: number }`                                                                                |
| `32-method-sugar`           | `a.equals(b)` on a `Set` with an instance in scope: TS2339                                                                                           |
| `34-literal-union`          | `summon<Eq<"s" \| "m">>()`: TS9001, although a derived field of that type works                                                                      |
| `35-literal-one`            | The same for `"s"` and for `string \| null`                                                                                                          |
| `36-element-shapes`         | Derived `Eq` handles `readonly string[]`, `(string \| null)[]` and `("s" \| "m")[]` in place                                                         |
| `36b-set-literal`           | An `Eq<Set<string>>` doesn't serve `Set<"s" \| "m">`                                                                                                 |
| `37-method-derived`         | `x.equals(y)` works on a type with a derived `Eq`, and gives TS2339 on a `Date`                                                                      |

## Prototype

- `match.mjs`: finds generic instances among a file's own declarations and the exports of the modules it imports, matches them to goals through TypeScript's checker, and prints the expression it would emit. std's functions don't have the tag yet, so their names are given on the command line.
- `goals-std.ts`, `goals-other.ts`, `goals-refused.ts`: goals over std's containers; goals over fp's `Option` and `Either`, tuples and user types, with two overlapping instances; and declarations and types it must refuse.
- `emitted.ts`: the code the PEP proposes to emit for a `Set`, a `Map`, a recursive `Set` and a generic interface, written by hand. It type-checks under `--strict` and prints `true false` three times, as it should.
- `literal.ts`: which instances for `string` TypeScript lets stand in for `"s" | "m"`. `Eq`, `Hash`, `Ord`, `Show` and `Debug` can; `Clone` and `Json` can't.

## Measurements

One session, on a machine with other work (load about 19), so compare the figures with each other and not with other sessions.

**What finding instances costs today**, from a CPU profile of `typesugar check` on copies of three examples. Read with `profile.mjs`, counting a function and all it calls. Some of the examples' packages weren't installed, so their macros didn't expand.

| Example (`examples/dry-runs/`) | Whole `check` | `resolveInstance` | Of that, reading modules' exports (`scanModule`) |
| ------------------------------ | ------------: | ----------------: | -----------------------------------------------: |
| `fp-domain`                    |      2,947 ms |      77 ms (2.6%) |                                            72 ms |
| `rest-api`                     |      2,654 ms |      54 ms (2.0%) |                                            41 ms |
| `data-pipeline`                |      2,672 ms |       2 ms (0.1%) |                                   not in profile |

**What matching costs**, in the prototype: 429 checker calls and 13 ms for the 21 goals of `goals-std.ts` (28 ms with five other programs running), including the checker's first look at each goal's type.

**What the comparison costs at run time**: two sets of three strings, 5 million calls, median of seven rounds (`run-time.mjs`).

| Code                          | Time for each call | Range        |
| ----------------------------- | -----------------: | ------------ |
| `eqSet(eqString)` in a const  |              97 ns | 90–125 ns    |
| `eqSet(eqString)` each call   |             114 ns | 104–141 ns   |
| Written by hand, with `has()` |              12 ns | 11.9–13.6 ns |
