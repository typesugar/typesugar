---
"@typesugar/macros": minor
"@typesugar/transformer-core": patch
---

`= implicit()` fills each parameter with the instance for the type TypeScript gives the call. Before, the type was matched by its printed name.

These calls worked and are errors now, or use another instance:

- A nested call gets the enclosing function's instance only for the same type, or for a value of that type which was narrowed, awaited or read through `any`. Two functions that both name their type parameter `A` used to share it, so `inner({ v: 42 })` could print a number with a `Show<string>`. If a value read through `any` could be for two of the enclosing function's instances, the call is an error.
- An instance for another module's type of the same name is no longer used. The call is TS9001, or TS9009 when the instance can be derived.
- When an `@impl` tag names several types, all of them are compared. An `@impl Tagged<number, "b">` could be used where `Tagged<number, "a">` was asked for. An instance is also used when what it gives fits the call: `const s: string | undefined = convert(1)` and `convertOr(1, null)` use a `Convert<number, string>`. An instance that gives less than the call's type, or takes less, is TS9001.
- An instance for a type that isn't a name or a literal (`/** @impl Show<Item[]> */`), with no annotation and with members that take `any`, is TS9001. The message says to annotate it.
- A call that gives TypeScript nothing to infer the type from (`empty()` for `empty<A>(M: Monoid<A> = implicit())`) is TS9001 for `unknown`. Write `empty<A>()`.
- A function or method of your own called `implicit` runs as written, unless it only forwards to typesugar's. One that calls typesugar's and does more is an error at the call. One declared in a `.d.ts` file, where its code can't be seen, is a warning.
- Two kinds of call that can't be filled are errors at the call: the parameter's type is not a typeclass applied to a type, or a spread of unknown length, or of a call's result (`f(...args())`), leaves two or more parameters open.

These calls are filled in now, instead of failing with TS9001 or throwing "implicit() requires the typesugar transformer" when they run:

- A type parameter that comes from a callback's return type, an object's property, a `Map`, a `readonly` array or the type the result is assigned to; `Show<A[]>`; a typeclass behind a namespace import (`S.Show<A>`); and a call that spreads a tuple.
- `import { implicit as given }`, and a re-export under another name.
- An instance that a call passes through a spread (`f(...args)`) is used. A specialized `f` used to ignore it.
