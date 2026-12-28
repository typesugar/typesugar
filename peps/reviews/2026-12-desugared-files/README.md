# What was tried for PEP-080 (27 and 28 December 2026)

With PEP-076's Wave 3 (#356) and TypeScript 6.0.3, unless it says otherwise.

## A desugared file works on Wave 3

`algorithms.ts` has a function for every graph, with an instance that decides its types and one that depends on them:

```typescript
/** @typeclass */
export interface GraphLike<G, N> { nodes(g: G): N[]; after(g: G, n: N): N[] }
export interface Graph { readonly to: Readonly<Record<string, string[]>> }
/** @impl */
export const graphLike: GraphLike<Graph, string> = { … };
export function loops<G, N>(g: G, GL: Implicit<GraphLike<G, N>> = implicit(), E: Implicit<Eq<N>> = implicit()): N[] { … }
```

`0.ts`, and what `typesugar build` writes for it:

```typescript
export const loops = (g: Graph) => algorithms.loops(g);
export function count(g: Graph) {
  return algorithms.loops(g).length;
}
```

```javascript
export const loops = (g) => algorithms.loops(g, graphLike, eqString);
export function count(g) {
  return algorithms.loops(g, graphLike, eqString).length;
}
```

```typescript
export declare const loops: (g: Graph) => string[];
export declare function count(g: Graph): number;
```

Plain Node loads and runs it.

The type of `order` in the `.d.ts`, for a function like `topoSort`, by who writes it:

| Build                                              | `order`     |
| -------------------------------------------------- | ----------- |
| `typesugar build`                                  | `string[]`  |
| tsup with `withTypesugar({ dts: true })`           | `string[]`  |
| tsup with our esbuild plugin only, and `dts: true` | `unknown[]` |
| `tsc`, ts-patch                                    | `unknown[]` |

## A function used as a value

`labelOf<A>(a: A, L: Label<A> = implicit()): string`, and `F` is `(a: number) => string`. `check` says nothing about the lines that throw.

| Code                                                                                                                                   | When it is called |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `const f: F = labelOf`, an argument, a result, a property, an assignment, the default of a parameter, `labelOf as F`, `F \| undefined` | throws            |
| `const t: { label: F } = table`, `const fs: F[] = list`, where `table` and `list` have `labelOf` in them                               | throws            |
| `const f: (...args: any[]) => string = labelOf`, `const u: unknown = labelOf`                                                          | throws            |
| `const own = labelOf`, `{ f: labelOf } satisfies { f: F }`                                                                             | works             |
| `[1, 2].map(labelOf)`                                                                                                                  | TS2345            |

These were run on Wave 4 (TS9018 where the function is named), with `Labeller` for the type of `labelOf<number>`:

| Code                                                                                  | When it is called | Wave 4 says |
| ------------------------------------------------------------------------------------- | ----------------- | ----------- |
| `const run: (f: Labeller) => string = use`, where `use` takes an `F`; `run(labelOf)`  | throws            | nothing     |
| `const m: ReadonlyMap<string, F> = new Map([["x", labelOf<number>]])`                 | throws            | nothing     |
| `const g: (a: number, L: Label<number>) => string = labelOf`, and the same in a value | works             | nothing     |
| `wrap(labelOf<number>)`, with `wrap<T extends (...a: any[]) => any>(f: T): T`         | works             | nothing     |

An instance parameter that is required, in a small stand-in without typesugar:

| TypeScript refuses                                                                                                                                       | TypeScript accepts                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A loss: `F`, an argument, `map(labelOf)`, `pipe`, `table`, `[labelOf]`, `() => labelOf`, a `Map`, a `Record`, and `run`, whose parameter is a `Labeller` | A loss: `(...args: any[]) => string`, `labelOf as F`, `table as { label: F }`                          |
| Safe: `satisfies`, a place with `L?: Implicit<…>`                                                                                                        | Safe: `const own = labelOf`, an overload without an instance, a place that passes the instance, `wrap` |

`export const applied = labelOf<number>` is published as `(a: number, L?: Implicit<Label<number>>) => string`.

## The function written by typesugar (Wave 3)

A throwaway build on Wave 3: `labelOf` as a value becomes `((a) => labelOf(a))` in the text that is checked, and the output shares equal ones. About 260 lines, and small changes where calls are written. Each row was checked, built and run, and compared with the function written by hand.

