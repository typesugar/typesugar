# PEP-080: Function Values, and Files That Work Without typesugar

**Status:** Draft
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-076](PEP-076-finding-instances.md) (finds the instance and writes it into the call; this builds on its Waves 3 and 4), [PEP-079](PEP-079-graph-and-collections.md) (the first user), [PEP-050](PEP-050-shipping-typesugar-libraries.md) (shipping a library), [PEP-071](PEP-071-typescript-7.md) (`typesugar lsp`)
**Diagram:** [flow](PEP-080-desugared-files-flow.html) (open in a browser; click a step)

## Summary

A library that is written with typesugar should be able to offer an entry that works in any TypeScript project. We call such an entry **desugared**: everything that typesugar does is done when the library is built, and nothing is left for its user's build.

```typescript
// packages/graph/src/0.ts, published as @typesugar/graph/0
import "typesugar/0";
import type { Graph } from "./types.js";
import * as algorithms from "./algorithms.js";

type Sorted = { ok: true; order: string[] } | { ok: false; cycle: string[] };
export const topoSort: (g: Graph) => Sorted = algorithms.topoSort;
export const hasCycles: (g: Graph) => boolean = algorithms.hasCycles;
```

Two things make this work:

1. **A function that is used as a value gets its instances**, as a call does. `algorithms.topoSort` needs a `GraphLike`, an `Eq` and a `Hash`. The type on the left says which ones, so typesugar writes the function that passes them.
2. **`import "typesugar/0"` checks the promise.** The build fails if an export still needs typesugar where it is used.

The first is a fault today: `check` accepts such a value without a word, and calling it throws.

## The problem

### A function value loses its instances

`labelOf` has an instance parameter, and `labelNumber` is there for it:

```typescript
export function labelOf<A>(a: A, L: Label<A> = implicit()): string { … }

export const typed: (a: number) => string = labelOf; // no error
typed(1); // throws: implicit() requires the typesugar transformer
```

TypeScript is right to accept it, because the parameter can be left out. PEP-076's Wave 3 fills in calls, and this isn't one. On that branch (5b87c0895):

| Where `labelOf` is used                                                 | Today                                                         |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| `const f: (a: number) => string = labelOf`, also with `labelOf<number>` | no error, throws                                              |
| An argument: `use(labelOf)`                                             | no error, throws                                              |
| A returned value, a property, an assignment, the default of a parameter | no error, throws                                              |
| `labelOf as F`                                                          | no error, throws                                              |
| `[1, 2].map(labelOf)`                                                   | TS2345, because `map` passes an index in the instance's place |
| `const own = labelOf; own(1)`                                           | works: `own` has the parameter too, and the call is filled in |
| A function around it: `(a: number) => labelOf(a)`                       | works                                                         |

PEP-076's Wave 4 makes the silent ones an error, TS9018, that says to write the last row. This PEP writes it for you.

### Nothing checks an entry without typesugar

A library author can write such functions by hand today. Nothing says when one is forgotten: `export { labelOf } from "./label.js"` builds, and a user without typesugar gets the run-time error above. `labelOf<number>` looks done and isn't. It is published with the parameter still in it:

```typescript
export declare const applied: (a: number, L?: Implicit<Label<number>>) => string;
```

## Function values

**The rule.** Where a function with `= implicit()` parameters is used as a value, and the type of that place is known and has no such parameters, typesugar writes a function that calls it:

```typescript
export const typed: (a: number) => string = labelOf;
// is checked, and built, as
export const typed: (a: number) => string = (a) => labelOf(a);
```

The call inside is then a call like any other. PEP-076 picks its instance and TypeScript checks it, so there is no second way to find an instance, and an error is the one that the call would give.

This happens where PEP-076 writes instances: in the text that TypeScript checks, before the types are worked out. I wrote these functions by hand for every place below, and all of them check, build and run on the Wave 3 branch.

