# What was tried for PEP-080 (27 December 2026)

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
