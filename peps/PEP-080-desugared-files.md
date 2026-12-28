# PEP-080: Desugared Files

**Status:** Accepted (D1 and D2 decided by Dean, 28 December 2026); Wave 1 is built
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-050](PEP-050-shipping-typesugar-libraries.md) (shipping a library), [PEP-076](PEP-076-finding-instances.md) (finds instances, and reports lost ones), [PEP-079](PEP-079-graph-and-collections.md) (the first user)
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

Such a file can be written already, since PEP-076. **What is missing is the check that it keeps its promise.** This PEP adds two things:

1. **A function that is used as a value gets its instance, or an error.** `[1, 2].map(labelOf)` works in the end, as it does in Rust. Where typesugar can't pass the instance, it says so.
2. **`import "typesugar/0"`** makes the build fail if something that the file exports still needs typesugar where it is used.

They come in three waves: first the errors, then `typesugar/0`, and last the function that typesugar writes. Dean has decided both questions: a function used as a value works in the end (**D1**), and an `@opaque` type is written as its plain type for the user, so `Option<string>` is `string | null` (**D2**).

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

**The errors come first (Wave 1), and typesugar writes the function last (Wave 3).** Until then each such use is TS9018 too, with a fix that writes the function into your code:

```
error TS9018: `labelOf` loses its instance `L` here. A call of it would throw
  = help: write a function: `(a) => labelOf(a)`   [fix]
```

Code with that fix stays right when Wave 3 is in. Two fixes write two functions, so a listener that is removed again needs one function with a name. With Wave 3 you write this, and typesugar builds the JavaScript below it:

```typescript
function onClick(e: Event, L: Log<Event> = implicit()) { … }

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

**How.** It is PEP-076's step for calls, not a second one. In the text that TypeScript checks, `labelOf` becomes `(a) => labelOf(a)`, and the call in it is an ordinary call. TypeScript decides its types, typesugar finds its instance by the usual rules, and errors point at `labelOf`. Where the function itself says what the place is, as in `pipe(labelOf<number>, …)`, the type is written too: `(a: number) => labelOf(a)`. The fix of Wave 1 does the same. The output is the only new thing: uses that pass the same constant instances share one function at the end of the file, so `removeEventListener` gets the function that was added.

A throwaway version was built and run, without the errors. In these tables, `F` is `(a: number) => string`. The middle column is from before PEP-076's Wave 4. With it, as on `main`, a use that names the function where it is lost is TS9018 already, without a fix.

**What works with Wave 3.** With Waves 1 and 2, each of them that loses an instance is TS9018, with the fix. So is `map(labelOf)`, in place of TypeScript's TS2345.

| Code                                                                                                                                                    | On PEP-076's Wave 3                  | With Wave 3 here                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| `const f: F = labelOf`, an argument, a result, a default, `as F`, `promise.then(labelOf)`, `{ f: labelOf }` and `[labelOf]` in a place with such a type | throws                               | works                                                                    |
| `bus.addEventListener("saved", onClick)`, `async (): Promise<F> => labelOf`: a place with several types, of which one can be called                     | throws                               | works                                                                    |
| `[1, 2].map(labelOf)`, `filter`                                                                                                                         | TS2345, about a number and a `Label` | works, and the index doesn't get to the instance                         |
| `pipe(labelOf<number>, (s) => s.length)`, and `pipe(fmtNum, …)` for a `fmtNum(a: number, L = implicit())`                                               | throws                               | works                                                                    |
| An overloaded function, where the place has one signature                                                                                               | throws                               | works. For an overload without an instance, it stays the function itself |
| `export const topoSort: (g: Graph) => Order<string> = algorithms.topoSort`                                                                              | throws                               | works                                                                    |

**What stays an error**, also when Wave 3 is in. Except in the first row it is TS9018, from Wave 1 on:

| Code                                                                                                            | On PEP-076's Wave 3   | The error                                                                                                  |
| --------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `pipe(labelOf, …)`, where nothing says the `A`                                                                  | throws                | Write `labelOf<number>`: TS9018 at first, and with Wave 3 TS9001, "No instance found for `Label<unknown>`" |
| A variable that can change (also an imported one), a parameter, or an object's member: `const f: F = o.labelOf` | throws                | TS9018, with the fix `(a) => o.labelOf(a)`. It is only offered: it reads `o.labelOf` at each call          |
| A class: `const make: new (n: number) => Db = Db`                                                               | throws                | TS9018, with the help that PEP-076's Wave 4 gives                                                          |
| The function already in a value: `const table = { label: labelOf }`, then `const api: { label: F } = table`     | throws                | TS9018 where the value is used                                                                             |
| A place with overloads, a rest parameter, members or its own type parameters; a function that uses `this`       | throws                | TS9018                                                                                                     |
| A function that takes one: `const run: (f: typeof labelOf) => string = use`, where `use` takes an `F`           | `run(labelOf)` throws | TS9018                                                                                                     |

**What works today, and stays as it is:**

| Code                                                                                             | With this PEP                                                                            |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `const own = labelOf`, `{ f: labelOf } satisfies { f: F }`                                       | The same. The value keeps its own type, with the parameter, so calls of it are filled in |
| A place that has the parameter, or passes an instance: `(a: number, L: Label<number>) => string` | The same                                                                                 |

For a function that is already in a value, the error is where the value is used, and the help names the place where the function went in:

```
error TS9018: `table.label` loses its instance `L` here. A call of it would throw
  = note: It is used as `(a: number) => string`, and nothing fills it in for a call of that
  = help: Write a function where it is put in (main.ts:3): label: (a: number) => labelOf(a)