| Works                                    | Code                                                                                                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One place                                | `const f: F`, `F \| undefined`, an argument, a result, `(): F => labelOf`, `as F`, an assignment, the default of a parameter, `labelOf<number>`                                        |
| Arrays and promises                      | `[1, 2].map(labelOf)`, `.map(labelOf).map(labelOf)`, a type guard in `filter`, `promise.then(labelOf)`                                                                                 |
| Inside a value                           | an object, an array, `{ labelOf }`, a `Record`, `new Map<string, F>([["x", labelOf]])`, `c ? labelOf : g`, `g ?? labelOf`                                                              |
| Inference                                | `pipe(labelOf<number>, g)`, `pipe(fmtNum, g)` for a `fmtNum(a: number, L = implicit())`, `pipe(f, labelOf)`, `flow(1, labelOf, g)`, `apply(labelOf, 1)`, with the right types after it |
| An optional parameter                    | `pad(a, width = 2, L = implicit())` as `F` is `pad(a, undefined, labelNumber)`. In `map` the index goes to `width`, as in JavaScript                                                   |
| A place with one type that can be called | `bus.addEventListener("saved", onClick)`, `async (): Promise<F> => labelOf`                                                                                                            |
| Overloads                                | as `F` and in `map`. Where the overload without an instance fits, it stays the function itself                                                                                         |
| An instance made of others               | `labelArray(labelNumber)`: one shared function too                                                                                                                                     |
| The desugared entry                      | `export const topoSort: (g: Graph) => Order<string> = algorithms.topoSort`                                                                                                             |
| Tools                                    | `check`, `build` and a clean `.d.ts`; a JavaScript file (also `pipe(fmtNum, g)`); our editor plugin: hover, go to definition, references, and errors at `labelOf`                      |

| Doesn't get a function                                                                                                        | What it needs                                               |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| A function already in a value: `table`, a `Map` that was made first                                                           | TS9018                                                      |
| A place with overloads, a rest parameter, members or its own type parameters, or a union of functions; a function with `this` | TS9018                                                      |
| `pipe(labelOf, …)` and `memo(labelOf)`, where nothing says the type                                                           | TS9001 for `Label<unknown>` in the trial: `labelOf<number>` |
| A variable that can change, a parameter, an object's member (`o.labelOf`), a class                                            | TS9018. Wave 4 of PEP-076 says what to write                |

**Which function it is**, run: `add` and `remove` of a listener leave 0, and 1 with an arrow at each of them. `a === b` for two uses in a file. So it is for `labelOf` and `import { labelOf as again }`, and for a place that takes an `Ev1` and one that takes an `Ev2`: `add(onClick)` and `del(onClick)` leave nothing. In two files, `f === g` is false. `Set<unknown>.has(labelOf)` is false after `Set<F>.add(labelOf)`. In place, and new for each run: where the enclosing function has the instance as a parameter, or where the type is only known inside a function.

**A plain editor** underlines only the places that pass more than the function takes: `map` and `filter`.

**Faults of the trial**, for Wave 3:

- TS9001 comes with a TS2345 where the instance is missing.
- `check --check=expanded` says "Parameter 'a' implicitly has an 'any' type" for a JavaScript file.
- Two uses weren't the same function where typesugar had specialized the call in one: `labelOf` beside `lib.labelOf` (`import * as lib`), or a function of the file itself.
- A shared function for places with different results, `first<A>(a: A): A` for numbers and for strings, takes and gives `string | number`. It runs, but `check --check=expanded` has two false TS2322.
- An imported `let` is read when it is called. JavaScript reads it where it is used.

**Time** to look for such uses in every file of a package, with no file left out:

| Package     | Files | Before a check | The check | After a check |
| ----------- | ----- | -------------- | --------- | ------------- |
| collections | 6     | 258 ms         | 216 ms    | 6 ms          |
| fp          | 64    | 1,611 ms       | 1,941 ms  | 144 ms        |
| std         | 65    | 1,043 ms       | 1,904 ms  | 125 ms        |
| effect      | 24    | 460 ms         | 646 ms    | 35 ms         |

One run each. None of the four has such a use.

## An `@opaque` type written as its plain type (D2)

A small library was built with `typesugar build` on PEP-076's Wave 4. A script of about 200 lines then changed the `.d.ts` of its entries: TypeScript worked out the type of each tag, the script wrote it, and it compared the type of each export before and after. A user without typesugar was checked with plain `tsc` (strict) and run. It tests nearly every type exactly, and the values. It had 81 errors with the `.d.ts` as it was, and none after the change, for 61 exports in two entries.

`Option<A>` is `A | null`, `Lazy<A>` is `() => A`, `Und<A>` is `A | undefined`, `Metres` and `Percent` are `number`, `Path` is `readonly Corner[]`, and `Cont<A>` is `<B>(k: (a: A) => B) => B`.

