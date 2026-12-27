# PEP-076: Finding Instances, and the Types They Decide

**Status:** Draft
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-073](PEP-073-generic-instances.md) (generic instances, which this builds on), PEP-077 (sql), PEP-078 (validate) and PEP-079 (graph and collections), which wait for it; [PEP-070](PEP-070-one-form-per-feature.md) (one form per feature), [PEP-071](PEP-071-typescript-7.md) (`typesugar lsp`)
**Diagram:** [flow](PEP-076-finding-instances-flow.html) (open in a browser; click a step)
**Evidence:** [programs, prototypes and results](reviews/2026-12-finding-instances/README.md)

## Summary

We support another library by writing instances of a generic package's typeclasses for its types. Often such an instance is there and typesugar doesn't use it. After this PEP, this works:

```typescript
import "typesugar/required";
import { topoSort } from "@typesugar/graph";
import { roads } from "road-library"; // its own class, Roads
import "./roads-graph.js"; // /** @impl */ const roadsGraph: GraphLike<Roads, City, Road>

const cities = topoSort(roads); // City[]
cities.map((city) => city.name);
```

Today `cities` is `unknown[]`, so the last line is an error, even where the instance is found. TypeScript works out the types of a call first, and typesugar adds the instance afterwards. Nothing in `topoSort(roads)` says `City`; only the instance does.

**The answer:** typesugar picks the instance first, and TypeScript checks the call with it: `topoSort(roads, roadsGraph)`. TypeScript then infers `City` itself. typesugar already does this for extension methods, where `p.same(q)` is checked as `same(p, q)`.

Four more changes let the other instances be found:

- a published function's `= implicit()` parameter is filled in;
- one instance can serve every type that meets a bound (every Zod schema), or belong to a typeclass with several types (`MapLike<Map<K, V>, K, V>`);
- `new` fills `= implicit()` in as a call does;
- when an instance exists and isn't used, the error says which and why.

## Why an instance isn't found