```

**What it can't see:** a value that goes to `any`, `unknown`, `object` or `Function`, or to a type parameter. Its type says nothing any more. Nor does it report an overloaded function of which only some overloads have an instance, as the place may call one of the others. The guide on typeclasses lists the rarer cases, such as what `yield*` gives on. In a file or function with `"use no typesugar"` it reports nothing, and TypeScript's own errors stay.

**Which function you have.** It isn't `labelOf` itself: `Set<unknown>.has(labelOf)` is false for one that was added as an `F`. Two uses in one file share a function if they call the same function, with as many arguments, and pass the same constants, also constants that are made from others (`labelArray(labelNumber)`). Another name for it (`import { labelOf as show }`) or another type of the place (a `MouseEvent` in one, an `Event` in the other) makes no difference. They don't share one:

- **In two files.** With `add` in one and `remove` in the other, the listener stays, without an error. Give it a name once, and import that: `export const onClick: Listener = handler`.
- **For an instance of the enclosing function**: its own parameter, as in `<A>(xs: A[], L: Label<A> = implicit()) => xs.map(labelOf)`, or a constant in it. The function is written in that place, and is a new one for each use and each run, as `(a) => labelOf(a, L)` is.

**How a loss is found** where nothing is written: typesugar compares the type of the value with that of its place, as far as they have functions. TypeScript still says whether one fits the other. The comparison goes into members, elements, results, parameters and type arguments. It stops where a type is inside itself for the third time (`interface T<A> { next: T<A[]> }`, not a `Box<Box<Box<F>>>`), and after 500 pairs of types for one value: two classes with 20 generic methods each have no end otherwise. We first thought of a text for TypeScript in which the parameter is required, so that it finds the loss itself. We didn't build that. It needs one more program and a second check of each file that uses such a function. Every call has to be filled in in it, and published `.d.ts` files have to be changed for it. It also misses `as F`, and refuses `satisfies` and a place with `L?: Implicit<…>`, which are right.

**The speed.** On the generated projects of PEP-072 (16 and 60 files), a `check` with Wave 1 takes 0.99 to 1.01 times the instructions that it took before, with TypeScript 6's checker or 7.1's. Most values cost little: their place says no type, or they are only data. Which functions take an instance is asked only for files that can have one, so a library's `.d.ts` isn't read for `catch(console.error)`.

## `import "typesugar/0"`

It is the counterpart of `import "typesugar/required"`, and does the same and more, so a file has one or the other:

| Import                         | The file needs typesugar to be built | What it exports needs typesugar                     |
| ------------------------------ | ------------------------------------ | --------------------------------------------------- |
| `import "typesugar/required";` | Yes                                  | Maybe                                               |
| `import "typesugar/0";`        | Yes                                  | No. The library's own build fails if something does |

Without typesugar, the bundler or Node can't find either import. TS9705, the warning about a file that has no such import, accepts both.

Packages that don't depend on `typesugar`, such as graph, have `@typesugar/core/0`, as they have `@typesugar/core/required`. `typesugar build` takes the import out of the JavaScript and the `.d.ts`.

**Publish the `.d.ts` that typesugar writes:** by `typesugar build`, or by tsup with `withTypesugar({ dts: true })`. TypeScript alone doesn't know the instances, or the plain types below. tsup with only our plugin, as std is built today, wrote `order: unknown[]` for a function like `topoSort`, without an error. ts-patch does so too, and leaves the import in.

**The rule for an export:** nothing that TypeScript accepts on it may fail for want of typesugar. typesugar looks at the type of each export, and at what a user gets from it: members, results, and what a callback is called with. What is only passed on counts too (`export … from`), from a file or a package.

| An error                                                                                                   | Without typesugar                 | What to write                                   |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------- |
| An instance parameter, on a function, method or constructor                                                | A call throws                     | `(g: Graph) => algorithms.topoSort(g)`          |
| A value of an `@opaque` type, where its plain type can't be written, or wouldn't be true (the table below) | `x.map()` is accepted, and throws | A function, or a type, that is written out here |
| A macro: `comptime()`, a tagged template, a decorator, a label                                             | Throws, or does nothing           | Leave it out: only typesugar's users can use it |
| `any` or `Function` as the type of the export itself                                                       | Not known                         | Its type                                        |

```
error TS90xx: `topoSort` is exported from a desugared file, but a call of it needs typesugar,
              which passes `GraphLike`, `Eq` and `Hash`
  = help: export a function for the types that you mean: `(g: Graph) => algorithms.topoSort(g)`
