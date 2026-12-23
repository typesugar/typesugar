---
"@typesugar/macros": minor
"@typesugar/transformer-core": patch
---

`= implicit()` fills each parameter with the instance for the type TypeScript gives the call. Before, the type was matched by its printed name.

- These calls are filled in now, instead of failing with TS9001 or throwing "implicit() requires the typesugar transformer" when they run: a type parameter that comes from a callback's return type, an object's property, a `Map`, a `readonly` array or the type the result is assigned to; `Show<A[]>`; a typeclass behind a namespace import (`S.Show<A>`); a call that spreads a tuple; and `import { implicit as given }`.
- A nested call gets the enclosing function's instance only for the same type. Two functions that both name their type parameter `A` used to share it, so `inner({ v: 42 })` could print a number with a `Show<string>`.
- An instance for another module's type of the same name is no longer used. The call is TS9001, or TS9009 when the instance can be derived.
- When an `@impl` tag names several types, all of them are compared. An `@impl Tagged<number, "b">` could be used where `Tagged<number, "a">` was asked for. A type that only the result fixes may be wider: `const s: string | undefined = convert(1)` uses a `Convert<number, string>`.
- An instance that a call passes through a spread (`f(...args)`) is used. A specialized `f` used to ignore it.
- A call that gives TypeScript nothing to infer the type from (`empty()` for `empty<A>(M: Monoid<A> = implicit())`) is TS9001 for `unknown`. Write `empty<A>()`.
- A function of your own called `implicit` runs as written, unless it only forwards to typesugar's.
- Two kinds of call that can't be filled are errors at the call: the parameter's type is not a typeclass applied to a type, or a spread argument of unknown length leaves two or more parameters open.