| Place                                                                                             | What happens                                                                                              |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| A variable, property or parameter default with a type                                             | filled in                                                                                                 |
| An argument, also where the call works out the type: `each(1, labelOf)`                           | filled in                                                                                                 |
| A returned value, an assignment, `as F`, `satisfies { f: F }`                                     | filled in                                                                                                 |
| `F \| undefined`, `labelOf<number>`                                                               | filled in                                                                                                 |
| `[1, 2].map(labelOf)`                                                                             | filled in. The type of the place is `(value, index, array) => …`, so `index` no longer meets the instance |
| No type: `const own = labelOf`                                                                    | left alone. `own` keeps the parameter, and its calls are filled in                                        |
| A type that has the parameter: `const g: Labeller = labelOf`, with an `Implicit<…>` in `Labeller` | left alone, as its calls are filled in                                                                    |
| Any type: `const h: <A>(a: A) => string = labelOf`                                                | an error, TS9001: there is no `Label` for every `A`                                                       |

There is no rule for exports. An export is a variable with a type.

**What the function looks like.**

- It has the parameters that both the place and the function have. `fmt(a, width?, F = implicit())` in a place of `(a: number) => string` is `(a) => fmt(a)`. In `map` it is `(a, width) => fmt(a, width)`, and gets the index as its width, as in JavaScript.
- What stands before the dot is read once, where the value is used: `getApi().labelOf` becomes `((api) => (a) => api.labelOf(a))(getApi())`. For a module's name (`algorithms.topoSort`) nothing has to be kept.
- An instance that is made, such as `eqArray(eqNumber)`, is made once for the file, as it is for a call.
- A class is the same with `new`: `const make: new (p: Pool) => Db = PgDb` needs a class that extends it. That stays TS9018, which says how to write it.

**One thing to know: each use makes a new function.** `el.removeEventListener("click", handler)` doesn't find the function that `addEventListener("click", handler)` was given, if `handler` has an instance parameter. Give it a name once, and use that. The guide says so.

**In an editor without typesugar** nothing changes, except for `map(labelOf)`: that is an error there (TS2345) and is accepted by `check`. Extension calls and PEP-076's D1 are the same, and `typesugar lsp` closes the gap.

## `import "typesugar/0"`

It is the counterpart of `import "typesugar/required"`:

| Import                         | Says                                                 | Who is told                                               |
| ------------------------------ | ---------------------------------------------------- | --------------------------------------------------------- |
| `import "typesugar/required";` | This file doesn't work unless typesugar builds it    | Whoever builds the file without typesugar                 |
| `import "typesugar/0";`        | The same, and what it exports doesn't need typesugar | Also its author, when an export needs typesugar after all |

For each export, typesugar looks at its type as it will be published, and at everything the user reaches from it: members, results, parameters of callbacks. An export that is only passed on (`export { a } from`, `export *`) counts too, from a file or from a package.

**What needs typesugar where it is used:**

| Export                                                                           | Without typesugar         |
| -------------------------------------------------------------------------------- | ------------------------- |
| A function, method or constructor with an `Implicit<…>` parameter                | throws                    |
| A type marked `@opaque`: `Option<A>`, whose `.map()` is only there for typesugar | `x.map is not a function` |
| A macro: `comptime()`, a tagged template, a decorator, a label                   | throws, or does nothing   |

**What doesn't:** instances (`Point.Eq`, `labelNumber`) and typeclasses are ordinary values and types. An `@extension` function can be called as a function. TypeScript itself refuses `a + b` on a type with `@op`. The tags of a contract are comments.

```
error TS90xx: `topoSort` is exported from a desugared file, but still needs an `Eq` instance where it is called
  = help: write its type without the instance: `export const topoSort: (g: Graph) => … = topoSort`
```

typesugar looks at types and declarations, as `= implicit()` and `@opaque` are found today, so a rename or an alias changes nothing.

**One gap.** A library can add a method to another type with `declare global`, without giving it any JavaScript. Nothing in the types says that. The guide says not to load such a file from a desugared one.

## The path `/0`

`package.json` names the entry, and the path is the library's choice. We use `/0` for ours, and suggest it: `@typesugar/graph/0`. **It isn't a version.** It is the zero in "zero typesugar", and the docs say that where they first show it.

A path called `/0` works in Node 22 (`import` and `require`), TypeScript 5.9, 6.0 and 7.1 (`NodeNext`, `Node16` and `Bundler`), tsserver, ts-patch, esbuild, Vite 7 and webpack 5. An editor offers `0` after `@typesugar/graph/`.

`@typesugar/graph/0` has the functions of the main entry, for our own `Graph`. The main entry doesn't change: `topoSort(g)` there works for every graph and needs typesugar ([PEP-079](PEP-079-graph-and-collections.md)).