```

Fine are instances such as `Point.Eq` (but not one whose type has an `@opaque` type in it without its `A`, below), typeclasses, and `@extension` functions, which are called as functions.

Parameters and types are found by their declarations, so another name changes nothing. Macros are found as in any file that imports them: from the packages that typesugar has loaded. An entry that passes on from a package that isn't approved gets that error, as any file does.

**What it can't see:**

- What is behind an `any`, an `unknown` or a `Function` in a member or a result, as in `parse(s: string): unknown`.
- A method that a library adds to another type with `declare global`, without JavaScript for it.
- `a === b` and `a < b` for a type with an `Eq` or `Ord`. TypeScript accepts both and compares the objects themselves.
- A function from a package that was published before `Implicit<…>` (PEP-076's Wave 1). Its `.d.ts` doesn't show the parameter.

The guide lists these.

### An `@opaque` type is written as its plain type

An `@opaque` type has methods that only typesugar can call. Its tag says what the value is at run time: `@opaque A | null` for an `Option<A>`. In the `.d.ts` of a desugared file, typesugar writes that type in its place (**D2**):

```typescript
export const first = (g: Graph) => algorithms.first(g); // Option<string>
```

```typescript
export declare const first: (g: Graph) => string | null;
```

The JavaScript doesn't change, because the value is a `string` or `null` already. It works by the declaration and its tag, so your own `@opaque` type is treated as `Option` is. Parameters change too, and so do types inside others: arrays, promises, functions, objects, type arguments, overloads and types that TypeScript inferred. An `Option<Option<A>>` becomes `A | null`, as `Some(None)` is `null`. An `@opaque () => A` becomes a function that the user calls.

**TypeScript works out the plain type,** as it does wherever typesugar asks what a tag means. It writes the result with the imports that the file needs.

**The library needs `strictNullChecks`.** Without it, TypeScript makes a `string` of `string | null`. A desugared file in such a project is an error.

**Then typesugar compares the type of each export before and after,** as TypeScript sees them. They have to be the same, but for each `@opaque` type, which has to be its plain type. Any other difference is an error, and so is an `@opaque` type that a user can still reach. Looking for untrue types by their form instead isn't enough: that missed 19 of the exports that were tried.

A comparison can't see what is only decided at the call: a type that TypeScript works out only when `T` is known (`T[K]`, `T extends …`, a mapped type), and which overload is picked. Those have rules of their own. These are the cases that we know:

| Code                                                                                                                                                                                                                                | Why it is an error                                                                                                                                                                    | What to write                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `find(): Report`, where another file's `Report` has an `Option` in it                                                                                                                                                               | Other files use that declaration too, so it stays as it is                                                                                                                            | The type itself: `{ readonly best: Option<string> }`                                                 |
| `Monad<OptionF>`                                                                                                                                                                                                                    | The same, for `OptionF`                                                                                                                                                               | A function for each thing that a user needs                                                          |
| `export { map } from "./option.js"`, `export type { Option }`, `export * as option from …`, `export const get = option.get`, a class that extends a constant of another file                                                        | The same                                                                                                                                                                              | A function, a type (`export type Word = Option<string>`) or a class of this file                     |
| A type that asks what it is given: `NonNullable<Option<string>>`, `keyof`, `T extends { map: … } ? …`, `Required`. Also with a name between, as in `type W = Option<string>`                                                        | The answer changes with the type. `NonNullable<string \| null>` is a `string`, and the value can still be `null`                                                                      | The type that the value has                                                                          |
| A conditional type, `T[K]`, `keyof` or a mapped type over a type parameter, with an `@opaque` type anywhere in it: `far<K extends keyof Table>(k: K): Table[K]`. Also a constraint or a default: `<T extends Option<string>>(x: T)` | Its answer is only known at the call, and can differ for the plain type. It is always an error, also where it wouldn't differ. An `Option<A>` as such is fine: it becomes `A \| null` | The types that you mean: `(k: "best"): Option<string>`, `(x: Option<string>)`                        |
| An overload that would now take what a later one is for: `size(x: Option<A>): "option"`, then `size(x: readonly A[]): "list"`                                                                                                       | `A \| null` takes a list too, so `size([1, 2])` would be `"option"`                                                                                                                   | Two functions                                                                                        |
| A guard: `isPercent(n: unknown): n is Percent`                                                                                                                                                                                      | It would be `n is number`. For 500, which isn't a `Percent`, it is false, and TypeScript would then think that it isn't a number. It is always an error, also where it would be right | `boolean` as the result, or `asserts n is Percent`                                                   |
| `Option<A> & { tag: 1 }`, `interface X extends Option<A>`                                                                                                                                                                           | A plain type may not allow it, or lose a part by it                                                                                                                                   | The type that the value has                                                                          |
| A tag with a type that its file doesn't export, or that refers to itself.                                                                                                                                                           | It has no name in the entry, or no end                                                                                                                                                | Export that type. Or a function that takes the value apart                                           |
| A tag whose type only the tag imports, in a package that was published before Wave 2                                                                                                                                                | TypeScript left that import out of the `.d.ts`, so the tag names nothing                                                                                                              | Publish that package again with a newer typesugar. Until then, a function that takes the value apart |

```
error TS90xx: `find` gives its user an `Option<string>`, whose methods need typesugar
  = note: it is `best` in `Report`, which another file declares, so it can't be written as `string | null`
  = help: write the type here: `{ readonly best: Option<string> }`