| In the source                                                                                                                                      | In the `.d.ts`                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `first(words): Option<string>`, and an arrow without a result type                                                                                 | `string \| null`                                                                      |
| `shout(word: Option<string>)`, `each(…, f: (word: Option<string>) => void)`                                                                        | `word: string \| null`                                                                |
| `Option<string>[]`, `Promise<Option<string>>`, `Map<string, Option<string>>`, `{ first: Option<string> }`, tuples, an index signature              | `(string \| null)[]`, `Promise<string \| null>`, …                                    |
| `Pair<Option<string>>`, `Holder<Option<string>>`, `Record<string, Option<string>>`, `Readonly<{ first: Option<string> }>`: types that only hold it | `Pair<string \| null>`, `Holder<string \| null>`, …                                   |
| `Option<Option<string>>`                                                                                                                           | `string \| null`. `Some(None)` is `null` at run time                                  |
| `firstOf<A>(xs: readonly A[]): Option<A>`                                                                                                          | `A \| null`                                                                           |
| Two overloads, for an `Option<string>` and for a list                                                                                              | `size(x: string \| null): "option"` and `size(x: readonly string[]): "list"`          |
| `Metres`, `Percent`                                                                                                                                | `number`. `halved(twice(4))` is accepted, and `halved(500)` throws the author's error |
| `Lazy<string>`, `Lazy<string>[]`, `Option<Lazy<string>>`                                                                                           | `() => string`, `(() => string)[]`, `(() => string) \| null`. Calling it works        |
| `Path`                                                                                                                                             | `readonly import("./shape.js").Corner[]`                                              |
| `captured<B>(x: B): Cont<B>`, where the tag has a `B` of its own                                                                                   | `<B_1>(k: (a: B) => B_1) => B_1`                                                      |
| A tag that is a conditional type, a mapped type, a template, or another `@opaque` type; one with a default for its type parameter                  | What TypeScript makes of it: `"text" \| "other"`, `readonly { readonly v: string }[]` |
| A class, abstract too, with an `Option` in a field, an accessor, a static method and a constructor; a namespace; an enum in an `Option`            | the same, with `string \| null`                                                       |
| `must(x: unknown): asserts x is Option<string>`                                                                                                    | `asserts x is string \| null`                                                         |
| `Either<string, number>`                                                                                                                           | the same: it isn't `@opaque`, but an ordinary union of two objects                    |

Refused, each by name: 38 exports. A constraint is always refused, also where the plain type would be true, as in `limit<T extends Option<string>>(x: T): T`. So is a guard, although `isNone` would be right.

| Code                                                                                                                                                                                                                                                                                       | What the comparison says                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `find(): Report`, with `best: Option<string>` in another file's `Report`                                                                                                                                                                                                                   | `find().best`: `Option` is still there               |
| `export { map } from "./lazy.js"`, `export * as everything from "./lazy.js"`, `export { lazy }` and `export const l2 = lazy` for a namespace, `export const get = lazy.map`                                                                                                                | `Lazy` is still there                                |
| `class D extends BaseCtor`, with `const BaseCtor: new () => { best: Und<string> }`                                                                                                                                                                                                         | `D.best`: `Und` is still there                       |
| `export const dictionary = optionMonad`                                                                                                                                                                                                                                                    | `Option` is still there, by `OptionF`                |
| `NonNullable<…>` of an `Option<string>`; of `W`, for `type W = Option<string>`; of `R["best"]` for an interface `R` with a `best: Option<string>`, `this["best"]` and `ReturnType<typeof first>`; through two aliases of another file; in a type of another file that uses the entry's `W` | `string \| null` became `string`                     |
| `Required<{ a?: Und<string> }>`, with the tag `@opaque A \| undefined`                                                                                                                                                                                                                     | `string \| undefined` became `string`                |
| `Flag<Option<string>>` and `W extends { map: unknown } ? "yes" : "no"`                                                                                                                                                                                                                     | `"yes"` became `"no"`                                |
| `Option<string>["map"]`, `keyof Option<string>`, a mapped type over it, `Option<string> & { tag: 1 }`, `interface More extends Option<string>`                                                                                                                                             | became `any`, `never`, …, or `Option` is still there |
| `<T extends Option<string>>`, `<T = Option<string>>`                                                                                                                                                                                                                                       | The constraint or the default                        |
| `n is Percent`, `x is Option<string>`. After `if (!isPercent(x))`, a number `x` would be `never`                                                                                                                                                                                           | A guard                                              |
| A tag with a type that isn't exported, or that the `.d.ts` doesn't import                                                                                                                                                                                                                  | TypeScript finds no such name                        |
| `Chain<A>`, with the tag `@opaque { head: A; tail: Chain<A> } \| null`                                                                                                                                                                                                                     | It refers to itself                                  |

**What the trial gets wrong,** found by a review. Wave 2 has a test for each:

