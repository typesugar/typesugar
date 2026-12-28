# Finding instances: programs, results and prototypes

Evidence for [PEP-076](../../PEP-076-finding-instances.md), from 27 December 2026, with TypeScript 6.0.3 and Zod 3.22.4.

`./run.sh <built checkout of typesugar>` runs everything here with that checkout; add a program's name to run only that one. The programs are for the commits below: `14-map-like` throws on a later `main`, as collections' `MapLike` has no `iterator` any more.

## The programs

Each is run with `typesugar run`. **main** is a292f5226. **#332** is 8921e2d1e, which has PEP-073's generic instances. **Prototype** is #332 with this PEP's option 1, filled in published functions, bounds and several types.

| Program (`programs/`)         | What it does                                                      | main                            | #332                                                     | Prototype                       |
| ----------------------------- | ----------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------- | ------------------------------- |
| `01-no-parameter`             | Leaves out a plain instance parameter (`topoSortG(g)`)            | TypeError when it runs          | TypeError when it runs                                   | The same: nothing to fill in    |
| `02-untagged`                 | An `Eq<Money>` without a tag                                      | Works                           | Another `Eq` is derived, with a warning that names yours | As #332                         |
| `03-one-parameter`            | A typeclass with one type                                         | Works                           | Works                                                    | Works                           |
| `04-late-result`              | `nodeList(links)`: the result is the instance's                   | TS9001                          | Runs; the result is `unknown[]`                          | Works: `number[]`               |
| `05-late-second-instance`     | An `Eq<N>` where only the graph's instance knows `N`              | TS9001                          | TS9001: `Eq<unknown>`                                    | Works                           |
| `06-written-types`            | The type arguments written out                                    | TS9001                          | Works                                                    | Works                           |
| `07-known-from-argument`      | Another argument says `N`                                         | TS9001                          | Works                                                    | Works                           |
| `08-wrong-argument`           | `has(links, "one")`, where the nodes are numbers                  | TS9001: `<Links, unknown, …>`   | TS9001: `<Links, string, …>`                             | As #332; the message is Wave 3  |
| `09-alias`                    | An instance for an alias of `Map<string, string[]>`               | TS9012                          | Works                                                    | Works                           |
| `10-transitive`               | The instance is two imports away                                  | TS9001                          | TS9001                                                   | As #332; the message is Wave 4  |
| `11-generic-caller-passes-on` | A generic function hands on its own instance                      | TS9001                          | Works                                                    | Works                           |
| `12-generic-caller-without`   | A generic function that has none to hand on                       | TS9001                          | TS9001                                                   | As #332; the message is Wave 4  |
| `13-subclass`                 | The instance is for the base class                                | TS9001                          | TS9001, with a note that names the instance              | As #332                         |
| `14-map-like`                 | `mapLike<K, V>(): MapLike<Map<K, V>, K, V>`                       | The tag is ignored, then TS9001 | TS9012                                                   | Works                           |
| `15-map-like-builtin`         | Collections' own instance for `Map`, which has no tag             | TS9001                          | TS9001                                                   | As #332: the tag is Wave 4      |
| `16-seq`                      | `head(chunk) + 1`, for a class of ours                            | TS9012                          | Runs; the result is `unknown`                            | Works                           |
| `17-schema-f`                 | `Schema<ZodF>`, for a type function                               | TS9001                          | TS9001                                                   | TS9001: it can't be rescued     |
| `18-schema-two`               | An instance for `ZodType<A>`, called with a `ZodObject`           | The tag is ignored, then TS9001 | TS9012, TS9001                                           | TS9001: a bound says it instead |
| `19-schema-bound`             | `<S extends ZodType>(): Parses<S, output<S>>`                     | The tag is ignored, then TS9001 | TS9012, TS9001                                           | Works                           |
| `20-sync-async`               | One database answers with a value, the other with a promise       | TS9012                          | Runs; the results are `unknown`                          | Works, with both types          |
| `21-derive-field`             | `@derive(Eq, Ord, Hash)` with a field that has instances in scope | TS9106 for `Ord` and `Hash`     | TS9106 for `Ord` and `Hash`                              | As #332: PEP-073 Wave 2         |
| `22-method-and-new`           | `= implicit()` in a constructor                                   | Throws when it runs             | Throws when it runs                                      | Works                           |
| `23-as-value`                 | `graphs.map(nodeList)`                                            | TS9001                          | TypeError when it runs; `check` reports it               | The same                        |

`programs/check.ts` has the types of such calls, right and wrong, for `typesugar check`. The prototype accepts the three right ones and reports the four wrong ones: TS2322 for a `string[]` that is a `number[]`, TS2741 for a missing property of a parsed value, TS9001 for `has(links, "one")`, TS2339 for `n.nope` on a number.

## The options

`options/` has the shapes of the PEP's table as plain TypeScript, without typesugar. `types.mjs` prints the type of each exported constant.

| File                        | Option                                                | Shows                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `witness.ts`, `witness2.ts` | 1. The instance in the call                           | `number[]`, `[string, Date][]` and `{ name: string; age?: number }`; typed callbacks; `undefined` for a parameter in between; `undefined!` for what a generic instance needs; `new` |
| `table.ts`                  | 2. A table that instances add to by interface merging | The right types without an instance in the call. `getOr3(map, 7, "x")`, on a `Map<string, Date>`, is accepted. A class with the same fields matches the row of another              |
| `phantom.ts`                | A member on the library's class that says its types   | Right, but it needs the library's class to change                                                                                                                                   |
| `assoc.ts`                  | 3. The types as members of the instance               | `number[]` for a constant; `unknown[]` for a generic instance, even in the call                                                                                                     |

Option 4, writing the type arguments, was not built: `topoSort<Links, number, Link>(links)` needs a name for `Link` in the caller's file, which a library doesn't have to export.

## Published functions

`published/brand.ts` has a parameter `S: Implicit<Show<A>> = implicit()` in thirteen places, and `sugar.d.ts` the type. `tsc` 6.0.3 and 7.1.2 with `--declaration --emitDeclarationOnly` keep `Implicit` in all of them: functions, methods of an object literal, a class expression, a class field, a namespace and a returned object, a computed name, `satisfies`, a conditional, a list, and a function that another one returned.

Two other forms lose it. A plain alias, `type Implicit<T> = T`, is gone from the class expression and from the function that another one returned. A comment, `/** @implicit */`, is gone from every type that TypeScript infers.
