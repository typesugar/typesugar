# PEP-080: Desugared Files

**Status:** Draft
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-050](PEP-050-shipping-typesugar-libraries.md) (shipping a library), [PEP-076](https://github.com/typesugar/typesugar/pull/348) (finds instances, and reports lost ones), [PEP-079](PEP-079-graph-and-collections.md) (the first user)
**Diagram:** [flow](PEP-080-desugared-files-flow.html) (open in a browser; click a step)
**Evidence:** [what was tried](reviews/2026-12-desugared-files/README.md)

## Summary

A library that is written with typesugar should be able to offer an entry that works in any TypeScript project. We call the file behind it **desugared**: all that typesugar does is done when the library is built, and nothing is left for the build of whoever uses it.

```typescript
// packages/graph/src/0.ts, published as @typesugar/graph/0
import "@typesugar/core/0";
import type { Graph } from "./types.js";
import * as algorithms from "./algorithms.js";

export type { Graph };
export const topoSort = (g: Graph) => algorithms.topoSort(g);
export const hasCycles = (g: Graph) => algorithms.hasCycles(g);
```

`algorithms.topoSort` works for every kind of graph, and typesugar has to pass it three instances: a `GraphLike`, an `Eq` and a `Hash`. Here the graph is always a `Graph`, so typesugar passes them when it builds this file:

```javascript
export const topoSort = (g) => algorithms.topoSort(g, graphLike(), eqString, hashString);
```

Such a file can be written once PEP-076's Wave 3 is in. **What is missing is the check that it keeps its promise.** This PEP adds two things:

1. **A function that is used as a value gets its instance, or an error.** `[1, 2].map(labelOf)` works, as it does in Rust. Where typesugar can't pass the instance, it says so (**D1**).
2. **`import "typesugar/0"`** makes the build fail if something that the file exports still needs typesugar where it is used.

## The problem

In this PEP, an **instance parameter** is one that typesugar fills in: `L` in `labelOf<A>(a: A, L: Label<A> = implicit()): string`.

**A forgotten export builds.** `export { labelOf } from "./label.js"` is fine for a user with typesugar. For one without, the call throws "implicit() requires the typesugar transformer". Neither build says a word.

**A function that is used as a value can lose its instance parameter.** TypeScript is right to accept these, because the parameter can be left out. Each throws when it is called:

```typescript
export const typed: (a: number) => string = labelOf;
use(labelOf); // use(f: (a: number) => string)

const table = { label: labelOf };
export const api: { label: (a: number) => string } = table;
```

PEP-076's Wave 4 reports the first two (TS9018), and tells you to write a function. It doesn't see the third, where the function is inside a value. The published type of `api` is clean, so a look at the exports can't find it either.

## A function used as a value

**The rule.** Where such a function goes to a place with a type, and the place says what it is called with, typesugar writes a function that passes the instance. In any other place where the instance would be lost, it is an error, TS9018. So an instance only gets lost without a word where a type says nothing, such as `any`.

```typescript
const labels = [1, 2].map(labelOf);
button.addEventListener("click", onClick);
button.removeEventListener("click", onClick);
```

```javascript
const labels = [1, 2].map(labelOf$1);
button.addEventListener("click", onClick$2);
button.removeEventListener("click", onClick$2);
function labelOf$1(a) {
  return labelOf(a, labelNumber);
}
function onClick$2(e) {
  return onClick(e, logEvent);
}
```

**How.** It is PEP-076's step for calls, not a second one. In the text that TypeScript checks, `labelOf` becomes `(a) => labelOf(a)`, and the call in it is an ordinary call. TypeScript decides its types, typesugar finds its instance by the usual rules, and errors point at `labelOf`. The output is the only new thing: uses that pass the same constant instances share one function at the end of the file, so `removeEventListener` gets the function that was added.

A throwaway version was built and run. The TS9018 rows aren't in it. In this table, `F` is `(a: number) => string`.

| Code                                                                                                                                                    | On PEP-076's Wave 3                  | With this PEP                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------- |
| `const f: F = labelOf`, an argument, a result, a default, `as F`, `promise.then(labelOf)`, `{ f: labelOf }` and `[labelOf]` in a place with such a type | throws                               | works                                                                                    |
| `bus.addEventListener("saved", onClick)`, `async (): Promise<F> => labelOf`: a place with several types, of which one can be called                     | throws                               | works                                                                                    |
| `[1, 2].map(labelOf)`, `filter`                                                                                                                         | TS2345, about a number and a `Label` | works, and the index doesn't get to the instance                                         |
| `pipe(labelOf<number>, (s) => s.length)`, and `pipe(fmtNum, …)` for a `fmtNum(a: number, L = implicit())`                                               | throws                               | works                                                                                    |
| `pipe(labelOf, …)`, where nothing says the `A`                                                                                                          | throws                               | TS9001, "No instance found for `Label<unknown>`": write `labelOf<number>`                |
| An overloaded function, where the place has one signature                                                                                               | throws                               | works. For an overload without an instance, it stays the function itself                 |
| `export const topoSort: (g: Graph) => Order<string> = algorithms.topoSort`                                                                              | throws                               | works                                                                                    |
| A variable that can change (also an imported one), a parameter, or an object's member: `const f: F = o.labelOf`                                         | throws                               | TS9018, with the fix `(a) => o.labelOf(a)`                                               |
| A class: `const make: new (n: number) => Db = Db`                                                                                                       | throws                               | TS9018, with the help that PEP-076's Wave 4 gives                                        |
| The function already in a value: `const table = { label: labelOf }`, then `const api: { label: F } = table`                                             | throws                               | TS9018 where the value is used                                                           |
| A place with overloads, a rest parameter, members or its own type parameters; a function that uses `this`                                               | throws                               | TS9018                                                                                   |
| A function that takes one: `const run: (f: typeof labelOf) => string = use`, where `use` takes an `F`                                                   | `run(labelOf)` throws                | TS9018                                                                                   |
| `const own = labelOf`, `{ f: labelOf } satisfies { f: F }`                                                                                              | works                                | The same. The value keeps its own type, with the parameter, so calls of it are filled in |
| A place that has the parameter, or passes an instance: `(a: number, L: Label<number>) => string`                                                        | works                                | The same                                                                                 |

```
error TS9018: `table` loses the instance `L` of `labelOf` here. A call of it would throw
  = note: `label` is used as `(a: number) => string`
  = help: write a function where it is put in: `label: (a: number) => labelOf(a)`
```

**What it can't see:** a value that goes to `any`, `unknown`, `object` or `Function`. Its type says nothing any more.

**Which function you have.** It isn't `labelOf` itself: `Set<unknown>.has(labelOf)` is false for one that was added as an `F`. Two uses in one file share a function if they call the same function, with as many arguments, and pass the same constants, also constants that are made from others (`labelArray(labelNumber)`). Another name for it (`import { labelOf as show }`) or another type of the place (a `MouseEvent` in one, an `Event` in the other) makes no difference. They don't share one:

- **In two files.** With `add` in one and `remove` in the other, the listener stays, without an error. Give it a name once, and import that: `export const onClick: Listener = handler`.
- **For an instance of the enclosing function**: its own parameter, as in `<A>(xs: A[], L: Label<A> = implicit()) => xs.map(labelOf)`, or a constant in it. The function is written in that place, and is a new one for each use and each run, as `(a) => labelOf(a, L)` is.

**How a loss is found** where nothing is written: TypeScript allows it only because the parameter can be left out. So Wave 2 first tries this: in the text that TypeScript checks, the parameter is required. TypeScript then finds the loss itself, also inside values, and typesugar words the error. On a small stand-in it found every loss but two: `(...args: any[])` and `as F`, which typesugar has to look at itself. It also refused two safe rows, which Wave 2 has to let through: `satisfies`, and a place with `L?: Implicit<…>`. Two more things are open: every call has to be filled in in that text, and a published `.d.ts` says that the parameter can be left out. If it doesn't work out, typesugar compares the two types itself.

## `import "typesugar/0"`

It is the counterpart of `import "typesugar/required"`, and does the same and more, so a file has one or the other:

| Import                         | The file needs typesugar to be built | What it exports needs typesugar                     |
| ------------------------------ | ------------------------------------ | --------------------------------------------------- |
| `import "typesugar/required";` | Yes                                  | Maybe                                               |
| `import "typesugar/0";`        | Yes                                  | No. The library's own build fails if something does |

Without typesugar, the bundler or Node can't find either import. TS9705, the warning about a file that has no such import, accepts both.

Packages that don't depend on `typesugar`, such as graph, have `@typesugar/core/0`, as they have `@typesugar/core/required`. `typesugar build` takes the import out of the JavaScript and the `.d.ts`.

**Publish the `.d.ts` that typesugar writes:** by `typesugar build`, or by tsup with `withTypesugar({ dts: true })`. TypeScript alone doesn't know the instances. tsup with only our plugin, as std is built today, wrote `order: unknown[]` for a function like `topoSort`, without an error. ts-patch does so too, and leaves the import in.

**The rule for an export:** nothing that TypeScript accepts on it may fail for want of typesugar. typesugar looks at the type of each export, and at what a user gets from it: members, results, and what a callback is called with. What is only passed on counts too (`export … from`), from a file or a package.

| An error                                                          | Without typesugar                 | What to write                                   |
| ----------------------------------------------------------------- | --------------------------------- | ----------------------------------------------- |
| An instance parameter, on a function, method or constructor       | A call throws                     | `(g: Graph) => algorithms.topoSort(g)`          |
| A value of an `@opaque` type: `first(g): Option<string>` (**D2**) | `x.map()` is accepted, and throws | `(g: Graph) => toNullable(algorithms.first(g))` |
| A macro: `comptime()`, a tagged template, a decorator, a label    | Throws, or does nothing           | Leave it out: only typesugar's users can use it |
| `any` or `Function` as the type of the export itself              | Not known                         | Its type                                        |

```
error TS90xx: `topoSort` is exported from a desugared file, but a call of it needs typesugar,
              which passes `GraphLike`, `Eq` and `Hash`
  = help: export a function for the types that you mean: `(g: Graph) => algorithms.topoSort(g)`
```

Fine are instances (`Point.Eq`), typeclasses, and `@extension` functions, which are called as functions. An `Option<A>` as a parameter is fine too, because there is nothing to call on it.

Parameters and types are found by their declarations, so another name changes nothing. Macros are found as in any file that imports them: from the packages that typesugar has loaded. An entry that passes on from a package that isn't approved gets that error, as any file does.

**What it can't see:**

- What is behind an `any`, an `unknown` or a `Function` in a member or a result, as in `parse(s: string): unknown`.
- A method that a library adds to another type with `declare global`, without JavaScript for it.
- `a === b` and `a < b` for a type with an `Eq` or `Ord`. TypeScript accepts both and compares the objects themselves.
- A function from a package that was published before `Implicit<…>` (PEP-076's Wave 1). Its `.d.ts` doesn't show the parameter.

The guide lists these.

## The path `/0`

`package.json` names the entry, and the path is the library's choice. We use `/0` for ours and suggest it: `@typesugar/graph/0`. **It isn't a version.** It is the zero in "zero typesugar", and the docs say so where they first show it.

A path called `/0` works in Node 22 (`import` and `require`), TypeScript 5.9, 6.0 and 7.1 (`NodeNext`, `Node16` and `Bundler`), tsserver, ts-patch, esbuild, Vite 7 and webpack 5. An editor offers `0` after `@typesugar/graph/`.

**`@typesugar/graph/0`** has everything in the main entry that is about our own `Graph`: the type, the functions that make one, and the algorithms. `dijkstraWith` takes weights of any type in the main entry, and numbers here: `weight: (e: GraphEdge) => number`. The main entry doesn't change: `topoSort(g)` there works for every graph and needs typesugar (decided by Dean on 27 December 2026).

**Its types are right in every editor**, because they are written out in the `.d.ts`: `order` is a `string[]`. A plain editor's `unknown` (PEP-076's D1) is only seen by the author of the library.

**The package still depends on typesugar's.** `algorithms.js` imports `implicit`, so npm installs it. The user's build doesn't change.

## What this changes elsewhere

- **PEP-050** says that a library works at two levels: by its functions without typesugar (`map(option, f)`), and with method calls as well with it. That stays. A desugared file is the first level with a check, and promises more: with D2's A, `@typesugar/fp` can't have one for `Option`, though its functions work.
- **PEP-076** leaves function values out, and says "no change" for `graphs.map(nodeList)`. Both change in Wave 1 here. Its Wave 4 can ship first: its TS9018 is an error for code that then works, or stays one.

## Other languages

All of these pick the instance when the function becomes a value, from the type of the place, and write no function into your source. D1's B does the same.

| Language | With a type                                                           | Without one                                |
| -------- | --------------------------------------------------------------------- | ------------------------------------------ |
| Rust     | `let f: fn(i32) -> String = label_of;`, `[1, 2].map(label_of)`        | an error, unless a later use says the type |
| Swift    | `let f: (Int) -> String = labelOf`, `[1, 2].map(labelOf)`             | an error, "`A` could not be inferred"      |
| Scala 3  | `val f: Int => String = labelOf` takes its `given`: `a => labelOf(a)` | looks for a `given` right there            |

I ran the first two.

## Alternatives

| Alternative                                                                 | Why not                                                                                                                             |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **A check without a new import**, with plain `tsc` or in `typesugar doctor` | `tsc` can't find the fault, because the parameter can be left out. `doctor` looks at a project's set-up and isn't part of the build |
| **An option in the config** that lists the entries                          | Away from the file that makes the promise. `typesugar/required` is an import for the same reason                                    |
| **A macro**, `desugar(algorithms.topoSort)`                                 | A function says it already                                                                                                          |
| **Second signatures in the main entry**                                     | Decided against for graph: two sets of types to keep the same, and TypeScript shows both                                            |

## Plan

Each wave has its tests, docs, examples, playground and changeset.

| Wave | What                                                                                                                                                                                          | Size   | Needs                    | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | typesugar writes the function for one that is used as a value                                                                                                                                 | S to M | PEP-076's Wave 4         | Each row that works has a test in `check`, `build`, `watch` and the editor, in TypeScript and JavaScript, with either checker, and what is built runs. So have two uses that share a function (by another name, through a namespace, in places of other types, and where the call is specialized), one function for places with different results (`first<A>(a: A): A` for numbers and for strings), two files, and an instance from the enclosing function. A `check` of PEP-072's generated projects takes at most 1% more instructions |
| 2    | TS9018 for the rest, also for functions inside values, and the fix                                                                                                                            | M      | PEP-076's Wave 4         | Each row that is an error or stays as it is has a test, and so has `table as { label: F }`. The same limit for the time                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 3    | `import "typesugar/0"` and `@typesugar/core/0`, and the errors for exports. `@typesugar/graph/0`, for which graph is built with `withTypesugar({ dts: true })`. The guide for library authors | M      | Wave 2, PEP-079's Wave 2 | Each row of the table of errors has a test, passed on from a file and from a package, and so has each thing that it can't see. A project with graph installed from its packed file, and without typesugar in its build, checks and runs. It uses `order` as strings                                                                                                                                                                                                                                                                       |

**Risks**

- **Comparing types ourselves,** if Wave 2 has to. PEP-076 tried to copy TypeScript's comparison for another question and dropped it, because it kept giving other answers. The question is smaller here, but members, overloads and unions have to be paired in the same way. Where two types can't be paired, it says nothing, and the guide lists the case.
- **Speed.** Wave 1 has to find the type of each name that is used as a value, and Wave 2 looks at each place. In four of our packages, Wave 1's search took 0.3 to 1.6 seconds for every file before a check, about as long as the check. Nearly all of it is work that a check does too, so a check after it is faster. Only files that can reach a function with an instance parameter are searched, as PEP-076 does for calls. A file with such a use needs one more program.
- **Types without an end**, such as `interface T<A> { next: T<A[]> }`. The check has to stop at a depth, and say so for an export.

## Left out

- **A desugared `@typesugar/std` or `@typesugar/fp`.** Their value is the syntax.
- **Checking the built JavaScript** for a macro that was left in it. No tool of ours does that yet.

## Decisions

### D1: What happens to a function that is used as a value?

```typescript
const labels = [1, 2].map(labelOf);
```

- **A. An error, and a fix that writes `[1, 2].map((a) => labelOf(a))`** into your code. You see the function that runs. `removeEventListener` has the same trouble as with any arrow, and you can see why.
- **B. typesugar writes the function when it builds,** and reports TS9018 only where it can't. Nothing to type, and `removeEventListener` works within a file, unless the instance is one of the enclosing function. What it costs:
  - It is Wave 1 here, on top of the errors, which A and B both need. A file with such a use needs one more program.
  - `f === labelOf` is false for `const f: F = labelOf`, and nothing says so.
  - In two files you get two functions. `add` in one and `remove` in the other don't match, and nothing says so. Nor do they in a function that has the instance itself: `<A>(L: Label<A> = implicit()) => { add(labelOf); remove(labelOf) }`.
  - An editor without typesugar underlines `map(labelOf)` and `filter(labelOf)`, as it does a method that an extension adds. It shows nothing for `const f: F = labelOf`.
- **C. Only what PEP-076's Wave 4 does,** without Waves 1 and 2. `@typesugar/graph/0` works without them. But `const api: { label: F } = table` says nothing and throws, also in a desugared file that passes its check, and `map(labelOf)` keeps TypeScript's error about a number and a `Label`.

**Recommended: B.** typesugar passes something that you don't see at every call, and this is the same step for the same reason. Without it, `links.map(labelOf)` is the most common place where a function with an instance doesn't work like any other. The real trap is a listener that stays, across files or in a function that has the instance itself. A has it too, but there you see two arrows. With C, a desugared file can still throw at its user, and so can any other file.

**A desugared file needs the errors, not B.** `(g: Graph) => algorithms.topoSort(g)` is shorter than writing out the type of `algorithms.topoSort`. A is Waves 2 and 3, where Wave 2's fix covers more. B is all three, and Wave 1 can also come last: until then, its rows are TS9018 as in A. Going from A to B breaks no code. Going back would.

### D2: May a desugared file give its user an `@opaque` value?

```typescript
export const first = (g: Graph) => algorithms.first(g); // Option<string>
```

A user without typesugar can pass it to a function: `getOrElseStrict(option, "none")`. TypeScript also accepts `option.map(f)`, and that throws, because an `Option` is the bare value or `null`.

- **A. No, it is an error.** The author converts each such result: `toNullable(algorithms.first(g))` is a `string | null`. `@typesugar/fp` can't have a desugared entry for `Option`.
- **B. Yes, with a warning to the author.** `@typesugar/fp` could have a desugared entry. Its users see no warning, and find out about `.map()` when it throws.

**Recommended: A.** With B, a file that passes the check can still throw at its user, and the check is there to prevent that. typesugar could also write `string | null` into the `.d.ts` by itself, but then the entry has another type than its source says.