| Code                                                                                                                                                                                          | What the trial does                                                 | What it has to do              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------ |
| `far<K extends keyof Table>(k: K): Table[K]`, `optioned<T extends object>(x: T): Optioned<T>` and `wrap<T>(x: T): Wrap<T>`, with an `Option` in another file's `Table`, `Optioned` and `Wrap` | Writes them. `.map()` is accepted, and throws                       | An error                       |
| `sure<K extends keyof R>(k: K): NonNullable<R[K]>`, and two conditional types over a type parameter                                                                                           | Writes them. The type says `string`, and the value is `null`        | An error                       |
| `size<A>(x: Option<A>): "option"`, then `size<A>(x: readonly A[]): "list"`                                                                                                                    | Writes them. `size([1, 2])` is typed `"option"`, and gives `"list"` | An error                       |
| `class Tree<A> { map<B>(f: (a: A) => B): Tree<B> }` in the entry itself                                                                                                                       | An error, "the type has no end"                                     | Write it                       |
| An interface with a `unique symbol` as a key; a function that takes a `ts.Program`                                                                                                            | An error, though nothing in it changed                              | Write it                       |
| `Option<string>` in a library without `strictNullChecks`                                                                                                                                      | Writes `string`                                                     | An error for the file          |
| A tag with a type that TypeScript doesn't find                                                                                                                                                | TypeScript's own error (TS2304, TS2503), which names no export      | An error that names the export |
| A `this` parameter, and the type that a setter takes                                                                                                                                          | Doesn't look at them                                                | Compare them                   |

The first trial pasted the tag's text and looked for untrue types by their form. A review found 19 exports that it got wrong without an error: those with a name between, the constraints, a guard, whole modules, and tags that mean something else where they are pasted.

**A generic type of another file** is compared once by its declaration, and again only for uses in which a type changed. Before that, `State` with `map<B>(…): State<S, B>` had no end.

**`@typesugar/fp`:** the same script over the `.d.ts` of its `Option` module can write all its functions but `isSome` and `isNone`, which are guards. For its whole main entry it took 1.4 seconds, with starting TypeScript, and named 34 places: 32 through which a user gets to an `Option`, and the two guards.

**A tag loses its import when it is published.** `/** @opaque Degrees */`, with `import type { Degrees }` for the tag only: TypeScript leaves that import out of the `.d.ts`, so the tag names nothing. That is so today, also for users with typesugar, who get a warning that TypeScript finds no type for the tag.

## The function written by hand

`(a) => labelOf(a)` in the place of `labelOf`: right in every place of the first row, and in `map`. TypeScript accepts the name in each of these, and refuses the arrow:

| Code                                                                                           | With the arrow           |
| ---------------------------------------------------------------------------------------------- | ------------------------ |
| `pipe(labelOf<number>, (s) => s.length)`, with `pipe<A, B, C>(f: (a: A) => B, g: (b: B) => C)` | TS2345: `A` is `unknown` |
| An overloaded function in a place with overloads                                               | TS2769                   |
| `{ k: 1, m: pick }`, where `pick` uses `this`                                                  | TS2684                   |
| A place that is a union of functions with different parameters                                 | TS7006                   |
| A place with members: `{ (a: number): string; displayName: string }`                           | TS2741                   |

In `wrap<F extends (...a: any[]) => any>(f: F): F` the arrow is accepted, and its parameter becomes `any`.

## The path `/0`

A package with `"exports": { "./0": { "types": "./0.d.ts", "import": "./0.js", "require": "./0.cjs" } }`.

| Tool                                                                       | Result                                        |
| -------------------------------------------------------------------------- | --------------------------------------------- |
| Node 22, `import` and `require`                                            | works                                         |
| `tsc` 5.9.3, 6.0.3 and 7.1.2, each with `NodeNext`, `Node16` and `Bundler` | works                                         |
| tsserver 5.9.3 and 6.0.3: errors, hover, completion                        | works; it offers `0` after the package's name |
| ts-patch 3.3 (`tspc`)                                                      | works                                         |
| esbuild 0.27, Vite 7.3, webpack 5.114                                      | bundled                                       |

Not tried: Jest, Bun, Deno. `moduleResolution: "node10"` doesn't read `exports`, and is an error for typesugar (TS9228).

## Rust and Swift

```rust
fn label_of<A: Label>(a: A) -> String { a.label() }
let f: fn(i32) -> String = label_of;   // works
[1, 2].map(label_of);                  // works
let own = label_of; own(3);            // works: the call says the type
let own = label_of;                    // E0283: type annotations needed
```

```swift
func labelOf<A: Label>(_ a: A) -> String { a.label() }
let f: (Int) -> String = labelOf       // works
[1, 2].map(labelOf)                    // works
let own = labelOf                      // generic parameter 'A' could not be inferred
```