Each row is a program in the evidence directory, run on `main` (91bbef742) and on [#332](https://github.com/typesugar/typesugar/pull/332), which builds PEP-073's Wave 1. In all of them the instance exists, and calling the function with it by hand works.

### Nothing looks for it

| Code                                                                                   | What happens                                                                                          | Expected                  |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------- |
| `topoSortG(g)`, for `topoSortG(g, GL: GraphLike<…>)`: a plain parameter                | A type error in `check`. `run` doesn't check, and it fails with "Cannot read properties of undefined" | The instance is filled in |
| A **published** function with `on: Connection<C> = implicit()`                         | No message. The parameter is `undefined` when it runs                                                 | The instance is filled in |
| `new Walker(g)`, for a constructor with an `= implicit()` parameter                    | It throws: "implicit() requires the typesugar transformer"                                            | The instance is filled in |
| `graphs.map(nodeList)`: the function as a value, so `map`'s index becomes the instance | It throws "GL.nodes is not a function"; `check` reports a type error                                  | The type error. No change |

The second row is the worst: every typesugar library that takes instances has it, and nothing says so. A `.d.ts` has no default values, so `on: Connection<C> = implicit()` is published as `on?: Connection<C>`.

### It has no tag

Only a value with `/** @impl */` is used by itself (PEP-073). Our own packages leave the tag out in places: graph's `graphLike`, all of collections, sql's `Get` and `Meta` codecs, fp's `validatedApplicative`. To a user it looks as if there is no instance.

### It is refused

| Instance                                                                 | #332                                  | Why                                                     |
| ------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------- |
| `function mapLike<K, V>(): MapLike<Map<K, V>, K, V>`                     | TS9012 on its tag                     | A generic instance could have one type only             |
| `function zodSchema<S extends ZodType>(): Schema<S, output<S>>`          | TS9012 on its tag                     | "An instance for `S` alone would fit every type"        |
| `Schema<ZodType<User>>`, for a schema that is a `ZodObject<…>`           | TS9001                                | The type is a subtype, and only the exact type counts   |
| `Schema<ZodF>`, for a type function `ZodF`                               | TS9001, "no `Schema<ZodObject<…>>`"   | From `ZodObject<…>` nothing leads back to `ZodF`        |
| `@derive(Ord)` with a field `price: Money`, and an `Ord<Money>` in scope | TS9106, "Money lacks Ord". `Eq` works | Some derives don't look in scope for a field's instance |

### It isn't in view

| Code                                                             | What happens                                |                                                                                             |
| ---------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| The instance is in a module that only an imported module imports | TS9001, without a word about the instance   | Right: a file's imports decide what it uses. The message should name the module to import   |
| `function size<G>(g: G) { return nodeList(g).length }`           | TS9001 for `GraphLike<G, unknown, unknown>` | Right: `size` can't know the graph. The message should say to give `size` the parameter too |

### It is found, but too late

This is the one that needs a design. A **deciding instance** is one that says a type which nothing else in the call does: `City`, for `topoSort(roads)`.

| Code                                                                               | #332                                                                                          |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `const nodes = nodeList(links)`                                                    | The instance is passed, and `nodes` is `unknown[]`. `nodes.map((n) => n + 1)` is a type error |
| A second instance that depends on the first: `GL: GraphLike<G, N, E>, eq: Eq<N>`   | TS9001: No instance found for `Eq<unknown>`                                                   |
| A callback: `dijkstraWith(g, a, b, (e) => e.hours)`                                | "`e` is of type unknown"                                                                      |
| An argument of the wrong type: `has(links, "one")`, where the nodes are numbers    | "No instance found for `GraphLike<Links, string, unknown>`". It is there; `"one"` is wrong    |
| `const user: { nope: number } = parse(User, data)`                                 | No error: TypeScript takes the result's type from the annotation                              |
| `run(db, "…")`, where one database answers with a value and another with a promise | The result is `unknown`, so a missing `await` isn't seen                                      |

typesugar's order today:

1. TypeScript infers `G`, `N` and `E` from the arguments. For `nodeList(links)` that gives `G = Links`, and `unknown` for the others.
2. typesugar looks for a `GraphLike<Links, …>`, and finds `linksGraph: GraphLike<Links, number, Link>`.
3. It adds the argument to the output. The types from step 1 stay.

## Options

Three calls, each with a type that only the instance knows:

```typescript
topoSort(links); //         should be number[]
entries(new Map([["a", new Date()]])); // [string, Date][]
parse(User, data); //       { name: string; age?: number }, from a Zod schema
```

Each option was tried with TypeScript 6.0.3. A **plain editor** is one without typesugar. That includes every editor on TypeScript 7, which can't load our plugin, until PEP-071 Wave 3 brings `typesugar lsp`.

|                             | 1. The instance goes into the call first (**chosen**)                 | 2. A table of types, filled by interface merging                                                                                   | 3. The types as members of the instance                                         | 4. typesugar writes the type arguments                                         |
| --------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| An instance's author writes | The instance                                                          | The instance, and its types again in the table                                                                                     | The instance, with `& { Node?: number }` on its type                            | The instance                                                                   |
| A function's author writes  | `topoSort<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): N[]`   | `topoSort<G, N = NodeOf<G>, …>(…)`                                                                                                 | `topoSort<G, GL extends GraphLike<G>>(g: G, gl: GL = implicit()): NodeIn<GL>[]` | As in 1                                                                        |
| `topoSort(links)`           | `number[]`                                                            | `number[]`                                                                                                                         | `number[]`, once option 1 or 4 is there too                                     | Fails if the file can't name `Link`: it isn't imported, or not exported at all |
| `entries(map)`              | `[string, Date][]`                                                    | Right, if the table's row is a type function                                                                                       | `unknown[]` for a generic instance, even with the instance in the call          | `[string, Date][]`                                                             |
| `parse(User, data)`         | `{ name: string; age?: number }`                                      | Right, with a type function                                                                                                        | As for `entries`                                                                | Writes the whole `ZodObject<…>` type out                                       |
| A plain editor shows        | `unknown`. Right if the instance is passed by hand                    | The right types                                                                                                                    | `unknown`. Right if it is passed by hand                                        | `unknown`                                                                      |
| A published `.d.ts` says    | The right types                                                       | `NodeOf<…>`, which depends on the tables that its reader has                                                                       | The right types                                                                 | The right types                                                                |
| A wrong argument            | An error                                                              | **No error.** `getOr(map, 7, "x")` on a `Map<string, Date>` gives a `string`: a default counts only where nothing else is inferred | An error                                                                        | An error                                                                       |
| Two answers for one type    | The file's imports decide, as for every instance                      | The table is one for the whole program: a union of both, wherever they are imported                                                | The file's imports decide                                                       | The file's imports decide                                                      |
| Another class, same fields  | Not matched                                                           | Matched, since TypeScript compares by structure                                                                                    | Not matched                                                                     | Not matched                                                                    |
| What the engine needs       | Choose instances before the program is made; write them into the call | Nothing                                                                                                                            | As option 1                                                                     | As option 1, and to print any type as source                                   |

**Option 1 is chosen**: one declaration for each instance, the same rules as every other instance, and errors for wrong arguments. Its price is the plain editor. There the result is `unknown`, so correct code shows an error, as `p.same(q)` does today. `unknown` never passes for a right type, and `typesugar lsp` cures both.

**Option 2 has the better editor, and its types can be wrong.** It says the types in a second place that can disagree with the instance, and lets a wrong argument through. A function's author can still use such a default where the argument's own type has the answer: `parse<S, A = Output<S>>`, as PEP-078 does. That is plain TypeScript, and needs no table.

**A shape that needs no extra type** is best where it exists: [say in the parameter's type what the argument shows](#what-the-argument-shows). It covers collections, not a foreign graph.

**`Schema<F>`, with a type function, can't be rescued.** TypeScript doesn't infer `F` from a `ZodObject<…>` in any of the options. PEP-078 replaces it with `Schema<S, A>`.

Scala solves this as option 1 does: the search for an implicit fixes the type parameters that the arguments left open. Haskell's functional dependency (`class GraphLike g n | g -> n`) is a promise that there is one answer for each `g`. We need no such declaration: typesugar's rule for choosing among several instances already gives one answer or an error.

## How it works

`nodeList(links)`, and the text that TypeScript checks:

```typescript
nodeList(links, linksGraph);
```

1. typesugar reads the program as you wrote it. A call takes part if it leaves out an `= implicit()` parameter whose typeclass has several types, and one of those is open: no argument says it.
2. For each it picks the instance, by the types that are known and PEP-073's rule: best match, then nearest, else an error. An open type matches anything. If the place of the call says what the result is (`const n: number = convert(date)`), instances for that type come first.
3. It writes the instance's name into the call, in the text that the final program is made from. If the file has no name for it, an import comes with it.
4. TypeScript infers and checks. The types of `const nodes = …` are right here and in every file that imports `nodes`. A call that only gets its type now (`nodeList(load())`, `const a = nodeList(g); has(h, a[0])`) is looked at in another round.
5. The transformer drops the written argument, and fills in all implicit parameters as before, now with the right types. **The output is what it is today.**

A type parameter with a default counts as open too: for `get<A, B = null>(a: A, on: Reads<A, B> = implicit())`, an instance `Reads<Dog, string>` says that `B` is `string`. An instance for the default's own type, `Reads<Dog, null>`, comes first.

Positions in errors and source maps still point at your code. A plain `undefined` stands in for a parameter that isn't decided this way: `repeats(links, linksGraph)` needs none, and `late(g, undefined, linksGraph)` has one for an `Eq<N>` that comes first and is found in step 5.

| The instance is                                                       | What is written                                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A constant                                                            | `linksGraph`                                                                                                 |
| Generic: `hashMapLike<K, V>(eq: Eq<K>): MapLike<HashMap<K, V>, K, V>` | `hashMapLike(undefined!)`. Only its type matters here; step 5 finds the `Eq<string>` and builds the real one |
| The enclosing function's own parameter `GL`                           | `GL`                                                                                                         |

Without the transformer, a library or a user writes the same argument by hand, and it means the same.

### Errors

If the instance fits and an argument doesn't, TypeScript's message is about the wrong one of the two: for `dijkstra(roads, "a", "b")` it says that `"b"` isn't assignable to `"a"`. So typesugar reports it instead:

```
error TS90xx: This call passes a string where `linksGraph` has a number
  = note: linksGraph (roads-graph.ts:4) is the GraphLike<Links, number, Link> for `links`
```

## Published functions: `@implicit`

A tag on the parameter says that calls fill it in, and a `.d.ts` keeps it:

```typescript
export declare function query<C>(c: C, sql: string, /** @implicit */ on?: Connection<C>): …;
```

- `typesugar build` and the bundler plugin write the tag wherever the source has `= implicit()`.
- A package that is built without the transformer, such as our own runtime packages, writes both: `/** @implicit */ on: Connection<C> = implicit()`. A test checks our packages for one without the other. `implicit` comes from `@typesugar/typeclass`, which doesn't load TypeScript, and throws if it ever runs.
- The compiler keeps the tag with TypeScript 5.9, 6.0 and 7.1, and with tsup's `dts`, for functions, arrow functions, constructors and methods.

The tag counts only in a `.d.ts`. In a source file `= implicit()` says it, and stays the one form.

A tag has no import to resolve, so it is matched by name, only on an optional parameter and only at a real tag's position. A parameter that has it, and whose type isn't a typeclass applied to a type, is an error at the call, as for `= implicit()`.

## One instance for many types

### Several types

A typeclass can be applied to several types, and a generic instance can fill them all in:

```typescript
/** @impl */
export function mapLike<K, V>(): MapLike<Map<K, V>, K, V> { … }
```

The first type is what the instance is found by, so the rules for a head apply to it: it has to have a name. The others follow from it. If the call knows one of them, it has to agree. One that is worked out, such as `keyof R` or `output<S>`, isn't compared when the instance is chosen; TypeScript checks it with the rest of the call.

### A bound

```typescript
/** @impl */
export function zodSchema<S extends ZodType>(): Schema<S, output<S>> { … }
```

An instance for `S` alone fits every type that is assignable to `S`'s bound. This is Scala's `given [S <: ZodType]`.

- **A bound is needed, and has to say something.** `unknown`, `{}`, `object` and `any` are TS9012, as an `S` without a bound is.
- **It is the least specific.** An instance for a named type (`Schema<ZodString, string>`) or a generic one for it (`Schema<ZodArray<T>, …>`) is a better match, wherever it is declared. Of two bounds, the narrower one is better.
- **Nothing changes for other instances.** An instance for a class still doesn't serve its subclass by itself, because `Eq<Animal>` isn't an `Eq<Dog>` that compares a dog's own fields. An author who means every subclass says so with a bound: `<G extends Links>(): GraphLike<G, number, Link>`.

## Which functions take instances, and where

These are the rules for our packages, and the advice for others (they go in the typeclass guide):

1. **A function that works through a typeclass takes the instance as its last parameter, `= implicit()`.** Several come in the order in which they decide types: `GL: GraphLike<G, N, E>`, then `eq: Eq<N>`. The user can always pass one by hand.
2. **It comes after optional parameters.** To pass one by hand, write `undefined` for those in between. A function with rest parameters takes an array instead.
3. <a id="what-the-argument-shows"></a>**Say in a parameter's type what the argument shows.** `sum<S, A>(s: S & Iterable<A>, SQ: Seq<S, A> = implicit())` has `A` in a plain editor too, with no instance. Leave to the instance only what nothing else can say.
4. **No second form that takes the instance first or in an options object.**

PEP-077 to 079 apply them to sql, validate, graph and collections.

## Our own instances have tags

Every exported value of a package of ours that is an instance has `/** @impl */`, or a comment that says why it isn't meant to be used by itself (`flatMapValidated` stops at the first error, where `validatedApplicative` collects them). `tests/untagged-instances.test.ts` checks constants today. It learns functions, classes with an instance type, and instances of typeclasses with several types.

A second test imports each published package as a user does, from its `.d.ts`, and asks for one instance of each of its typeclasses.

## Messages

TS9001 says that no instance was found. It gets a note, with a fix where there is one, for each instance that would have fitted:

| The instance                                                                 | The note                                                                                        |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Has no tag                                                                   | On #332 already: "`linksGraph` has no @impl tag, so nothing uses it by itself"                  |
| Is in a file of the project, or a module that an import of this file imports | "`linksGraph` is in ./roads-graph.js, which this file doesn't import", with the import as a fix |
| Fits the first type and not another                                          | "`linksGraph` has number where this call passes a string", as [above](#errors)                  |
| Is of another copy of the typeclass                                          | "It is a `GraphLike` of @typesugar/graph 0.5.0 in …, and the function's is 0.6.0's"             |
| Is for a base class                                                          | On #332 already                                                                                 |
| Would fit if the enclosing function had it                                   | "`G` can be any type here. Give `size` a parameter: GL: GraphLike<G, N, E> = implicit()"        |

The search for these notes runs only when there is an error.

A tag that isn't read gets a warning of its own. `/** The nodes of a Links. @impl */` on one line has its `@impl` in the middle of a sentence, where it isn't a tag, and nothing says so today. The warning is only for a value or function whose type is a typeclass applied to a type.

## Plan

A prototype on #332 has waves 1 to 3 without their messages. It gives the right types for every row of "found, but too late" that isn't about a message ([results](reviews/2026-12-finding-instances/README.md)).

Each wave is a pull request with its tests, docs, examples, playground and changeset. All build on #332.

| Wave | What                                                                                         | Size | Done when                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | `@implicit`: read from a `.d.ts`, written by our builds, in our own packages. `new` fills in | M    | A function published by `typesugar build` and one built by tsup get their instance in another project                                |
| 2    | Generic instances with several types and with a bound                                        | M    | `mapLike` and `zodSchema` above are found, from source and from a `.d.ts`                                                            |
| 3    | The instance goes into the call, with its error                                              | L    | Every row of "found, but too late" gives the right type or the right error, in `check`, `build`, `watch`, the plugins and the editor |
| 4    | Our own tags and both tests. The notes                                                       | M    | No untagged instance in any package; each row of [Messages](#messages) has a test                                                    |

PEP-077 Wave 3 needs 1. PEP-078 Wave 2 needs 1 and 2. PEP-079 needs all of them for graphs, and 1 and 2 for collections.

### Risks

- **Speed.** Step 1 looks at every call of a function that has such a parameter, and a file with one makes a second program. Extension calls already pay for the second program. Wave 3 measures `check` and an edit on the projects that PEP-072 uses, and is ready only if projects without such calls are as fast as before.
- **Rounds.** Every round can change what a later call gets. The limit for one call is four changes, as for extension calls; after that the call is left as it was written.
- **A call that a macro makes** has no text to write into, so its result stays `unknown`. A macro passes the instance itself, as effect's do.

## Left out

- **Fields of `@derive(Ord)` and `@derive(Hash)`**: PEP-073 Wave 2 has all derives look for their fields' instances, as `Eq` and `Clone` do.
- **An instance that also counts for the typeclass that its own extends** (`WeightedGraphLike` for `GraphLike`): PEP-073 Wave 5.
- **Function values** (`graphs.map(topoSort)`): the instance would have to be bound first. TypeScript reports it.
- **Instances of requirements with several types** (`<K>(m: MapLike<…>) => …` as a requirement of a generic instance): refused with TS9012 until something needs it.

## Decisions

| #      | Question                                                         | Answer                                                                                                                                                              |
| ------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | What a plain editor shows for a type that only an instance knows | **For Dean.** Recommended: `unknown`, until `typesugar lsp` (option 1). The other way is option 2: right types there, declared twice, and some wrong arguments pass |