**Its types are right in every editor.** They are written out in the published file, so [PEP-076's D1](PEP-076-finding-instances.md#decisions), a plain editor that shows `unknown`, doesn't reach a user of a desugared entry.

## Other languages

All of these choose the instance when the function becomes a value, from the type of the place. I ran the Rust and Swift lines. The other two are from their documentation.

| Language | With a type                                                                 | Without one                                      |
| -------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| Rust     | `let f: fn(i32) -> String = label_of;`, `[1, 2].map(label_of)`              | an error, unless a later use says the type       |
| Swift    | `let f: (Int) -> String = labelOf`, `[1, 2].map(labelOf)`                   | an error, "`A` could not be inferred"            |
| Scala 3  | `val f: Int => String = labelOf` takes its `given` and is `a => labelOf(a)` | looks for a `given` right there                  |
| Haskell  | `f :: Int -> String; f = labelOf`                                           | `f` stays general, or is given a type by default |

We differ in the last column. `const own = labelOf` is ordinary TypeScript that works, because the type of `own` keeps the parameter.

## Alternatives

| Alternative                                                            | Why not                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Only the error** (TS9018, PEP-076's Wave 4)                          | It is clear, and it asks people to write by hand what typesugar knows. A `/0` entry would be one such function per export |
| **Only for exports**                                                   | A special rule. The same line would work with `export` and throw without it                                               |
| **A macro**, `desugar(algorithms.topoSort)`                            | A second form for what the type already says, and `map(labelOf)` would still throw                                        |
| **Bind the arguments at run time**: `(...args) => labelOf(...args, L)` | Puts the instance in the wrong place when an optional argument is left out                                                |
| **Second signatures in the main entry**                                | Decided against (PEP-079): two sets of types to keep the same, and TypeScript shows both                                  |
| **An option in the config** that lists the entries                     | Away from the file that makes the promise. `typesugar/required` is an import for the same reason                          |

## Plan

Both waves are small next to PEP-076's, because the instance is found and written by what Wave 3 has.

| Wave | What                                                                                                                                  | Size | Needs                    | Done when                                                                                                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Function values get their instances. TS9018 stays for what can't be written: a class, and a value that a macro made                   | M    | PEP-076's Waves 3 and 4  | Each row of the table of places has a test that runs the output, in `check`, `build`, `watch`, the plugins and the editor. A project without such values takes as long as before |
| 2    | `import "typesugar/0"` and its error. `@typesugar/graph/0`, with a project that uses it by plain `tsc`. The guide for library authors | M    | Wave 1, PEP-079's Wave 2 | Each row of "what needs typesugar" has a test, passed on from a file and from a package. The plain project checks and runs                                                       |

**Risks**

- **A place whose type changes.** In `useG(1, labelOf)` the call works out the type of the place, and a function written there can change what it works out. PEP-076 has the same question for calls, and the same answer: look again, four times at most, and otherwise leave it as written and report it.
- **Speed.** Wave 3 looks at calls. This looks at every name that isn't called, which is more. A file can only have one if it can see a function with such a parameter, which is known before.
- **Checking a large library.** Following the types of every export can go far: a class of the DOM has thousands of members. The check stops at types that come from TypeScript's own libraries.

## Left out

- **A desugared `@typesugar/std` or `@typesugar/fp`.** Their value is the syntax. Whether another package gets a `/0` is that package's question.
- **Checking the JavaScript.** Whether a built file still imports a macro package is for `typesugar doctor`.

## Decisions

| #      | Question                                                                   | Options                                                                                                                                                                                                                                               | Recommended |
| ------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| **D1** | Where does a function used as a value get its instances?                   | **A.** Wherever the type of the place is known, `map(labelOf)` included. **B.** The same, without `map(labelOf)` and others that a plain editor underlines: those stay an error. **C.** Nowhere: the error TS9018, and `/0` files are written by hand | A           |
| **D2** | May a desugared file export a type that is `@opaque`, such as `Option<A>`? | **A.** No, an error. **B.** Yes, with a warning, for those who only pass the value on                                                                                                                                                                 | A           |
| **D3** | Does `import "typesugar/0"` also do what `typesugar/required` does?        | **A.** Yes: one import, and a build without typesugar fails on it. **B.** No: a desugared file has both                                                                                                                                               | A           |
