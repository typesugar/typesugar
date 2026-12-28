# PEP-076: Finding Instances, and the Types They Decide

**Status:** Implemented (Waves 1–4, December 2026)
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-073](PEP-073-generic-instances.md) (generic instances, which this builds on), [PEP-077](PEP-077-sql-connection.md) (sql), [PEP-078](PEP-078-schemas-of-other-libraries.md) (validate) and [PEP-079](PEP-079-graph-and-collections.md) (graph and collections), which build on it; [PEP-080](https://github.com/typesugar/typesugar/pull/376) (desugared files, and functions used as values); [PEP-070](PEP-070-one-form-per-feature.md) (one form per feature), [PEP-071](PEP-071-typescript-7.md) (`typesugar lsp`)
**Diagram:** [flow](PEP-076-finding-instances-flow.html) (open in a browser; click a step)
**Evidence:** [programs, prototypes and results](reviews/2026-12-finding-instances/README.md)

## Summary

We support another library by writing instances of a generic package's typeclasses for its types. Often such an instance was there and typesugar didn't use it. With this PEP, this works:

```typescript
import "typesugar/required";
import { nodeList } from "@typesugar/graph";
import { roads } from "road-library"; // its own class, Roads
import "./roads-graph.js"; // /** @impl */ const roadsGraph: GraphLike<Roads, City, Road>

const cities = nodeList(roads); // City[]
cities.map((city) => city.name);
```

Before it, `cities` was `unknown[]`, so the last line was an error, even where the instance was found. TypeScript worked out the types of a call first, and typesugar added the instance afterwards. Nothing in `nodeList(roads)` says `City`; only the instance does.

**The answer:** typesugar picks the instance first, and TypeScript checks the call with it: `nodeList(roads, roadsGraph)`. TypeScript then infers `City` itself. typesugar already did this for extension methods, where `p.same(q)` is checked as `same(p, q)`.

Four more changes let the other instances be found:

- a published function's `= implicit()` parameter is filled in;
- one instance can serve every type that meets a bound (every Zod schema), or belong to a typeclass with several types (`MapLike<Map<K, V>, K, V>`);
- `new` fills `= implicit()` in as a call does;
- when an instance exists and isn't used, the error says which and why.

## Why an instance wasn't found

Each row is a program in the evidence directory, run before this PEP: on `main` (a292f5226) and on [#332](https://github.com/typesugar/typesugar/pull/332), which built PEP-073's Wave 1. In all of them the instance exists, and calling the function with it by hand works.

### Nothing looks for it

| Code                                                                                   | What happens                                                                                          | Expected                  |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------- |
| `topoSortG(g)`, for `topoSortG(g, GL: GraphLike<…>)`: a plain parameter                | A type error in `check`. `run` doesn't check, and it fails with "Cannot read properties of undefined" | The instance is filled in |
| A **published** function with `on: Connection<C> = implicit()`                         | No message. The parameter is `undefined` when it runs                                                 | The instance is filled in |
| `new Walker(g)`, for a constructor with an `= implicit()` parameter                    | It throws: "implicit() requires the typesugar transformer"                                            | The instance is filled in |
| `graphs.map(nodeList)`: the function as a value, so `map`'s index becomes the instance | It throws "GL.nodes is not a function"; `check` reports a type error                                  | The type error. No change |

The second row is the worst: every typesugar library that takes instances has it, and nothing says so. A `.d.ts` has no default values, so `on: Connection<C> = implicit()` is published as `on?: Connection<C>`.

### It has no tag

Only a value with `/** @impl */` is used by itself (PEP-073). Our own packages left the tag out in places: all of collections, and sql's `Get` and `Meta` codecs. To a user it looked as if there is no instance.

### It is refused

| Instance                                                                 | #332                                  | Why                                                     |
| ------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------- |
| `function mapLike<K, V>(): MapLike<Map<K, V>, K, V>`                     | TS9012 on its tag                     | A generic instance could have one type only             |
| `function zodSchema<S extends ZodType>(): Schema<S, output<S>>`          | TS9012 on its tag                     | "An instance for `S` alone would fit every type"        |
| `Schema<ZodType<User>>`, for a schema that is a `ZodObject<…>`           | TS9001                                | The type is a subtype, and only the exact type counts   |
| `Schema<ZodF>`, for a type function `ZodF`                               | TS9001, "no `Schema<ZodObject<…>>`"   | From `ZodObject<…>` nothing leads back to `ZodF`        |
| `@derive(Ord)` with a field `price: Money`, and an `Ord<Money>` in scope | TS9106, "Money lacks Ord". `Eq` works | Some derives don't look in scope for a field's instance |

### It isn't in view

| Code                                                             | What happens                                |                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| The instance is in a module that only an imported module imports | TS9001, without a word about the instance   | Right: a file's imports decide what it uses. The message now names the module to import   |
| `function size<G>(g: G) { return nodeList(g).length }`           | TS9001 for `GraphLike<G, unknown, unknown>` | Right: `size` can't know the graph. The message now says to give `size` the parameter too |

### It is found, but too late

This is the one that needs a design. A **deciding instance** is one that says a type which nothing else in the call does: `City`, for `nodeList(roads)`.

| Code                                                                               | #332                                                                                          |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `const nodes = nodeList(links)`                                                    | The instance is passed, and `nodes` is `unknown[]`. `nodes.map((n) => n + 1)` is a type error |
| A second instance that depends on the first: `GL: GraphLike<G, N, E>, eq: Eq<N>`   | TS9001: No instance found for `Eq<unknown>`                                                   |
| A callback: `dijkstraWith(g, a, b, (e) => e.hours)`                                | "`e` is of type unknown"                                                                      |
| An argument of the wrong type: `has(links, "one")`, where the nodes are numbers    | "No instance found for `GraphLike<Links, string, unknown>`". It is there; `"one"` is wrong    |
| `const user: { nope: number } = parse(User, data)`                                 | No error: TypeScript takes the result's type from the annotation                              |
| `run(db, "…")`, where one database answers with a value and another with a promise | The result is `unknown`, so a missing `await` isn't seen                                      |

typesugar's order was:

1. TypeScript infers `G`, `N` and `E` from the arguments. For `nodeList(links)` that gives `G = Links`, and `unknown` for the others.
2. typesugar looks for a `GraphLike<Links, …>`, and finds `linksGraph: GraphLike<Links, number, Link>`.
3. It adds the argument to the output. The types from step 1 stay.

## Options

Three calls, each with a type that only the instance knows:

```typescript
nodeList(links); //         should be number[]
entries(new Map([["a", new Date()]])); // [string, Date][]
parse(User, data); //       { name: string; age?: number }, from a Zod schema
```

Each option was tried with TypeScript 6.0.3. A **plain editor** is one without typesugar. That includes every editor on TypeScript 7, which can't load our plugin, until PEP-071 Wave 3 brings `typesugar lsp`.

|                             | 1. The instance goes into the call first (**chosen**)                 | 2. A table of types, filled by interface merging                                                                                   | 3. The types as members of the instance                                         | 4. typesugar writes the type arguments                                         |
| --------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| An instance's author writes | The instance                                                          | The instance, and its types again in the table                                                                                     | The instance, with `& { Node?: number }` on its type                            | The instance                                                                   |
| A function's author writes  | `nodeList<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): N[]`   | `nodeList<G, N = NodeOf<G>, …>(…)`                                                                                                 | `nodeList<G, GL extends GraphLike<G>>(g: G, gl: GL = implicit()): NodeIn<GL>[]` | As in 1                                                                        |
| `nodeList(links)`           | `number[]`                                                            | `number[]`                                                                                                                         | `number[]`, once option 1 or 4 is there too                                     | Fails if the file can't name `Link`: it isn't imported, or not exported at all |
| `entries(map)`              | `[string, Date][]`                                                    | Right, if the table's row is a type function                                                                                       | `unknown[]` for a generic instance, even with the instance in the call          | `[string, Date][]`                                                             |
| `parse(User, data)`         | `{ name: string; age?: number }`                                      | Right, with a type function                                                                                                        | As for `entries`                                                                | Writes the whole `ZodObject<…>` type out                                       |
| A plain editor shows        | `unknown`. Right if the instance is passed by hand                    | The right types                                                                                                                    | `unknown`. Right if it is passed by hand                                        | `unknown`                                                                      |
| A published `.d.ts` says    | The right types                                                       | `NodeOf<…>`, which depends on the tables that its reader has                                                                       | The right types                                                                 | The right types                                                                |
| A wrong argument            | An error                                                              | **No error.** `getOr(map, 7, "x")` on a `Map<string, Date>` gives a `string`: a default counts only where nothing else is inferred | An error                                                                        | An error                                                                       |
| Two answers for one type    | The file's imports decide, as for every instance                      | The table is one for the whole program: a union of both, wherever they are imported                                                | The file's imports decide                                                       | The file's imports decide                                                      |
| Another class, same fields  | Not matched, except by a [bound](#a-bound)                            | Matched, since TypeScript compares by structure                                                                                    | Not matched                                                                     | Not matched                                                                    |
| What the engine needs       | Choose instances before the program is made; write them into the call | Nothing                                                                                                                            | As option 1                                                                     | As option 1, and to print any type as source                                   |

**Option 1 is chosen**: one declaration for each instance, the same rules as every other instance, and errors for wrong arguments. Its price is the plain editor. There the result is `unknown`, so correct code shows an error, as `p.same(q)` does today. `unknown` never passes for a right type, and `typesugar lsp` cures both.

**Option 2 has the better editor, and its types can be wrong.** It says the types in a second place that can disagree with the instance, and lets a wrong argument through. A function's author can still use such a default where the argument's own type has the answer: `parse<S, A = Output<S>>`, as PEP-078 does. That is plain TypeScript, and needs no table.

**A shape that needs no extra type** is best where it exists: [say in the parameter's type what the argument shows](#what-the-argument-shows). It covers collections, not a foreign graph.

**`Schema<F>`, with a type function, can't be rescued.** TypeScript doesn't infer `F` from a `ZodObject<…>` in any of the options. PEP-078 replaces it with `Schema<S, A>`.

Scala solves this as option 1 does: the search for an implicit fixes the type parameters that the arguments left open. Haskell's functional dependency (`class GraphLike g n | g -> n`) is a promise that there is one answer for each `g`. Our form of it is the order of a typeclass's types: the first is the one an instance is found by, and typesugar's rule for choosing among several gives one answer or an error.

## How it works

`nodeList(links)`, and the text that TypeScript checks:

```typescript
nodeList(links, linksGraph);
```

1. typesugar reads the program as you wrote it. A call takes part if it leaves out an `= implicit()` parameter whose typeclass has several types.
2. For each it picks the instance, by PEP-073's rule: best match, then nearest, else an error. The first type finds the instances. The others choose between them: if some agree with what the call says (an argument, `const n: number = convert(date)`, a type parameter's default), only those count. **If none does, that is no reason to refuse one.** It goes in, and TypeScript says what is wrong.
3. It writes the instance's name into the call, in the text that the final program is made from. If the file has no name for it, an import comes with it. That can't be done for a default export.
4. TypeScript infers and checks. The types of `const nodes = …` are right here and in every file that imports `nodes`. A call that only gets its type now (`nodeList(load())`, `const a = nodeList(g); has(h, a[0])`) is looked at in another round. Which instance a call gets is asked while it has none, because one in the call says something of its types too. A call is asked once the types of its arguments are known: `has` after `nodeList`. If no other call can still say them, the outer one goes first, as in `each(xs, (x) => pick([x], 1))`. Once nothing changes any more, each call is compared with what it would ask for now. Those that differ are asked again, until nothing changes, so the order doesn't matter. In a loop, a call can be in its own argument: `xs.push(next(xs[0]))` with `const xs = []`. What it gives itself is left out for one round, so that the other values say the type of `xs[0]`.
5. The transformer looks for the instance once more, with the types that TypeScript now has, and builds it. It fills in the other implicit parameters as before, now with the right types. **The output is the same as before.**

Positions in errors and source maps still point at your code. In that text only, `undefined` stands in for a parameter that isn't decided this way: `late(g, undefined, linksGraph)` has one for an `Eq<N>` that comes first and is found in step 5.

| The instance is                                                       | What is written                                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A constant                                                            | `linksGraph`                                                                                                 |
| Generic: `hashMapLike<K, V>(eq: Eq<K>): MapLike<HashMap<K, V>, K, V>` | `hashMapLike(undefined!)`. Only its type matters here; step 5 finds the `Eq<string>` and builds the real one |
| The enclosing function's own parameter `GL`                           | `GL`                                                                                                         |

A library or a user can write the same argument by hand, and it means the same. An `undefined` that is written for an instance is an error of its own (TS9017), as the function would run without one. It is a warning for a value that may be `undefined`.

### Errors

If an argument is of another type than the instance has, TypeScript's message can be about the wrong one of the two. For `dijkstra(links, "a", "b")`, where the nodes are numbers, it says that `"b"` isn't assignable to `"a"`. So typesugar reports it instead:

```
error TS9014: This call has `string` where `linksGraph` has `number`
  = note: linksGraph is the GraphLike<Links, number, Link> for this call
```

That is the one message for such a call: TS9001 is only for a call that no instance is there for.

**A generic instance is the one for your value, not one that TypeScript makes up.** With `setSink<A>(): Sink<Set<A>, A>` and a set of numbers, TypeScript takes `put(numbers, "text", setSink())`: it makes `A` a `string | number`. So typesugar looks at what TypeScript made. If that isn't the instance it had found, it writes the types too, `setSink<number>()`, and TypeScript refuses the call, as it does for a constant. It can't do that for a type that the file can't name (one that its module doesn't export), and in a JavaScript file: there TypeScript's own answer stands.

**Where nothing can be written, typesugar says so.** A call that still becomes one of another function after four changes, one where another variable has the instance's name, one whose instance is a default export that the file hasn't imported, and one that a macro made keep the types that TypeScript has without the instance. If one of those is `unknown` for want of it, a warning (TS9015) names the instance and says to pass it by hand. ts-patch and ts-jest check the text as you wrote it, so there it is every such call.

## Published functions: `Implicit`

A `.d.ts` has no default values, so the parameter's type says that calls fill it in:

```typescript
export declare function query<C>(c: C, sql: string, on?: Implicit<Connection<C>>): …;
```

`Implicit<T>` is exported next to `implicit`. A `T` is an `Implicit<T>`, and the reverse. typesugar finds it by its declaration, as it finds `implicit`, so a file can rename it.

- `typesugar build` and tsup with `withTypesugar({ dts: true })` write it wherever the source has `= implicit()`. The author writes nothing. (`typesugar watch` with TypeScript 6 doesn't write it.)
- What is built without the transformer, such as our own runtime packages, writes it in the source: `on: Implicit<Connection<C>> = implicit()`. A test checks our packages.
- It is also for an overload, an interface and a function type, which can't have a default either.

**Some defaults don't show in any type**, so a call from another project leaves the instance out, and the function throws when it runs. In the first two, the parameter's type is written elsewhere, and `Implicit<…>` there fixes it:

- a function that gets its type from a variable: `const f: F = (a, S = implicit()) => …`;
- an implementation whose overloads don't have the parameter;
- a default inside a pattern or an expression: `{ S = implicit() }`, `x ?? implicit()`;
- a function in a JavaScript file that is typed by JSDoc.

Each is reported where it is declared (TS9016), by the build of its own package. Two more places have a code of their own: `undefined` passed for such a parameter (TS9017), and the function used as a value of a type without it (TS9018).

**Why a type and not a tag.** A tag before the parameter, as `@impl` is one, would need no import. But TypeScript drops comments from every type that it infers: a method of an object literal, a class expression, a list of functions and what a function returns would lose theirs without a word. It keeps the type in all of them (tried with 6.0.3 and 7.1.2), and `removeComments` doesn't touch it. The price is a longer hover, and a `.d.ts` that names a typesugar package, which the library depends on already for `implicit`.

## One instance for many types

### Several types

A typeclass can be applied to several types, and a generic instance can fill them all in:

```typescript
/** @impl */
export function mapLike<K, V>(): MapLike<Map<K, V>, K, V> { … }
```

The first type is what the instance is found by, so the rules for a head apply to it: it has to be a type with a name, an array, a tuple, or a type parameter with a [bound](#a-bound). **The order of a typeclass's types therefore matters: the one that the others follow from comes first.** The others choose between instances, [as above](#how-it-works). No type can be made from one with a parameter in it, `A[]`, so typesugar can't ask whether it is a `readonly number[]`. It only rules out what surely isn't: a type without the members that the call needs. Whether the one that is left fits is TypeScript's to say, with the instance in the call. Copying TypeScript's comparison was tried in Wave 2 and dropped: after four reviews it still differed.

### A bound

```typescript
/** @impl */
export function zodSchema<S extends ZodType>(): Schema<S, output<S>> { … }
```

An instance for `S` alone fits every type that is assignable to `S`'s bound. This is Scala's `given [S <: ZodType]`.

- **A bound is needed, and has to say something.** One that every type meets (`unknown`, `{}`, `any`) is TS9012, as an `S` without a bound is.
- **It covers a type, as `Eq<string>` covers `"a"`.** So an instance for the type itself (`Schema<ZodString, string>`, or `Schema<ZodArray<T>, …>` for an array) is better, wherever it is declared. Otherwise the more specific one is, by PEP-073's rule: the one whose types the other serves too, and not the reverse. Of two bounds that is the narrower, and `<S extends UserId>` beats an `Eq<string>` for a `UserId`. TypeScript assigns each of two types to the other if they have the same members, and then the declaration decides: a class that extends the other's, or `Kind<string>` against `Kind<any>`.
- **`any` and `never` meet no bound**, as they fit no other instance in PEP-073. Nor does a `null` where `strictNullChecks` is off.
- **What TypeScript only takes for convenience doesn't count.** It assigns `string & { __id: true }` to `object`, but the value is a string, and an instance that keeps objects in a `WeakMap` would throw. It also assigns any number to an enum of numbers.
- **Nothing changes for other instances.** An instance for a class still doesn't serve its subclass by itself, because `Eq<Animal>` isn't an `Eq<Dog>` that compares a dog's own fields. An author who means more says so with a bound: `<G extends Links>(): GraphLike<G, number, Link>`. TypeScript compares a bound by structure, so that is everything with the members of `Links`; a private member or a brand narrows it.

## Which functions take instances, and where

These are the rules for our packages, and our advice for others. The [typeclass guide](../docs/guides/typeclasses.md) gives them the third:

1. **A function that works through a typeclass takes the instance as its last parameter, `= implicit()`.** Several come in the order in which they decide types: `GL: GraphLike<G, N, E>`, then `eq: Eq<N>`. The user can always pass one by hand.
2. **It comes after optional parameters.** To pass one by hand, write `undefined` for the optional ones before it. A function with rest parameters takes an array instead.
3. <a id="what-the-argument-shows"></a>**Say in a parameter's type what the argument shows.** `sum<S, A>(s: S & Iterable<A>, SQ: Seq<S, A> = implicit())` has `A` in a plain editor too, with no instance. Leave to the instance only what nothing else can say.
4. **No second form that takes the instance first or in an options object.**

PEP-077 to 079 apply them to sql, validate, graph and collections.

## Our own instances have tags

Every exported value of a package of ours that is an instance has `/** @impl */`, or a reason in `tests/untagged-instances.test.ts` why it is only passed by hand (fp's `getOptionFirstMonoid` is a second `Monoid` for `Option`). That test checks constants, functions and the members of exported namespaces, in the source and in the built packages, also for typeclasses with several types.

A second test there uses the built packages as a user does, from their `.d.ts`. It asks for the instance of every tagged constant that std, sql, effect, fp, math, validate and collections export, and for a listed type for generic instances of fp, math and sql.

## Messages

TS9001 says that no instance was found. It gets a note, with a fix where there is one, for the instance that would have fitted. Where several kinds would, the note is about one, and of two equally good ones in other files it names none:

| The instance                                                                 | The note                                                                                                                                                                                              |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Has no tag                                                                   | "`linksGraph` (main.ts:3) is a GraphLike<Links, unknown, unknown>, but has no @impl tag, so nothing uses it by itself"                                                                                |
| Is in a file of the project, or a module that an import of this file imports | "./roads-graph.js has an instance for GraphLike<Links, unknown, unknown>: import { linksGraph } from "./roads-graph.js"", with the import as a fix                                                    |
| Is of another copy of the typeclass                                          | "`linksGraph` ("links") is for the GraphLike of @typesugar/graph 0.5.0, and the GraphLike asked for is that of 0.6.0", and to install one copy                                                        |
| Is for a base class                                                          | As in PEP-073                                                                                                                                                                                         |
| Would fit if the enclosing function had it                                   | "`G` can be any type here, so only the caller can have the instance", and "Give `twice` a parameter that its callers fill in: `GL: GraphLike<G, N, E> = implicit()`, and the type parameters N and E" |
| Is in another entry of the typeclass's package                               | "@typesugar/sql/pg has an instance for Connection<Pool>: import { pgPool } from "@typesugar/sql/pg"", with the import as a fix                                                                        |

The search for these notes runs only when there is an error. TS9001 no longer advises to derive an instance of a typeclass that has no derivation, such as `Connection<Pool>`.

For an `@impl` in the middle of a sentence (`/** The nodes of a Links. @impl */`), which isn't a tag, the first note says so: "its @impl comes after other text on the line, which makes it no tag". The fix moves it to a line of its own. There is no warning for it by itself, as there is none for a misspelt tag.

## Plan

A prototype on #332 had waves 1 to 3 without their messages. It gave the right types for every row of "found, but too late" that isn't about a message ([results](reviews/2026-12-finding-instances/README.md)).

Each wave is a pull request with its tests, docs, examples, playground and changeset: [#353](https://github.com/typesugar/typesugar/pull/353), [#355](https://github.com/typesugar/typesugar/pull/355), [#356](https://github.com/typesugar/typesugar/pull/356) and [#386](https://github.com/typesugar/typesugar/pull/386), all merged on 28 December 2026.

| Wave | What                                                                               | Size | Done when                                                                                                                            |
| ---- | ---------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | `Implicit<…>`: read from a parameter's type, written by our builds. `new` fills in | M    | A function published by `typesugar build` and one built by tsup get their instance in another project                                |
| 2    | Generic instances with several types and with a bound                              | M    | `mapLike` and `zodSchema` above are found, from source and from a `.d.ts`                                                            |
| 3    | The instance goes into the call, with its error                                    | L    | Every row of "found, but too late" gives the right type or the right error, in `check`, `build`, `watch`, the plugins and the editor |
| 4    | Our own tags and both tests. The notes, and errors for defaults that no call sees  | M    | No untagged instance in any package without a reason; each row of [Messages](#messages) and each form that no call sees has a test   |

PEP-077 Wave 3 needs 1, and 2 for PGlite, whose instance is for a class and its extensions. PEP-078 Wave 2 needs 1 and 2. PEP-079 needs all of them for graphs, and 1 and 2 for collections.

### Risks

- **Speed.** Step 1 looks at every call of a function that has such a parameter, and a file with one makes a second program. Extension calls already pay for the second program. Measured in Wave 3 ([#356](https://github.com/typesugar/typesugar/pull/356)): a full `check` of the projects that PEP-072 uses takes 0.2% to 1% more instructions, and `examples/implicits` 5%. An edit in a file with 20 such calls takes 0.74 s of CPU, where it took 0.65 s.
- **Rounds.** Every round can change what a later call gets, and calls that rest on each other take a program for each step of the chain. The limit for one call is four changes, as for extension calls. A change doesn't count while fewer calls need one each time, so a long chain gets there. Several long chains in one project can still use up the four; a call can then keep the general instance without a message. The smallest case found has a chain of eight values that each rest on all before, beside two other chains.
- **A call that a macro makes** has no text to write into, so its result stays `unknown`. A macro passes the instance itself, as effect's do.

## What it changes in PEP-073

- An instance for a type parameter alone is refused there. It is allowed with a [bound](#a-bound).
- A generic instance is there for a typeclass with one type. It can have [several](#several-types); the first is its head.
- A call that asks for a `Codec<User, null>` where there is only a `Codec<User, string>` is TS9001 there. It is still an error, TypeScript's or TS9014, about the `null`. For `summon`, where the types are written, it stays TS9001.

PEP-073's text has all three.

## Left out

- **Fields of `@derive(Ord)` and `@derive(Hash)`**: PEP-073 Wave 2 has all derives look for their fields' instances, as `Eq` and `Clone` do.
- **An instance that also counts for the typeclass that its own extends** (`WeightedGraphLike` for `GraphLike`): PEP-073 Wave 5.
- **Function values** (`graphs.map(topoSort)`): the instance would have to be bound first. TypeScript accepts one where the parameter can be left out, as in `const make: (p: Pool) => Transactor = Transactor.fromPool`, and the call then throws. It is TS9018, and [PEP-080](https://github.com/typesugar/typesugar/pull/376) goes on from there.
- **Instances of requirements with several types** (`<K>(m: MapLike<…>) => …` as a requirement of a generic instance): refused with TS9012 until something needs it.

## Decisions

| #      | Question                                                         | Answer                                                                                                                                                               |
| ------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | What a plain editor shows for a type that only an instance knows | **Dean, 2026-12-27:** `unknown`, until `typesugar lsp` ([option 1](#options)). `nodeList(roads, roadsGraph)` has the right types there. Option 2's table isn't built |