error TS90xx: `present` would be a `string` for its user, but its value is a `string | null`
  = note: `NonNullable<Option<string>>` gives another answer for `string | null`
  = help: write the type that the value has: `Option<string>`
```

**The main entry can't pass on what a desugared file exports.** Its users would get the plain types, where the library was compiled with the others. So it is an error if the `.d.ts` of another file refers to a desugared one. What both need goes in a third file. A test can import it: its exports don't refer to it. There you see the types of the source, so test the built entry too, as a user does. Desugared files can import from each other, and are compared together.

`typesugar check` reports the same as `build`. For that it makes the `.d.ts` of the desugared files, and of the files that import from one, in memory.

**What it costs:**

- **The entry has another type than its source says.** Hovering over `first` in the user's editor shows `string | null`, and so does the `.d.ts`. A user with typesugar can't call `.map()` on it either: the main entry is for them.
- **Your own types become interchangeable.** If `Metres` and `Percent` are both `@opaque number`, a user of the entry can pass one for the other, and any other number. A check in the constructor doesn't run for it. A function that needs it has to check its argument itself.
- **It is as true as the tag.** typesugar relies on the tag everywhere, and nothing compares it with what the constructor returns.

## The path `/0`

`package.json` names the entry, and the path is the library's choice. We use `/0` for ours and suggest it: `@typesugar/graph/0`. **It isn't a version.** It is the zero in "zero typesugar", and the docs say so where they first show it.

A path called `/0` works in Node 22 (`import` and `require`), TypeScript 5.9, 6.0 and 7.1 (`NodeNext`, `Node16` and `Bundler`), tsserver, ts-patch, esbuild, Vite 7 and webpack 5. An editor offers `0` after `@typesugar/graph/`.

**`@typesugar/graph/0`** has everything in the main entry that is about our own `Graph`: the type, the functions that make one, and the algorithms. `dijkstraWith` takes weights of any type in the main entry, and numbers here: `weight: (e: GraphEdge) => number`. The main entry doesn't change: `topoSort(g)` there works for every graph and needs typesugar (decided by Dean on 27 December 2026).

**Its types are right in every editor**, because they are written out in the `.d.ts`: `order` is a `string[]`. A plain editor's `unknown` (PEP-076's D1) is only seen by the author of the library.

**The package still depends on typesugar's.** `algorithms.js` imports `implicit`, so npm installs it. The user's build doesn't change.

## What this changes elsewhere

- **PEP-050** says that a library works at two levels: by its functions without typesugar (`map(option, f)`), and with method calls as well with it. That stays. A desugared file is the first level with a check, and with plain types: `map(option, f)` takes an `Option` there, and the entry has a `string | null`.
- **PEP-076** leaves function values out, and says "no change" for `graphs.map(nodeList)`. That is an error with a fix in Wave 1 here, and works in Wave 3. Its Wave 4 reports TS9018 where the function is named, and Wave 1 here adds the rest.

## Other languages

All of these pick the instance when the function becomes a value, from the type of the place, and write no function into your source. So does Wave 3 here.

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

| Wave | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Size   | Needs                    | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | **The errors:** TS9018 for each function that loses its instance as a value, also inside another value, with the fix that writes the function                                                                                                                                                                                                                                                                                                                                                                                                                 | M      | Nothing                  | Each row of the three tables has a test, with either checker, and so has `table as { label: F }`. The fixed code of each row that works later is built and runs. A `check` of PEP-072's generated projects takes at most 1% more instructions                                                                                                                                                                                                                                                                                                                      |
| 2    | **The check:** `import "typesugar/0"` and `@typesugar/core/0`, and the errors for exports. The plain type in place of each `@opaque` one in the `.d.ts`, and the comparison (**D2**). The error for a `.d.ts` that refers to a desugared file. `typesugar build` and tsup with `withTypesugar` keep an import that only a tag uses. `@typesugar/graph/0`, for which graph is built with `withTypesugar({ dts: true })`. The guide for library authors, which also says when `typesugar-dts-transform` is the better choice (`docs/guides/fp.md` has it today) | L      | Wave 1, PEP-079's Wave 2 | Each row of the table of errors has a test, passed on from a file and from a package, and so has each thing that it can't see. So has each row of the table for `@opaque` types, and each case on the evidence page, also those that the trial got wrong, and two desugared files that import from each other, with a user without typesugar that is checked and run, for `build`, `check` and tsup, and with either checker. A project with graph installed from its packed file, and without typesugar in its build, checks and runs. It uses `order` as strings |
| 3    | **The rewrite:** typesugar writes the function itself, in place of those errors                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | S to M | Wave 1                   | Each row that works has a test in `check`, `build`, `watch` and the editor, in TypeScript and JavaScript, with either checker, and what is built runs. The rows that stay errors are still errors. Tests too for two uses that share a function (by another name, through a namespace, in places of other types, and where the call is specialized), for one function in places with different results (`first<A>(a: A): A` for numbers and for strings), for two files, and for an instance from the enclosing function. The same limit for the time              |

**Risks**

- **Comparing types ourselves,** as Wave 1 does. PEP-076 tried to copy TypeScript's comparison for another question and dropped it, because it kept giving other answers. The question is smaller here, but members, overloads and unions have to be paired in the same way. Where two types can't be paired, it says nothing, and the guide lists the case.
- **Speed.** Waves 1 and 3 have to find the type of each name that is used as a value, and Wave 1 looks at each place too. In four of our packages, that search took 0.3 to 1.6 seconds for every file before a check, between half as long as the check and a little longer than it. Nearly all of it is work that a check does too, so a check after it is faster. Only files that can reach a function with an instance parameter are searched, as PEP-076 does for calls. With Wave 3, a file with such a use needs one more program.
- **Types without an end**, such as `interface T<A> { next: T<A[]> }`. The check has to stop at a depth, and say so for an export. A class with `map<B>(…): Tree<B>` has an end, if its declaration is compared once. The trial of **D2** does that only for a class of another file, and refuses one of the entry itself. Wave 2 has to take the entry's own declaration before and after for the same one.
- **The comparison of Wave 2** is the hardest part of it. It isn't the one that PEP-076 dropped: it asks whether two types are the same. Whether one fits another is only asked for overloads, and TypeScript answers that. In the trial, 61 exports were written and right. Some others got a [false error](reviews/2026-12-desugared-files/README.md). A type that TypeScript takes for the same one before and after, such as `ts.Program`, needs no comparison, only the search for `@opaque` types in it. The trial took 1.4 seconds for the whole entry of `@typesugar/fp`, with starting TypeScript. It needs one more program for each package with a desugared file, and it reads more of a type than typesugar asks TypeScript 7.1 for today (`checker: "project"`). Wave 2 starts by trying that.

## Left out

- **A desugared `@typesugar/std` or `@typesugar/fp`.** Their value is the syntax. With D2, `@typesugar/fp/0` would be possible: all functions for `Option` can be written with plain types but `isSome` and `isNone`, which are guards. It would have a function for each, as a file can't pass them on, and none of the instances such as `optionMonad`. For its users an `Option` is a `string | null`, for which JavaScript has `?.` and `??`. We build it only if Dean asks for it.
- **Checking the built JavaScript** for a macro that was left in it. No tool of ours does that yet.

## Decisions

Both are made, and no other question is open for Dean.

### D1: What happens to a function that is used as a value? (decided)

```typescript
const labels = [1, 2].map(labelOf);
```

**Decided by Dean on 28 December 2026: this works in the end.** First come errors that show the fix, then the `typesugar/0` check with `@typesugar/graph/0`, and the function that typesugar writes comes last. Those are Waves 1 to 3.

**Why:** typesugar passes something that you don't see at every call, and this is the same step for the same reason. Without it, `links.map(labelOf)` is the most common place where a function with an instance doesn't work like any other. A desugared file needs the errors but not the rewrite, so that can wait. Going from an error to code that works breaks nothing. Going back would.

**What Wave 3 costs:**

- `f === labelOf` is false for `const f: F = labelOf`, and nothing says so.
- In two files you get two functions. `add` in one and `remove` in the other don't match, and nothing says so. Nor do they in a function that has the instance itself: `<A>(L: Label<A> = implicit()) => { add(labelOf); remove(labelOf) }`. A fix that you write has the same trouble, but there you see two arrows.
- An editor without typesugar underlines `map(labelOf)` and `filter(labelOf)`, as it does a method that an extension adds. It shows nothing for `const f: F = labelOf`.
- A file with such a use needs one more program.

**Not chosen:**

- **The errors for good, without the rewrite.** You see the function that runs, but have to write it each time.
- **Only what PEP-076's Wave 4 does.** `const api: { label: F } = table` would say nothing and throw, also in a desugared file that passes its check, and `map(labelOf)` would keep TypeScript's error about a number and a `Label`.

### D2: What does the user get for an `@opaque` value? (decided)

```typescript
export const first = (g: Graph) => algorithms.first(g); // Option<string>
```

TypeScript would accept `first(g).map(f)` for a user without typesugar, and that throws, because an `Option` is the bare value or `null`.

**Decided by Dean on 28 December 2026: the user gets the plain type, `string | null`,** in the same way for every `@opaque` type and without a rule for `Option`. [How it works, and what it costs](#an-opaque-type-is-written-as-its-plain-type). It was [tried](reviews/2026-12-desugared-files/README.md) before it was written down.

**Not chosen:**

- **An error for each such export,** which the author fixes with a conversion such as `toNullable(…)`. It is more work for the same result, and an own type may have no such function.
- **The value as it is, with a warning to the author.** Its users see no warning, and find out about `.map()` when it throws.
- **What `typesugar-dts-transform` does:** it turns the interface itself into `type Option<A> = A | null`, in all of a library's files. That is for libraries whose users all go without typesugar. The main entry here needs the interface.
