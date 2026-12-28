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

A small library was built with `typesugar build` on PEP-076's Wave 4. A script of about 200 lines then changed the `.d.ts` of its entry, and a user without typesugar was checked with plain `tsc` (strict) against it, and run. The user tests each type exactly, and each value. It had 53 errors with the `.d.ts` as it was, and none after the change, for 32 exports.

`Option<A>` is `A | null`, `Lazy<A>` is `() => A`, `Metres` and `Percent` are `number`, `Path` is `readonly Corner[]`, and `Cont<A>` is `<B>(k: (a: A) => B) => B`.

| In the source                                                                                                                                      | In the `.d.ts`                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `first(words): Option<string>`, and an arrow without a result type                                                                                 | `string \| null`                                                                      |
| `shout(word: Option<string>)`, `each(…, f: (word: Option<string>) => void)`                                                                        | `word: string \| null`                                                                |
| `Option<string>[]`, `Promise<Option<string>>`, `Map<string, Option<string>>`, `{ first: Option<string> }`                                          | `(string \| null)[]`, `Promise<string \| null>`, …                                    |
| `Pair<Option<string>>`, `Holder<Option<string>>`, `Record<string, Option<string>>`, `Readonly<{ first: Option<string> }>`: types that only hold it | `Pair<string \| null>`, `Holder<string \| null>`                                      |
| `Option<Option<string>>`                                                                                                                           | `(string \| null) \| null`. `Some(None)` is `null` at run time                        |
| `firstOf<A>(xs: readonly A[]): Option<A>`, `limit<T extends Option<string>>(x: T): T`                                                              | `A \| null`, `T extends string \| null`                                               |
| Two overloads, for an `Option<string>` and for a list                                                                                              | `size(x: string \| null): "option"` and `size(x: readonly string[]): "list"`          |
| `Metres`, `Percent`                                                                                                                                | `number`. `halved(twice(4))` is accepted, and `halved(500)` throws the author's error |
| `Lazy<string>`, `Lazy<string>[]`, `Option<Lazy<string>>`                                                                                           | `() => string`, `(() => string)[]`, `(() => string) \| null`. Calling it works        |
| `Path`                                                                                                                                             | `readonly import("./shape.js").Corner[]`                                              |
| `lift<X>(x: X): Cont<X>`                                                                                                                           | `<B>(k: (a: X) => B) => B`                                                            |
| A class with an `Option` as a field and as a result                                                                                                | the same, with `string \| null`                                                       |
| `Either<string, number>`                                                                                                                           | the same: it isn't `@opaque`, but an ordinary union of two objects                    |

Refused, each by name (16 exports):

| Code                                                                                                                                    | Why                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `find(): Report`, with `best: Option<string>` in another file's `Report`                                                                | Another file's type                                                                       |
| `export { map } from "./lazy.js"`, `export { maybe } from "./named.js"`, `export const get = lazy.map` (published as `typeof lazy.map`) | The type is in another file                                                               |
| `export const dictionary = optionMonad`                                                                                                 | `OptionF`, the constructor, is another file's type                                        |
| `Flag<Option<string>>`, for `Flag<T> = T extends { map: unknown } ? "yes" : "no"`                                                       | `Flag<string \| null>` is `"no"`, and the function returns `"yes"`                        |
| `NonNullable<Option<string>>`, and a `Box<Option<string>>` that has a `NonNullable<T>`                                                  | It would be `string`, and the value can be `null`                                         |
| `Option<string>["map"]`, `keyof Option<string>`, a mapped type over it, `Option<string> & { tag: 1 }`                                   | They ask for the members of the interface                                                 |
| `interface More extends Option<string>`                                                                                                 | An interface can't extend `string \| null`                                                |
| `Secret`, with the tag `@opaque Hidden`, where `Hidden` isn't exported                                                                  | No name for it                                                                            |
| `Chain<A>`, with the tag `@opaque { head: A; tail: Chain<A> } \| null`                                                                  | It has no end                                                                             |
| `captured<B>(x: B): Cont<B>`                                                                                                            | The tag has a `B` of its own. Written without care it would be `<B>(k: (a: B) => B) => B` |

**`@typesugar/fp`:** the same script over the `.d.ts` of its `Option` module. All its functions can be written but `isSome`, whose result is `opt is Option<A> & { __some: true }`.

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
