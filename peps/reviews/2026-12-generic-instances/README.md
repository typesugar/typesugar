# Generic instances: what works today, and a prototype of the matching

Evidence for [PEP-073](../../PEP-073-generic-instances.md). Run on 25 December 2026 with the published typesugar 0.5.0 and TypeScript 5.9.3, on Node 22. `main` was 31 commits ahead of 0.5.0, with about six changed lines in the code that finds instances.

`repros/run.sh <path to node_modules>` runs everything here; add a case's number, or `goals`, `output`, `strict` or `time`, to run only that part. All of it takes about a minute.

## Programs (`repros/cases/`)

Each goes through `typesugar check` and `typesugar expand`.

| Program                       | What 0.5.0 does                                                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-derive-containers`        | TS9106 for fields of `Set`, `Record`, `Map` and `Set[]`, with `eqSet`, `eqRecord` and `eqMap` imported. `Date`, arrays and a `[string, number]` work                       |
| `02-impl-on-function`         | `@impl Eq<Set<A>>` on a generic function: a warning that the tag was ignored, then TS9001 and TS9106                                                                       |
| `02b-impl-on-const-arrow`     | The same tag on a generic arrow function: TS9001                                                                                                                           |
| `02c-bare-impl-function`      | `@impl` alone on a function: ignored, with the same warning                                                                                                                |
| `03-derived-in-generic`       | TS9011 for `derived<Clone<Feature<G>>>()`                                                                                                                                  |
| `04-hand-written`             | One hand-written `Eq<Set<string>>` serves fields, optional fields, arrays and `summon`, with two warnings                                                                  |
| `05-operator`                 | `===` uses that instance for `Set<string>`; on `Set<number>` and `string[]` it stays reference equality, with no message                                                   |
| `06-derive-generic`           | `@derive(Eq)` on `Box<T>`: TS9106, "T lacks Eq"                                                                                                                            |
| `06b-derive-generic-clone`    | `@derive(Clone)` on `Box<T>`: accepted. `clone` copies the `T` by reference, and its type is written `Box`, without an argument                                            |
| `06c-derive-generic-debug`    | The same for `Debug`                                                                                                                                                       |
| `07-summon`                   | TS9001 for `summon<Eq<string[]>>()`, although `@derive(Eq)` accepts a `string[]` field                                                                                     |
| `08-implicit`                 | TS9001 for an `= implicit()` parameter at `Set<string>`                                                                                                                    |
| `08b-implicit-in-generic`     | TS9001 for `Eq<Set<A>>` with an `Eq<A>` parameter in scope                                                                                                                 |
| `09-recursive-array`          | Works                                                                                                                                                                      |
| `09b-recursive-set`           | Works with a hand-written `Eq<Set<Tree>>`                                                                                                                                  |
| `09c-mutual`                  | Works                                                                                                                                                                      |
| `10-other-derives`            | `Clone`, `Debug` and `Json` accept containers; `Hash`, `Ord` and `Show` give TS9106                                                                                        |
| `11-ambiguous`                | Two `Eq<Set<string>>` in scope: `summon` says ambiguous (TS9999); `@derive` says "Set<string> lacks Eq"                                                                    |
| `12-fp-option`                | TS9106 for fields of `Option<string>` and `Either<string, number>`                                                                                                         |
| `13-readonly`                 | An `Eq<Set<string>>` doesn't serve `ReadonlySet<string>`                                                                                                                   |
| `20-box-clone-wrong`          | `summon<Clone<Box<Date>>>()` doesn't find the `Clone` derived on `Box<T>`: TS9001                                                                                          |
| `21-hand-array-ignored`       | An `Eq<string[]>` in scope is ignored by `@derive(Eq)`, with no message                                                                                                    |
| `22-holes`                    | Derived `Eq` calls `[, 1]` and `[0, 1]` equal; `eqArray(eqNumber)` doesn't                                                                                                 |
| `23-lossy`                    | Derived `Debug` prints a `Set` as `{}`; derived `Json` writes `{}` and reads back a plain object typed `Set`                                                               |
| `24-summon-A`                 | `summon<Eq<A>>()` doesn't see the function's own `Eq<A>` parameter: TS9001                                                                                                 |
| `24b-op-A`                    | `x === y` on `A` does see it                                                                                                                                               |
| `25-date-home`                | With `Eq` imported from `typesugar`, `summon<Eq<Date>>()` works and a derived `Date` field gives TS9106                                                                    |
| `25b-date-std`                | With `Eq` imported from `@typesugar/std`, both work                                                                                                                        |
| `27-self-ref-first`           | `eqSet(Tree.Eq)` written above `Tree` passes `check` and throws when the module loads                                                                                      |
| `27b-self-ref-after`          | Written below `Tree`, it works                                                                                                                                             |
| `28-summon-derived-generic`   | TS9001 and TS9106 for `Eq<Box<number>>`                                                                                                                                    |
| `28b-derived-box`             | `derived<Eq<Box<number>>>()` as a `const` works                                                                                                                            |
| `30-mixed-tuple`              | `[Money, number]` with a derived `Eq<Money>`: TS9106. `Money[]` works                                                                                                      |
| `31-rec-index`                | An `Eq<Record<string, number>>` also serves `{ [k: string]: number }`                                                                                                      |
| `32-method-sugar`             | `a.equals(b)` on a `Set` with an instance in scope: TS2339                                                                                                                 |
| `34-literal-union`            | `summon<Eq<"s" \| "m">>()`: TS9001, although a derived field of that type works                                                                                            |
| `35-literal-one`              | The same for `"s"` and for `string \| null`                                                                                                                                |
| `36-element-shapes`           | Derived `Eq` handles `readonly string[]`, `(string \| null)[]` and `("s" \| "m")[]` in place                                                                               |
| `36b-set-literal`             | An `Eq<Set<string>>` doesn't serve `Set<"s" \| "m">`                                                                                                                       |
| `37-method-derived`           | `x.equals(y)` works on a type with a derived `Eq`, and gives TS2339 on a `Date`                                                                                            |
| `41-summon-between`           | A `summon<Eq<A>>()` between two types that refer to each other works                                                                                                       |
| `42-scan-switch`              | `import { helper }` from a module that also exports an `Eq<Set<string>>`: `summon` uses that instance, with no message                                                     |
| `43-extends-built-in`         | `@derive(Eq)` on types that extend `Set` or `Map`, or intersect one: accepted, and compares `size`. `Clone` is `{ ...a }`. `Array` and `Date` are refused                  |
| `45-primitive-instance`       | A case-insensitive `Eq<string>` in the file: `summon` uses it, a derived `string` field doesn't. Prints `summoned true derived false`                                      |
| `46-tuple-instance`           | An `Eq<[string, number]>` in the file is ignored by a derived field of that type, labelled or not                                                                          |
| `47-local-type`               | A derive on an interface in a function writes a `namespace` there. `build` works; `check --strict` gives TS1235                                                            |
| `48-primitive-scanned`        | An `Eq<string>` from a module imported for something else, with `Eq` from `@typesugar/std`: `summon<Eq<string>>()` is ambiguous (TS9999); a derived `string` field works   |
| `48b-primitive-scanned-alone` | The same with `Eq` from `typesugar`: `summon` uses the other module's instance, with no message                                                                            |
| `49-order`                    | `summon<Eq<Tree>>()` above `Tree`, whose `Eq` is derived: a copy in place, with TS9009. Inside a function, or below, it is `Tree.Eq`                                       |
| `50-unused-parameter`         | `@derive(Eq)` on `Tagged<Tag> { value: number }`: accepted, and `Tagged.Eq.equals(x, x)` works                                                                             |
| `51-clone-containers`         | Derived `Clone` copies `Set`, `Map` and `Record` fields in place, with `cloneDate` for the dates in them                                                                   |
| `52-hash-disagrees`           | `hashArray` differs for two arrays that an order-free `Eq<string[]>` calls equal, and `hashString` for "A" and "a", also in `hashSet`                                      |
| `53-order-uses`               | Above `Tree`, `===` gives TS9001 and `implicit()` derives a copy, with TS9009                                                                                              |
| `54-order-const`              | `summon` above a hand-written `const eqM` passes `check`. Loading the module throws `ReferenceError: Cannot access 'eqM' before initialization`                            |
| `55-primitive-others`         | With an instance of the file's own for `string` in each of `Hash`, `Ord`, `Show`, `Debug`, `Json` and `Clone`, a derived `name: string` uses none of them, with no message |
| `56-array-scanned`            | Two modules imported for something else each export an `Eq<string[]>`. A derived `string[]` field compares in place and compiles                                           |
| `56b-array-ambiguous`         | There, `summon<Eq<string[]>>()` is ambiguous                                                                                                                               |
| `57-generic-runs`             | `Box.Clone.clone(b)` and `Tagged.Eq.equals(x, y)`, with `Tag` unused, compile and run. The `.d.ts` of both is TS2314                                                       |
| `58-nested-above`             | `summon<Eq<Tree[]>>()` and `implicit()` above a derived `Tree`: TS9001. `summon` for a type with a `Tree` field derives a copy                                             |
| `59-const-above`              | Above a hand-written constant, `===` and `implicit()` are inlined and work. `summon` throws, but works in a callback that runs later                                       |
| `59b-const-not-inlined`       | The same with a constant that can't be inlined: all three throw                                                                                                            |
| `60-hash-date`                | `@derive(Hash)` refuses a `Date` field, with `hashDate` imported                                                                                                           |
| `60b-hash-type`               | It refuses a field of a type that derives `Hash` too. Case 10 shows arrays and containers refused                                                                          |

`repros/strict-install/` is a project that can import only `typesugar`, as with pnpm. `summon<Eq<Date>>()` gives TS9001 there, and in a project where `@typesugar/std` resolves it works (`25-date-home`).

## Prototype

- `match.mjs`: finds concrete and generic instances among a file's own declarations and the exports of the modules it imports, matches them to goals through TypeScript's checker, chooses, and prints the expression, which of the two forms it is emitted in, and the function it belongs in. std's functions don't have the tag yet, so their names are given on the command line. Each goal in the `goals-*.ts` files has its expected answer beside it. All 58 match, and so do the 13 derived types of `goals-derived.ts`, `goals-settled.ts` and `goals-lists.ts`.
- `goals-std.ts`, `goals-other.ts`: std's containers and narrower primitives; fp's `Option` and `Either`, tuples, derived companions, overlapping instances and types local to a function.
- `goals-refused.ts`: seven declarations that must give TS9012, and types with no end.
- `goals-scanned.ts`, `goals-named.ts`, `goals-own.ts`: an instance that comes with an import made for something else, the same one imported by name, and a file with instances of its own.
- `goals-barrel.ts`: std's `eqSet` through a module of the project, so filled on first use. `goals-home.ts`: std's instances with `Eq` imported from `typesugar`, one of them replaced by an instance from another module (TS9053).
- `goals-derived.ts`: which derived types warn (TS9108) and which are refused, in a file with its own `Eq<string>`. `goals-settled.ts`: an `Eq<Set<string>>` in the file lifts the refusal. `goals-lists.ts`: instances for arrays and tuples that came with other imports.
- `built-in-base.mjs`, `built-in-base.ts`: the test that refuses a derive on a type with a `Set`, `Map` or the like underneath, on 14 types.
- `emitted.ts`: the output the PEP proposes, written by hand. It type-checks under `--strict` and prints `true false` six times, as it should.
- `cycle/`: two files whose types hold sets of each other, with constants (`eager/`) and with variables filled on first use (`first-use/`). Loaded from either end, the first throws `TypeError: Cannot read properties of undefined (reading 'Eq')` and the second prints `true false`. `cycle/barrel/` is the same for `eqSet` through a barrel that re-exports the file that uses it: the constant throws at the first comparison.
- `literal.ts`: which instances for `string` TypeScript lets stand in for a literal union, a branded string and a template string. `Eq`, `Hash`, `Ord`, `Show` and `Debug` can; `Clone` and `Json` can't.

`match.mjs` asks the checker for `getSymbolsInScope`, `getSymbolAtLocation`, `getAliasedSymbol`, `getExportsOfModule`, `getTypeOfSymbol`, `getTypeFromTypeNode`, `getSignatureFromDeclaration`, `getReturnTypeOfSignature`, `getTypeArguments`, `getIndexInfosOfType`, `isTypeAssignableTo`, `isTupleType`, `resolveName`, `getPropertiesOfType`, `getTypeAtLocation`, `getNonNullableType`, `isArrayType` and `typeToString`. `built-in-base.mjs` adds `getDeclaredTypeOfSymbol` and `getBaseTypes`.

## Measurements

On a machine with other work (load 13–27), so compare times only within a table.

**What finding instances costs today**, from a CPU profile of `typesugar check` on copies of three examples. Read with `profile.mjs`, counting a function and all it calls. Some of the examples' packages weren't installed, so their macros didn't expand.

| Example (`examples/dry-runs/`) | Whole `check` | `resolveInstance` | Of that, reading modules' exports (`scanModule`) |
| ------------------------------ | ------------: | ----------------: | -----------------------------------------------: |
| `fp-domain`                    |      2,947 ms |      77 ms (2.6%) |                                            72 ms |
| `rest-api`                     |      2,654 ms |      54 ms (2.0%) |                                            41 ms |
| `data-pipeline`                |      2,672 ms |       2 ms (0.1%) |                                   not in profile |

**What `check` asks the type checker**, counted by `count-calls.cjs`. The count was the same on both runs. It is the measure for Wave 1's limit. In a copy of the example that can import typesugar 0.5.0:

```bash
node --require ./count-calls.cjs node_modules/typesugar/dist/cli.js check
```

| Example     | Checker calls |
| ----------- | ------------: |
| `fp-domain` |        11,344 |
| `rest-api`  |         3,571 |

**What matching costs**, in the prototype: 514 checker calls and 30 ms for the 26 goals of `goals-std.ts` (with five other programs running), including the checker's first look at each goal's type.

**What the comparison costs at run time** (`run-time.mjs`), the median of eleven rounds of 2 million calls for the sets and 20 million for the numbers. The sets hold three strings. On numbers the instance does almost nothing, so the difference is the cost of reaching it.

| Code                                | Time for each call | Range   |
| ----------------------------------- | -----------------: | ------- |
| Sets: a constant                    |             105 ns | 80–141  |
| Sets: filled on first use, `??=`    |             104 ns | 81–138  |
| Sets: the same, through a function  |             108 ns | 82–164  |
| Sets: built at each call            |             120 ns | 95–152  |
| Sets: written by hand, with `has()` |              12 ns | 10–16   |
| Numbers: a constant                 |             3.9 ns | 3.4–4.7 |
| Numbers: filled on first use, `??=` |             4.3 ns | 3.5–8.2 |
