---
"@typesugar/macros": minor
"@typesugar/transformer-core": patch
---

`= implicit()` fills each parameter with the instance for the type TypeScript gives the call. Before, the type was matched by its printed name.

These calls worked and are errors now, or use another instance:

- A nested call gets the enclosing function's instance only for the same type, for a value of that type which was narrowed or awaited, or for a value that has none in it (`[]`, `null`). Two functions that both name their type parameter `A` used to share it, so `inner({ v: 42 })` could print a number with a `Show<string>`.
- A value of type `any` inside another (`inner({ v: x })`, a list) gets the enclosing function's instance with a warning now: nothing says that it is of that type. It is an error when an instance for `any` is in scope as well, or when two of the function's instances could be meant. Passed by itself (`show(JSON.parse(text))`), it still gets an instance for `any`, or is TS9001. A name in a `match` pattern is an `any` too, whatever it stands for.
- An instance for another module's type of the same name but another shape is no longer used. The call is TS9001, or TS9009 when the instance can be derived.
- When an `@impl` tag names several types, all of them are compared. An `@impl Tagged<number, "b">` could be used where `Tagged<number, "a">` was asked for. An instance is also used when what it gives fits the call: `const s: string | undefined = convert(1)` and `convertOr(1, null)` use a `Convert<number, string>`. An instance that gives less than the call's type, or takes less, is TS9001. One that does both (`Codec<number, string>` with `encode` and `decode`) serves only for the same type, or where the result goes to a wider one, so `encodeOr(1, null)` is TS9001 when `null` is all there is to infer the type from. TypeScript widens a literal in an argument, so `put(1, { kind: "x" })` asks for a `Sink<number, { kind: string }>`: write `{ kind: "x" } as const`, or give the value a type, to use a `Sink<number, { kind: "x" | "y" }>`.
- A type parameter with a default counts: an `@impl Res<number>` of `Res<A, E = Error>` is for `Error`, and is no longer used for a `Res<number, string>`. An instance annotated with an alias (`const c: ShowList<boolean>` for `type ShowList<A> = Show<A[]>`) is for `boolean[]`, not `boolean`.
- An instance for a type that isn't a name or a literal (`/** @impl Show<Item[]> */`), with no annotation, is TS9001 when its members have another type there (`any`, `unknown`, `readonly Item[]`) or don't use it. The message says to annotate it.
- A call that gives TypeScript nothing to infer the type from (`empty()` for `empty<A>(M: Monoid<A> = implicit())`) is TS9001 for `unknown`. Write `empty<A>()`.
- A function or method of your own called `implicit` runs as written, unless it only forwards to typesugar's. A default that calls typesugar's and does more (`cfg.show ?? implicit()`) is an error at a call that leaves it out, even if it would find another value first. So is a default that is part of a destructured parameter (`{ S = implicit() }`) when the argument doesn't have it, and one that only the implementation of an overloaded function has. An argument that may not have it (an optional property), or an `implicit` declared in a `.d.ts` file, where its code can't be seen, is a warning.
- `undefined` passed for an implicit parameter (`f(1, undefined)`) is an error, and a value that may be `undefined` is a warning: the default runs then, which throws.
- Two kinds of call that can't be filled are errors at the call: the parameter's type is not a typeclass applied to a type, or a spread of unknown length, or of a call's result or a getter (`f(...args())`), leaves two or more parameters open.

These calls are filled in now, instead of failing with TS9001 or throwing "implicit() requires the typesugar transformer" when they run. An instance for a type with fewer fields isn't used for them (`Eq<{ n: number }[]>` for a list of `{ n: number; by?: string }`): the TS9001 names it.

- A name that a `let:` block binds, when what it is bound to says its type: an `A[]`, a `Promise<A>` or another type with one type argument. It gets the enclosing function's instance for that type. A `Result<A, E>` or a fallback (`b << x ?? y`) doesn't say it.
- A type parameter that comes from a callback's return type, an object's property, a `Map`, a `readonly` array or the type the result is assigned to; `Show<A[]>`; a typeclass behind a namespace import (`S.Show<A>`); and a call that spreads a tuple.
- `import { implicit as given }`, a re-export under another name, and an object's property or a static method that stands for it (`given.get()`).
- An instance that a call passes through a spread (`f(...args)`) is used. A specialized `f` used to ignore it.
- A call in a `let:` block to a function with a parameter such as `o: { v: A }`. It gets the instance as an argument. Before, it could go through a specialized copy of the function, for which TypeScript reported TS7006.
