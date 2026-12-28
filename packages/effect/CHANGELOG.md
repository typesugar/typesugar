# @typesugar/effect

## 0.5.0

### Minor Changes

- e7a6b2b: **The functions of `@typesugar/collections` work on Effect's collections.** Install that package and import `@typesugar/effect`: `union(a, b)`, `filterEntries(m, p)` and `head(xs)` then take a `HashSet`, a `HashMap` and a `Chunk`. Elements and keys are compared by Effect's `Equal`.

  The instances are `effectSetLike`, `effectPersistentSetLike`, `effectMapLike`, `effectPersistentMapLike` and `chunkSeqOf`.

- d14b802: **Effect's data types have instances of std's and fp's typeclasses.** Import `@typesugar/effect`, and std's operators work on them:
  - `BigDecimal` has `Eq`, `Ord`, `Hash`, `Numeric` and `Fractional`: `price * quantity + shipping`, `total < limit`.
  - `Duration` has `Eq`, `Ord`, `Hash`, `Semigroup` and `Monoid`, and `DateTime`, `DateTime.Utc` and `DateTime.Zoned` have `Eq`, `Ord` and `Hash`. `===` and `<` compare as Effect's `Equivalence` and `Order` do, so `Duration.millis(1) === Duration.nanos(1000000n)` is true.
  - `seq:` works over Effect's `Option`, `Either`, `Stream` and `STM`, with the import it needs for `Effect`: `import "@typesugar/effect/syntax/do"`.
  - `summon<Monad<EffectOptionF>>()`, `summon<MonadError<EffectOptionF, undefined>>()`, `summon<Functor<ChunkF>>()` and `summon<Foldable<ChunkF>>()` find the instances for fp's typeclasses, which were declared for copies of them inside the package.

  The methods of `effectFunctor()`, `effectMonad()`, `chunkFunctor`, `effectOptionMonad` and the other instances have the types they compute, such as `Option<B>`, where they had `Kind<EffectOptionF, B>`. Each can be given for its typeclass, such as `effectOptionMonad` for a `Monad<EffectOptionF>`. A generic function can't read `F` from one, so write it: `double<EffectOptionF>(effectOptionMonad, some)`, or pass `summon<Monad<EffectOptionF>>()`.

  **The oldest supported Effect is 3.11**, where it was 3.0. The instances for `DateTime` need Effect 3.6, and turning a number into a `BigDecimal` needs `BigDecimal.unsafeFromNumber`, from 3.11. With an older Effect, npm stops the install with `ERESOLVE`, and pnpm warns. If it is installed all the same, importing the package fails before 3.6 (`'effect' does not provide an export named 'DateTime'`), and from 3.6 to 3.10 the number conversion throws. Upgrade `effect` to 3.11 or later.

- d14b802: **Removed: `@fused`, `fusePipeline()`, the testing helpers and `effectInstances`.** Effect and your test runner do what the helpers did. `@fused` was experimental, and joined only nested calls such as `Effect.map(Effect.map(x, f), g)`, not `pipe(…)`.
  - `/** @fused */` and `fusePipeline(x)`: delete the tag, and write `x`. The code does the same.
  - `effectInstances`, an object of the instances for fp's typeclasses: import the one you need by name, such as `effectMonad`, or let `summon` find it.
  - `testLayer(Tag, mock)`: `Layer.succeed(Tag, mock)`, or `Layer.mock(Tag, { … })` for part of a service (Effect 3.17).
  - `combineLayers(a, b)`: `Layer.mergeAll(a, b)`.
  - `succeedMock(v)`, `failMock(e)` and `dieMock(d)`: `() => Effect.succeed(v)`, `() => Effect.fail(e)` and `() => Effect.die(d)`.
  - `mockService`, `assertCalled`, `assertNotCalled` and `assertCalledTimes`: your test runner's mocks, such as `vi.fn` and `expect(fn).toHaveBeenCalledWith(…)`.

  `@typesugar/testing` is no longer a dependency of the package.

- 9c3cee9: `layerMake` and `resolveLayer` report a dependency cycle without listing every cycle first, which could take very long for many layers that need each other. EFFECT020 may name another of the cycles than before, or start it at another service.

  `@typesugar/effect/macros`: `GraphResolution` has no `rawGraph` any more. Build one from `graph`: `createDigraph([...graph.keys()], [...graph].flatMap(([service, { dependencies }]) => dependencies.map((dep): [string, string] => [service, dep])))`.

- a823361: **"No instance found" says where one is.** TS9001 now names an instance that the file doesn't import, with the import as a fix: in another file of the project, or in another entry of the typeclass's package, such as `graph/links` for a typeclass of `graph`. In a generic function it says which parameter to add. It says when an `@impl` isn't a tag because it comes after other text on its line, with a fix. Where nothing says the type, as in `new HashSet()`, it asks for the type argument. It no longer suggests `@derive` for a typeclass that can't be derived.

  **More places where `implicit()` would throw are errors:**
  - TS9016: a default that no call can fill in, such as `{ S = implicit() }`. It is reported where the function is declared, so a library finds it before its users do. Before, each call was an error, and in another package none was.
  - TS9017: `undefined` passed for such a parameter. This was TS9999.
  - TS9018: the function used as a value of a type without the parameter, as in `const print: (n: number) => string = log`, for a `log(value, S = implicit())`, or `promise.then(print)`. This passed the check and threw when it was called. The fix is a function that calls it, `(n) => log(n)`, and `typesugar fix` writes it. For an argument, and for a variable or member that can change, it is only offered. A function inside another value is found too, as in `const api: Api = table`, and so is a class with such a constructor, as in `make(HashSet<number>)`. `[1, 2].map(print)`, where `map` passes an index for the instance, says this in place of TypeScript's TS2345.

  **fp's, math's and sql's functions that make an instance are found**, such as `getOptionEq` for an `Eq<Option<number>>`, `moneyOrd` and `Meta.array`. `List`'s have to be passed still: an empty list is `null`, which such an instance can't be for (TS9012).

  **math's `normedNumberArray` and effect's `effectOptionMonadError` are found too.** They had no tag.

- 1efecb3: The older forms that 0.5 warned about are removed (PEP-070). Using one is the error TS9232, which names what to write:
  - `match(value, { … })`: `match(value).case(…).then(…)`
  - `let:` and `all:` blocks: `seq:` and `par:`
  - a macro's decorator where it has a JSDoc tag, such as `@derive(Eq)`: `/** @derive(Eq) */`
  - `@instance` and `@deriving`: `/** @impl … */` and `/** @derive(…) */`
  - `@layer`, `@mock`, `@testCases`, `@laws` and `@verifyLaws`: the functions `layer`, `mock`, `testCases` and `laws`
  - `registerExtension`, `registerExtensions` and `"use extension"`: `/** @extension */`, or nothing for the last
  - `includeText`: `includeStr`
  - `@contract`: `import "@typesugar/contracts/syntax"`

  **Before you upgrade**, run `npx typesugar@0.5 fix --code TS9232`. It rewrites most of these. Later versions only rename,
  turn decorators into tags and delete `"use extension"`. The TS9232 page of the docs lists each form.

  `/** @service */` now needs an import from `@typesugar/effect` in its own file, and `laws`, `layer` and `testCases` need all
  their arguments. The options `mode`, `onUndecidable` and `strict` of `VerifyOptions`, and the types `VerificationMode` and
  `UndecidableAction`, are gone: only `@verifyLaws` read them. An instance that a library publishes with an `@instance` tag is found only by its type annotation. The diagnostic suppression rule `MacroDecorator` and the errors TS9402 and TS9403 are gone.

### Patch Changes

- abe0381: The cache of expanded files (`diskCache`, `typesugar run`) notices every change that a file's expansion rested on. It used to give old output after, among others: another value of an environment variable that `comptime` or `cfg()` reads, an edit to the typesugar config, a new file that adds to a global type, a rebuilt macro of a linked package, `pnpm patch`, and an update of a package that only another package imports.

  A file whose macros read the clock or a random number is expanded on every run, because its result can't be compared: `comptime(() => new Date().toISOString())` is now the time of this run. During one run it keeps one value. webpack and Rspack don't keep such a file in their own caches.

  New for macro authors: `ctx.doNotCache("the time")` says the same for a macro that reads such a value with its own code. `ctx.addDependency` is still the way to report a file.

  `docs/PERFORMANCE.md` names the two kinds of change that can't be noticed: what a macro reads with its own code without saying so, and a file in `node_modules` that was edited after the install.

  A `TransformCacheEntry` of `@typesugar/transformer` is now `{ result, record }`: its `contentHash` and `dependencies` are in the record.

- 6e4e51d: Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

  With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

  An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

  For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.

- dda3410: **`topoSort`, `shortestPath`, `dijkstra` and the other algorithms run on graphs of other libraries.** `import "@typesugar/graph/graphology"` has the instances for [graphology](https://graphology.github.io)'s graphs. For a graph type of your own, write one instance of `GraphLike`; the functions with a `G` at the end of their name aren't needed any more.
  - **`topoSort(g)` and the other algorithms, except `transitiveClosure` and `reverseGraph`, need typesugar's transformer now, also for this package's own `Graph`.** In a project without it the call still compiles, but its `order` is an `unknown[]`, and it throws when it runs. Set the transformer up, or pass the instances: `topoSort(g, graphLike(), eqString, hashString)`, and for `dijkstra` `weightedGraphLike(), eqString, hashString, monoidNumber, ordNumber`, all but the first from `@typesugar/std`. With `import "typesugar/required";` as a file's first import, a file built without the transformer fails when it is bundled or loaded; a plain `tsc` still passes.
  - `dijkstraWith` takes a function that gives an edge's weight, and finds how weights of its type add up and compare.
  - `topoSortG` and `hasCyclesG` reported a cycle that isn't there for some graphs with two edges between the same nodes.

  These calls have to be changed:

  | Before                                              | After                                                                                             |
  | --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
  | `dijkstraWith(g, a, b, { monoid, ord, getWeight })` | `dijkstraWith(g, a, b, getWeight)`, with `/** @impl */` on the `Monoid` and the `Ord` of the type |
  | `dijkstraWithG(g, a, b, GL, …)`                     | `dijkstra(g, a, b)`                                                                               |
  | `reachable(g, a)` where a `Set` is needed           | `new Set(reachable(g, a))`. It gives a `HashSet`, which has `has`, `size` and iteration too       |
  | `graphLike`, `weightedGraphLike`                    | `graphLike()`, `weightedGraphLike()`                                                              |
  | `graphs.map(topoSort)`                              | `graphs.map((g) => topoSort(g))`: a function needs a call to get its instances                    |

  The type `PathCostConfig` is gone. A `Monoid` or `Ord` for numbers that isn't the usual one (multiply, take the highest) is passed by hand after the other instances: `dijkstraWith(g, a, b, getWeight, graphLike(), eqString, hashString, product, highest)`.

  `dijkstraWith` and `dijkstraWithG` throw for an edge whose weight lowers a path's cost, even if the search doesn't reach that edge, as `dijkstra` does.

  An instance of `GraphLike` that you wrote has to be changed:

  | Before                                                     | After                                                                                                        |
  | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
  | `successors(g, node)`                                      | `successors(g)`, which gives a function of the node. It is called once per search, so it can build an index. |
  | `edgeSource(edge)`, `edgeTarget(edge)`, `edgeWeight(edge)` | `edgeSource(g, edge)`, `edgeTarget(g, edge)`, `edgeWeight(g, edge)`                                          |

  Deprecated, and gone in 0.7.0: `topoSortG`, `hasCyclesG`, `bfsG`, `dfsG`, `reachableG`, `hasPathG`, `shortestPathG`, `dijkstraWithG`, `sccG` (write the name without the `G`, `dijkstra` and `stronglyConnectedComponents`) and `numberMonoid` (write `monoidNumber` from `@typesugar/std`).

- b560516: **`Kind<OptionF, number>` is an `Option<number>`.** TypeScript works `Kind<F, A>` out once it knows `F`, where it was a marker that no value fitted. So fp's instances are what they say: `optionMonad` is a `Monad<OptionF>`, and can be given to a function that asks for one, also with plain `tsc`:

  ```typescript
  function double<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> {
    return F.map(fa, (x) => x * 2);
  }

  const n: Option<number> = double(optionMonad, Some(21)); // TS2345 before
  ```

  - **A typeclass of your own that others extend** should extend `HigherKinded<F>`, from `@typesugar/type-system`: `interface Functor<F> extends HigherKinded<F>`. TypeScript then finds `F` when a function that asks for your `Functor<F>` is given an instance of a typeclass that extends it.
  - **`composeFunctor` returns a `Functor<ComposeF<F, G>>`,** which takes real values: `composeFunctor(arrayFunctor, optionFunctor)` maps over an `Option<number>[]`. It was a `Functor<[F, G]>`, which took none.
  - **An instance that you annotate keeps its annotation in the published `.d.ts`:** `export const boxFunctor: Functor<BoxF> = …` is a `Functor<BoxF>` there too. It was written out as an object type, which a function that asks for a `Functor<F>` couldn't find `F` from.
  - **`Apply<F, A>` is gone from `@typesugar/type-system` and `@typesugar/fp/hkt`.** It computed what `Kind` left as a marker. Write `Kind<F, A>`.
  - **`ApplicativeOf<F>` and `MonadOf<F>` are gone from `@typesugar/fp/instances`.** Write `Applicative<F>` and `Monad<F>`.
  - **`__kind__` is no longer a member of an applied type.** Code that read `Kind<OptionF, number>["__kind__"]` has to name the type itself.

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- af4d59a: 75 constant instances have an `@impl` tag, in the source and in the published `.d.ts`: std's 71 (`eqNumber`, `ordDate`, `flatMapArray` and so on) and effect's `chunkFunctor`, `chunkFoldable`, `effectOptionFunctor` and `effectOptionMonad`. They are found as before.

  For 20 of them, `typesugar expand` and the editor now say that a call that passes one isn't specialized (TS9602), as they do for `eqNumber` and std's others: effect's four, and in std `boundedNumber`, `boundedBigInt`, `boundedBoolean`, `boundedString`, `enumNumber`, `enumBoolean`, `enumString`, `floatingNumber`, and the `flatMap*` and `parCombine*` instances for `Array`, `Promise`, `Iterable` and `AsyncIterable`. The code is the same.

  `flatMapEffect` and `parCombineEffect` are declared for `EffectF`: `/** @impl FlatMap<EffectF> */ … : FlatMap<EffectF>`. `seq:` and `par:` over an `Effect` give the same code. This only matters to a project with a do-notation instance of its own for `Effect`:
  - One tagged `FlatMap<Effect>` in an imported module is now used, where it was reported as ambiguous with `flatMapEffect`.
  - One tagged `FlatMap<EffectF>` is now used if it is in the file itself, and is ambiguous if it is imported. Tag yours `FlatMap<Effect>`: the exact name wins.
  - The same goes for `ParCombine`: tag yours `ParCombine<Effect>`.

  The exported type `_EffectTag` is deprecated: an imported `const mine: FlatMap<_EffectTag>`, which lost to `flatMapEffect`, is now ambiguous with it, and `summon<FlatMap<_EffectTag>>()` is now TS9001, so write `EffectF` instead.

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [19fb012]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [660dbac]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [716f13c]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [7a99794]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [dda3410]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
- Updated dependencies [ed0eab2]
- Updated dependencies [b560516]
- Updated dependencies [93ecfd1]
- Updated dependencies [f34af40]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [25c9044]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [077a996]
- Updated dependencies [8e7c413]
- Updated dependencies [ba35b8b]
- Updated dependencies [d6bb5ef]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [be44101]
- Updated dependencies [af4d59a]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/collections@0.4.0
  - @typesugar/std@0.6.0
  - @typesugar/type-system@0.4.0
  - @typesugar/graph@0.4.0

## 0.4.0

### Minor Changes

- 3800063: `/** @compiled */` and `/** @fused */` work on a class's methods, getters and properties, as the decorators do. The tag used to do nothing there, so one you already have may now report what the decorator reports, such as a method `@compiled` can't compile.
- e3736dc: Macros go by what the file imports, not by the written name.

  `compileGen`, `@compiled`, `fusePipeline`, `@fused` and `specializeSchema` find effect's `Effect` and `Schema` under another name
  (`import { Effect as Fx } from "effect"`), as a module (`import * as Effect from "effect/Effect"`) and through a file that passes them on. A module
  of your own named `Effect` or `Schema` is left alone, and `compileGen` says so.

  So do the macros that read the decorators of a declaration:
  - **Codec's `@since`, `@removed`, `@renamed` and `@defaultValue`.** A project's own `@since(2)` no longer reaches the schema.
  - **`@codec`.** Two of them under another name (`import { codec as c }`) are reported. Before, the schema was declared twice.
  - **`@pure`, `@effect` and `@transition`** of `@typesugar/type-system` are found under another name, and a function of the project with one
    of these names is left alone.

  So does a name in `@derive(...)`. `@derive(Read)` and `@derive(Codec)` ran `@typesugar/sql`'s derive even where the file imports another
  package's `Read` or `Codec`, or declares one. Now the import decides, and it may rename the derive:
  `import type { Read as Row } from "@typesugar/sql"`, then `/** @derive(Row) */`. A derive of a package must be imported from that package, or
  from a file or package that passes it on. If it isn't, the "Unknown derive" error gives the import and the `@derive(...)` to write.

  A name that the file neither declares nor imports still means typesugar's.

  `typesugarDecoratorName(checker, decorator)` and `deriveMacroAt(checker, name, declaration)` in `@typesugar/core` answer this for a macro of
  your own. `hasExtensionDecorator` is gone from `@typesugar/macros` and `@typesugar/transformer-core`: it was true only for a class, which can't be
  an extension.

- 6aab7a2: Breaking: a derive that would ignore part of a value is now an error, and some derived `Ord`, `Hash` and `TypeGuard` results change. `Clone` changes only in how the union it is derived for is told apart.

  **New errors.** These derives compiled, and their instances gave wrong answers or threw:
  - A union whose members share a tag, such as `{ kind: "held"; from: "paid" } | { kind: "held"; from: "packed" } | { kind: "open" }`, also when another field tells them apart. The instance treated both as one member. The error (TS9103 for `@derive`, TS9106 for `derived<…>()`) names the field, the value and the two members. Give every member a required string-literal field with a value of its own. `Json`, `TypeGuard` and `Show` read only the tag, and still accept such a union.
  - Two more unions in a project without `strictNullChecks` (TS9103). One has a member whose tag is optional (`{ kind?: "a"; n: number } | { kind: "b" }`): the copy of a value without the tag was `undefined`. The other gets `null` or `undefined` from another alias (`type In = A | null; type U = In | B`): its instance threw on `null`. `A | B | null` was an error already.
  - `derived<…>()` for a union of tuples, such as `["mv", number] | ["ls", string]`, which `@derive` refused already. The `Clone` it gave made an object of the tuple. A tuple's elements don't tell members apart.
  - `Eq`, `Semigroup` and `Monoid` for a type with a field, or an array's element, whose only instance in scope is for another type. With an `Eq` for `Note` (`{ n: number }`), a field of type `Memo` (`{ n: number; by?: string }`) was compared without `by`. An instance now serves only the type it was written for, or a type with exactly the same fields, methods and index signatures, all the way down, such as `Readonly<Note>` or `{ n: number }`. A class is served only by an instance for that class, and a type made from one only by an instance for a type with every member from the same classes. The error (TS9106, TS9107 or TS9001) names the instance and the field it doesn't read. Derive the typeclass for the field's type, or write an instance for it.
  - That rule also refuses some instances that did read everything. One for a class doesn't serve another class with the same fields, or a class that extends it and adds nothing. One for a type with an optional field doesn't serve a type that lacks the field. A generic or overloaded method that is written twice counts as two, and so do two functions with other parameters.
  - A type with a `#private` field, a field keyed by a `unique symbol`, or an index signature. The instance ignored it, so `Eq` could call two different values equal. `Eq`, `Ord`, `Hash`, `Show`, `Debug` and `TypeGuard` now read a symbol-keyed field when the file can name its key; a key with a name that the generated code uses itself, such as `a` or `value`, is an error that says to rename it. `Default` accepts an index signature, and a union's `TypeGuard` checks only the tag. A brand that holds nothing is accepted.
  - `Eq`, `Ord`, `Hash`, `TypeGuard`, `Default`, `Semigroup` and `Monoid` for a type whose values are functions (`{ (e: string): void; id: number }`).
  - `Eq`, `Ord`, `Hash`, `Default`, `Semigroup` and `Monoid` for a type with a field that holds a function (TS9101), also behind an alias or in an array (for which `Default` gives `[]`). `Eq` still derives when the function's type has an `Eq` instance, and now compares the field with it.
  - `Ord` for a union whose order no declaration gives. It used the type checker's order, whatever the program said: `derived<Ord<Readonly<Low | High>>>()` and `derived<Ord<Readonly<High | Low>>>()` sorted alike. For a union written inside `derived<…>()`, give the type a name (`type Level = Readonly<Low | High>`) and derive `Ord` for that. For a computed one, such as `Exclude<Level, High>`, write the members out (`type Lower = Low | Mid`).
  - `Ord` for a union member with a field that mixes kinds of primitive, such as `string | number`. `"a"` and `1` compared as equal. `Ord` already refused such a field of a class or interface.
  - The Effect derives and `@typesugar/sql`'s derives for a union that nothing tells apart, `"red" | "green"` included. They read only the fields that all members have.
  - `@typesugar/sql`'s derives for a union told apart by a field with a name other than `kind`, `_tag`, `type`, `tag` or `__typename`. They take product types only, and took such a union for one.

  **Changed results:**
  - `Ord` compares a union's members in the order the union is written, also through a generic alias, `Readonly<…>` or an intersection. `Hash` seeds each member by the same order. Both used the type checker's order, which depended on the rest of the program. `Hash` still does for a union such as `Exclude<Level, High>`, so its hashes can differ from one build to the next.
  - `Ord` puts `undefined` (or an absent field) first, then `null`, then the values. `null` compared as equal to `0` and to every string, so a sort could leave the rest out of order.
  - `Ord` compares an array field element by element, and then by length. It compared the arrays as strings, so `[10]` came before `[9]`.
  - `TypeGuard` checks that a field declared as a function, or as `Function`, holds one. It accepted any value there, and refused a function for `Function`.
  - `Default` gives `[]` or `undefined` for a field whose type is an alias of an array or of a type with `null`. It gave `{}`.
  - `Eq`, `Ord` and `Hash` read a union's member by its own fields when the only instance in scope is for another type. They used that instance.
  - `Eq`, `Semigroup` and `Monoid` use the own derive of a field's type when the file declares or imports that type, also one that comes later. They could use another type's instance instead. Two cases are left. The derive of `type RM = Readonly<Memo>` counts only when it stands above. And for a generic declared as `type Page<T> = { … }`, a field written `Page<User>` uses `Page`'s derive, not your instance for `type UserPage = Page<User>`; name the field's type `UserPage`, or declare `Page` as an interface. A type whose instance is used by a top-level call must now be declared above that call.
  - The discriminant is the first field that qualifies, whatever its name. A union with two such fields may switch on the other one.
  - A custom derive macro, and so the Effect derives, sees the fields of `Record<"n", number>`, others that no declaration writes, and those that an interface declares with `get` or `Pick` takes from a class's getters.
  - A custom derive macro gets `kind: "sum"`, with no `variants` and no `discriminant`, for a union that nothing tells apart. For a union told apart by a field of any name, it gets the `variants` and an empty `fields`, as it did for `kind`, `_tag`, `type`, `tag` and `__typename`. The callbacks of `defineCustomDerive` and `defineFieldDerive` see only `fields`.

  **Now accepted:** a union told apart by a field of any name (`status`, `level`), a union with a union as a member, and a member written in place in parentheses or as an intersection, such as `({ n: number } & { kind: "a" }) | { kind: "b" }`.

  **Not changed:** `Clone` still copies a field through the instance of a similar type, so its copy of a `Memo` through a `Clone` for `Note` can lose `by`. Nor does it check a union inside a field: when members share a tag, it copies each of them as if it were the first. Its copy of a union's member that is also a function, an array or a built-in, such as `Map<string, number> & { status: "f" }`, is a plain object. That was so for a tag called `kind`, and is now for a tag of any name. In a project without `strictNullChecks`, `derived<Eq<U>>()` for `type U = A | null` still gives an instance that throws on `null`. So does `@derive` for a union whose `null` comes from `Exclude`, `Api["item"]` or `typeof x`; a member written in one of the last two forms was an error before. With `exactOptionalPropertyTypes`, an absent optional field still goes wrong. `Eq` throws when the other value has an object or an array there, `Show` throws for an array field, and `TypeGuard` rejects the value. `Semigroup` gives `NaN` for a number and loses a boolean, and `Default` gives a number the value 0.

- 2e2b524: `layer<UserRepo, [Database]>(impl)` makes the same layer as `@layer(UserRepo, { requires: [Database] })` on a `const`, in valid TypeScript. The compiler checks that the names exist, that `impl` has the service's members, and that no required service or error is left out. An implementation that can fail names its error third: `layer<UserRepo, [Database], DbError>(impl)`. A `Context.Tag` you wrote is `layer<typeof Clock>(…)`. `resolveLayer` and `layerMake` accept both spellings in one graph, and `@layer` still works; a part of its options that may name a service in a way it can't read, such as `Tags["Pool"]` or a spread, now gives a warning instead of being dropped silently. For an implementation that uses a tag `@service` generates, `typesugar check --strict` checks the lists.

  `resolveLayer<R>()` and `layerMake<R>()` read more in `R`: `typeof Clock`, an alias of a union (`type App = UserRepo | HttpClient`), and the type a `Context.GenericTag` identifies as. A part of `R` that names no service is now an error; it used to be dropped.

  **Breaking:**
  - The tag class `@service` generates identifies as the interface, not as itself, so the type of an Effect that uses `UserRepo` changes from `Effect<A, E, UserRepoTag>` to `Effect<A, E, UserRepo>`. Replace the generated class with the interface where you wrote it as a requirement or as what a layer provides: `Layer.Layer<UserRepoTag>` becomes `Layer.Layer<UserRepo>`. Code that uses `UserRepoTag` as a value needs no change.
  - A library has to be rebuilt if its published types mention a generated tag, its own or another library's. Its users then get the change too, so release it as breaking.
  - In the expanded code an `@service` interface has an optional member, `[UserRepo.ServiceKey]`, that names the service. It keeps two services with the same members apart in types. Nothing sets it, and objects and mocks without it still fit. `UserRepo.ServiceKey` exists only as a type. Some type-level code on a service sees the member:
    - `keyof UserRepo` includes its key, which is a symbol. Where you need the names, as in `Record<keyof UserRepo, …>`, `Required<UserRepo>` or `K extends keyof UserRepo` used as a string, write `keyof UserRepo & string` (and `Required<Pick<UserRepo, keyof UserRepo & string>>`).
    - `interface Both extends Database, Logger {}` is an error. Write `type Both = Database & Logger`, or put `@service` on `Both`.
    - Spreading one service into an object for another (`const audited: Audited = { ...db, audit }`) is an error. Name the members (`query: db.query`), or spread `db as Pick<Database, keyof Database & string>`.
    - A service can't extend `Required<Database>`, or another type that makes optional members required. Extend `Required<Pick<Database, keyof Database & string>>`.
    - A service can't have a method named `ServiceKey`, or a `[key: symbol]` index signature.
  - With `interface ReadOnly extends Database {}`, both services, TypeScript accepts a program that uses `ReadOnly` with only the layer of `Database` provided by hand (`Effect.provide(program, databaseLive)`). It fails when it runs. Wire such programs with `resolveLayer` or `layerMake`, which report the missing layer.
  - A layer built from an Effect that needs a `Scope`, or whose requirements typesugar can't tell, such as one that uses a generated tag, is a `Layer.scoped`. A resource it acquires is released with the layer. It used to be a `Layer.effect`: that failed for want of a `Scope`, or, inside your own `Effect.scoped`, kept the resource open until that ended. If you relied on the second, provide the layer around all the code that uses the service.
  - Layers for one generic service with other type arguments than the ones required, such as a `layer<Store<number>>(…)` for `Store<string>`, are an error.

  A layer whose implementation is a value from elsewhere (`@layer(Database) const live = plainObject;`) is now a `Layer.succeed`. It used to be a `Layer.effect`, which failed when it ran.

- 729d36a: **Breaking:** `layerMake<R>()` and `resolveLayer<R>()` are declared to return `Layer.Layer<R>` instead of `never`, so TypeScript now checks how the layer is used. For `typeof Clock` in `R`, the layer provides what the tag identifies as. If you use a service that isn't in `R`, add it: `const app: Layer.Layer<A | Dep> = layerMake<A>(aLive, depLive)` becomes `layerMake<A | Dep>(aLive, depLive)`. Emitted code is unchanged, except that a layer made this way can now be passed to another `layerMake`.

  With services declared as `Context.Tag` classes, `Effect.provide(program, layerMake<A>(aLive))` now satisfies `A` in the editor and in the default `typesugar check`, and a service the layer doesn't provide is still reported. For `@service` interfaces, keep using `typesugar check --strict`: the program uses the generated `UserRepoTag`, which exists only in the expanded code. Strict also shows the errors a layer can fail with; the declared type has none.

- ef8c941: **Breaking:** the key `@service` gives a service changes from the interface's name (`"Database"`) to `<package>/<path in the package>/<name>` (`"my-app/src/db/Database"`). Effect looks services up by this string alone, so two `Database` services in different modules used to share one implementation. Code that uses the generated tag (`DatabaseTag`, `Database.Tag`) needs no change. Code that repeats the key by hand, such as `Context.GenericTag("Database")`, no longer finds the service: use the generated tag. The new key also appears in Effect's "Service not found" message. If you use the disk cache (the bundler plugins' `diskCache`, `typesugar run --cache`), delete its directory once (`.typesugar-cache` by default), because cached output keeps the old keys.
- d790736: Importing `@typesugar/effect` no longer loads the TypeScript compiler when your program runs.

  **Breaking:** the `EFFECT0xx` diagnostics are for macros, so they are now exported from `@typesugar/effect/macros`: `EFFECT001` to `EFFECT040`, `effectDiagnostics`, `getEffectDiagnostic`, `EffectDiagnosticCategory`, `EffectDiagnosticDescriptor` and `reportEffectDiagnostic`.

  **Breaking:** removed `EffectDiagnosticBuilder`, `formatEffectDiagnosticCLI`, `toTsDiagnostic` and their types `EffectRichDiagnostic`, `EffectLabeledSpan` and `EffectCodeSuggestion`. No macro used them. To report one of these diagnostics from a macro of your own, use the `DiagnosticBuilder` that `reportEffectDiagnostic(ctx, EFFECT001)` returns.

- dcba9d5: Labels are imported names (PEP-066 Wave 0). A label such as `let:` or `requires:` means a macro only in a file that imports it, and a named import can rename it: `import { let as doLet } from "@typesugar/std/syntax/do"`, then `doLet: { ... }`. Side-effect imports of a syntax module work as before and bring in all its labels. A renamed label works in statement position only for now. Two packages may offer the same label; importing both under one name is an error in that file (TS9227).

  For macro authors: a label macro must declare `syntaxModule`, and that module must export each label under its own name. Removed from `@typesugar/core`: `getLabeledBlock`, `getAttributeByTriggerLabel`, `activateLabelSyntax`, `isLabelSyntaxActivated`, and the `labels` tier of the syntax-marker fallback.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

- 733ea6b: Decorators are retired (TS9232, a warning). They work as before, and `typesugar fix --code TS9232` rewrites them:

  | Retired                                                                                                 | Write                                                                        |
  | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
  | `@derive(Eq)`, `@impl("Eq<P>")`, `@typeclass`, `@opaque`, `@service` and every other one that has a tag | `/** @derive(Eq) */`                                                         |
  | `@since(2)`, `@renamed(…)`, `@removed(…)` and `@defaultValue(…)` on a field of a codec                  | `/** @since(2) */`                                                           |
  | `@mock`                                                                                                 | `const mockUsers = mock<Users>()`                                            |
  | `@testCases([{ a: 1 }])`                                                                                | `testCases(test, [[1]])` after the function                                  |
  | `@layer(Repo, { requires: [Db] })`                                                                      | `const live = layer<Repo, [Db]>(impl)`                                       |
  | `@laws(…)`, `@verifyLaws(…)`                                                                            | `laws(instance, myLaws, { arbitrary })` in a test file; no automatic rewrite |

  Most of these decorators were never valid TypeScript: `tsc` allows none on an interface, a type, a function or a `const`. A tag is valid everywhere. The old fix for TS1206 is gone, since TS9232 has the same one.

  A macro of your own says how it is written with `form`: `"tag"`, `"decorator"` or `"retired"`. Without it, its decorator gets the warning only where TypeScript allows none.

  Also fixed:
  - An import that only a JSDoc tag uses under another name (`import { derive as d }`) is no longer reported as unused.
  - `@typesugar/macros` and `@typesugar/transformer-core` no longer export `hasExtensionDecorator`. `decoratorMacro` of `@typesugar/core` tells what a decorator's name means.
  - `@phantom` and the effect annotations of `@typesugar/type-system` find a decorator by the file's imports, not by its name.
  - `@layer(Cache)` and `requires: [Cache]` find the file's own `interface Cache`. The browser's global `Cache` was taken for the service.

### Patch Changes

- 3607681: `layerMake<R>()` no longer mixes up its arguments. Two inline layers, or two members with the same name (`a.live, b.live`), were treated as one layer, so the program failed at runtime with "Service not found". An inline layer that provides several services was built once for each of them; it is now built once. Messages name a member by its full path (`a.live`) and an inline layer by its position (`<layer argument 2>`).
- 5d22aad: When `resolveLayer<R>()` finds no layer for a service, the EFFECT001 message names the service alone ("No layer provides `Database`"). It could add the declaring file's absolute path when another module of the program, even one the file doesn't import, had a layer for a service with the same name. It still does when the file can see two services of that name.
- b52438e: A name that the same file exports is now found where a macro looks a name up:
  - `/** @impl Eq<Pt> */` on `derived<Eq<Pt>>()` no longer reports that the tag doesn't match when the
    file exports `Pt`. The same goes for an exported alias of it and for a type in an exported namespace.
  - An `@impl Eq<Pt>` instance in an exported namespace, beside its `Pt`, is now used. Until now `summon<Eq<geo.Pt>>()`
    derived another one, and `===` on two of them stayed as it was. Code that relied on that changes, and a second
    instance for the type is now an "Ambiguous" error.
  - `@layer(Out, { requires: [Clock] })` finds the layer of an exported `Clock` whose tag is a `GenericTag<Clock>`.
  - An inherited field's `@defaultValue(NONE)` with `export const NONE` in the same file is no longer
    refused with "can't be copied here".

- 0b60edb: `typesugar check --strict` no longer reports TS7006 ("Parameter 'n' implicitly has an 'any' type") in code that `@fused` or `fusePipeline()` made from callbacks without parameter types, such as `Effect.map(Effect.map(user, (u) => u.name), (name) => name.length)`. The fused code has the types of the pipeline it was made from.

  A call with type arguments (`Effect.map<A, E, R, B>(fa, f)`) is no longer fused: the fused call has no place for them. Nor is a pipeline in a JavaScript file that is checked with `checkJs`, where the types can't be written.

- c31f745: What a decorator means is decided by the file's imports. One that a file declares, or imports from its own project or from another package, is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`: it was taken for typesugar's by its name, removed, and often reported as an error. `@derive` can be renamed on import (`import { derive as d } from "typesugar"`), as other macros can. Functions of a project named `resolveLayer` and `layerMake` are no longer taken for typesugar's either.

  For macro authors: `form: "decorator"` on an attribute macro says that it has no JSDoc tag. `deriveNamesOf` moved from `@typesugar/macros` to `@typesugar/core`, and takes the type checker first.

- fbebeac: `check`, `build` and `watch` expand the macros in the source of a workspace package that the project imports (a folder linked into `node_modules`, whose `exports` name a `.ts` file). TypeScript checks that source with the project, but its macros weren't expanded, so `--strict` reported correct code there, and a labeled block used as a value was a syntax error with or without it.

  What a macro reports in such a package is now part of the project's result, and `build` fails on its errors. Declarations that rest on it, also those of `emitDeclarations` and `withTypesugar`, now have the type that the macro makes instead of `any`. The method syntax of an `@opaque` type in a linked package works: the function behind a method is imported from a module that the file loads already or from an entry of the package, and it is an error when neither exports it. `resolveLayer` finds the layers of a linked package, and an `import "typesugar/required"` there covers the files that load it, in the bundler plugins too. The plugins' `strict` option checks such source as they expand it. `strict: "incremental"` left it out before, so it can now report type errors there.

- 7d66167: Error messages and `typesugar explain` show the forms that stay: JSDoc tags, `seq:` and `par:` blocks, and `layer<…>()` calls.

  `/** @impl Show<Point> */` on a class says that the tag goes on a const. It has never registered a class.

- Updated dependencies [910025f]
- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [208aedf]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [a2919d8]
- Updated dependencies [4c79686]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [37a72c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [4578399]
- Updated dependencies [92a915d]
- Updated dependencies [c31f745]
- Updated dependencies [8392a4d]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [fbebeac]
- Updated dependencies [ff6697f]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [f19f2bb]
- Updated dependencies [8083918]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [2d8a801]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [708df1f]
- Updated dependencies [d9e3ab6]
- Updated dependencies [8c915c3]
- Updated dependencies [8144ed6]
- Updated dependencies [2ce1845]
- Updated dependencies [890c909]
- Updated dependencies [9053698]
- Updated dependencies [8c8a3b6]
- Updated dependencies [e9ed367]
- Updated dependencies [a7afab2]
- Updated dependencies [ac73e75]
  - @typesugar/std@0.5.0
  - @typesugar/core@0.5.0
  - @typesugar/testing@0.3.0
  - @typesugar/type-system@0.3.0
  - @typesugar/graph@0.3.0

## 0.3.1

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [1a0ade0]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/std@0.4.0
  - @typesugar/graph@0.2.1
  - @typesugar/testing@0.2.1
  - @typesugar/type-system@0.2.1

## 0.3.0

### Minor Changes

- 7ecb469: `flatMapEffect` and `parCombineEffect` are typed as std's `FlatMap<_EffectTag>` and `ParCombine<_EffectTag>`, so their `@impl FlatMap<Effect>`/`@impl ParCombine<Effect>` tags name std's do-notation typeclasses in the published `.d.ts` as well as in source (PEP-060 item 13). Before, the bundler put this package's own HKT `FlatMap` next to them, `let:`/`par:` over Effect found no instance by identity, and it worked only through std's specifier-keyed fallback table. That internal HKT interface is renamed `MonadFlatMap`; `_EffectTag` is exported.
- 12e2681: `@service` and `@layer` are found by declaration identity, not by name. `resolveLayer<R>()` and `layerMake<R>()` read what each `@layer` const provides and requires from its decorator, and match services through the type checker, so a renamed import names the same service, two unrelated `Database` interfaces in different modules are two services, and the output no longer depends on which file is transformed first. `resolveLayer` uses the `@layer` consts declared in the file or imported into it (by name, renamed, or as a member of a namespace import), by the name they are reachable under here; the `@service`/`@layer` decorators are recognised through the checker, so a project's own re-export or `export *` barrel of `@typesugar/effect` works. `@layer(Service)` with `Service` imported through `import type` builds the layer on the service's tag value (`ServiceTag`, imported from the service's module if needed), or reports an error when none is reachable. `@layer(Service)` now builds the layer on `Service.Tag` (the namespace `@service` generates) instead of `ServiceTag`, and on the service itself when it is a `Context.Tag` class or tag value.

  **Breaking:** several layers in scope for one service that `resolveLayer<R>()` needs is now an EFFECT003 error listing them (previously a layer in the same file, then program file order, was picked silently); import only one, or wire them with `layerMake<R>(...)`. EFFECT003 is also reported for two `layerMake` arguments providing one service. Removes `serviceRegistry`, `registerService`, `getService`, `ServiceInfo`, `layerRegistry`, `registerLayer`, `getLayer`, `getLayersForService` and `extractServiceNames`. `getProgramLayers(program)` and `getLayerDeclaration(program, declaration)` (from `@typesugar/effect/macros`) derive a program's layers from their declarations.

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [914eeb4]
- Updated dependencies [7b0d998]
- Updated dependencies [12e2681]
- Updated dependencies [11bee67]
  - @typesugar/core@0.3.0
  - @typesugar/std@0.3.0
  - @typesugar/testing@0.2.0
  - @typesugar/graph@0.2.0
  - @typesugar/type-system@0.2.0

## 0.2.0

### Minor Changes

- 63bf193: PEP-052 Wave 3: do-notation instance resolution is scope-based — the last
  process-global instance registry is deleted.
  - BREAKING (pre-1.0): `let:`/`par:` comprehensions resolve their
    `FlatMap`/`ParCombine` instance from the file's scope (a local `@impl`
    declaration or an export of any imported module), not from a global
    registry populated by side-effect imports elsewhere in the program. The
    std builtins (Array, Promise, Iterable, AsyncIterable) ride along with the
    `@typesugar/std/syntax/do` marker every do-notation file already imports —
    zero new imports for the common case. Effect users import
    `@typesugar/effect/syntax/do` (one line: activates the labels AND provides
    the Effect instances).
  - NEW: TS9225 "No FlatMap instance for 'X' is in scope" error naming the
    exact import to add when resolution misses.
  - NEW: `@do-methods` JSDoc metadata on instances declares do-notation
    emission (bind/map/orElse method names, static-vs-method call style,
    static receiver, `all` join) — replacing the hardcoded Promise/Effect
    special cases in the comprehension macros. Third-party monads get the
    same treatment as std's.
  - NEW: scanner-visible `FlatMap<Either>` instance (`flatMapEitherInstance`)
    in `@typesugar/fp` — `let:` over Either now works via any fp import (the
    `flatMapEither<E>()` factory alone was never discoverable, so Either
    do-notation had silently never expanded).
  - NEW: `ParCombine<Effect>` instance — `par:` over Effect now emits
    `Effect.map(Effect.all([...]), ...)`; previously it fell back to an
    applicative chain emitting `.map(...).ap(...)` calls Effect doesn't have.
  - REMOVED: `doNotationRegistry`, `parCombineBuilderRegistry`, and their API
    (`registerFlatMap`, `registerParCombine`, `registerParCombineBuilder`,
    `getFlatMapMethodNames`, `hasFlatMapInstance`, `hasParCombineInstance`,
    `getInstanceMeta`, `clearRegistries`). Declare instances with `@impl` +
    `@do-methods` and export them instead.

### Patch Changes

- 0e2a586: PEP-048: pin the supported Effect peer range to `>=3.0.0 <4.0.0`

  Resolves PEP-048 Open Question 1 (Keep `@typesugar/effect`, but declare the
  supported Effect major explicitly rather than the open-ended `>=3.0.0`).

- 98adbea: PEP-052 Wave 4: de-magicking — HKT typeclass knowledge is
  declaration-derived and the dead post-registry surfaces are gone.
  - REMOVED: `hktTypeclassNames`, `registerHKTTypeclass`, the
    `hktExpansionRegistry` hardcoded seeds, and the hand-written HKT signature
    templates. `isHKTTypeclass` now derives from the `@typeclass` interface
    declaration (type parameter used as `Kind<F,…>`, including through
    `extends` chains — the op-index flattens heritage). fp's typeclass
    interfaces (Functor…Alternative) now carry `@typeclass` tags and are read
    exactly like third-party typeclasses.
  - REMOVED: the `InstanceMeta` type, all no-op 1-arg
    `registerInstanceWithMeta` calls, the legacy transformer's import
    pre-scan, the dead `knownTypeclasses` scope chain
    (`isTypeclassInScope`/`getInScopeTypeclasses`/`registerImportedTypeclass`),
    the test-only ResultAlgebra helpers
    (`unsafeResultAlgebra`/`hasResultAlgebra`/`getAllResultAlgebras`), and
    `register-instances.ts` (`registerStdInstances` survives as a deprecated
    runtime no-op stub).
  - NEW: `@do-instance-module <specifier>` JSDoc tag — do-notation instance
    providers self-describe their activation import; the TS9225 hint consults a
    program-wide index first and falls back to a small static table only for
    providers whose declaration files are unreachable in the program.

- 76672a0: PEP-053 Waves 4–5: the compiler's hard-coded builtin instance table is gone.
  The ~28 static `registerInstanceMethods(...)` registrations (source-code-as-
  strings copies of the fp/std/effect instances), the deprecated
  `registerInstanceMethods` function, and the internal-registration machinery
  are deleted from `@typesugar/macros`. Instance method bodies now come
  exclusively from source extraction — the same rules for std/fp/effect
  instances as for user instances, no builtin magic. The 16 primitive
  intrinsics (`eqNumber` → `a === b`, …) and the per-program AST registry
  (`registerInstanceMethodsFromAST`) remain. `eitherBifunctor` and
  `flatMapStream` (registrations with no corresponding source instance) are
  dropped. Residual `specialize()`-as-API comment mentions in std/effect/
  collections/validate sources are rewritten for the always-on model.
- ab72bde: PEP-058 Wave 1: declare `engines.node >=20` on all published packages and enable npm provenance attestations in the release pipeline.
- a252187: PEP-058 Wave 2: pre-release onboarding and source corrections.
  - `typesugar init` now actually patches an existing vite/webpack/rollup
    config (previously it computed and silently discarded the patch,
    no-oping in the most common brownfield case), and prints an explicit
    "not yet supported" message for Next.js instead of implying support.
  - `typesugar create` templates now ship inside `@typesugar/transformer` —
    previously they lived only at the monorepo root, so `create` failed for
    every registry install of the CLI.
  - `typesugar doctor`'s ts-patch detection now checks for ts-patch's real
    `/// tsp-module:` header instead of a fuzzy substring that could
    false-positive on unpatched builds.
  - All compiler-emitted diagnostic help URLs (`seeAlso` in the TS9xxx and
    EFFECT0xx catalogs) and CLI next-step links now point at the canonical
    typesugar.org domain (previously typesugar.dev, which is not the site).
  - `@typesugar/lsp-common` gains a README and `sideEffects: false`.

- 238e7d7: PEP-058 Wave 4: Effect diagnostic help URLs now point at the canonical
  `typesugar.org/errors/EFFECT0xx` pages (previously an `/effect/errors/`
  path that did not exist), matching the unified error catalog.
- 93ea406: PEP-060 item 1: support TypeScript 6, reject TypeScript 7 with one clear error
  - **Peer range is now `typescript >=5.9.0 <7.0.0`** on every package (was
    `>=5.0.0 <6.0.0`). TypeScript 6.0.x still has the JavaScript compiler API typesugar
    is built on; TypeScript 7 (`typescript@latest` since 7.0) does not. The floor
    moved up from 5.0 because older releases were measured to break: before 5.5,
    Node's ESM loader sees none of TypeScript's named exports, so the CLI and the
    Vite plugin crash on their first `ts.*` access (5.0–5.3 also lack
    `checker.isTypeAssignableTo` and other APIs typesugar calls); 5.5–5.8 lack
    `checker.getNonPrimitiveType()`, so `@impl X<object>` instances never resolve.
    5.9.3 and 6.0.3 build, type-check and pass the core, transformer-core, macros,
    transformer, std and fp suites. The `library` and `macro-plugin` templates that
    `typesugar create` copies peer the same range, and all three templates now
    install `typescript ^5.9.3`.
  - **`typescript` is now an optional peer** of the packages whose runtime `.` entry
    never loads it: codec, collections, contracts, erased, fp, fusion, mapper, parser,
    strings, testing, units, validate and the `typesugar` umbrella. Their `./macros`
    entries still need TypeScript at build time. `check:runtime-purity` now fails if a
    package with an optional peer loads `typescript` from its `.` entry, directly or
    through a dependency.
  - **TypeScript version guard.** `@typesugar/core` exports `assertSupportedTypeScript`,
    `getUnsupportedTypeScriptReason`, `UnsupportedTypeScriptError`,
    `SUPPORTED_TYPESCRIPT_RANGE` and `TYPESCRIPT_SUPPORT_URL`. `@typesugar/macros` runs
    it first thing at load, and the transformer (pipeline, ts-patch factory, and the
    language-service plugin, which checks tsserver's own TypeScript), `transformCode`,
    unplugin, the LSP server and the ESLint processors call it before their first
    compiler-API access. On TypeScript 7 they all stop with
    `[typesugar] TypeScript 7.0.2 is not supported: TypeScript 7 removed the JavaScript
compiler API that typesugar's transformer needs. Install typescript@6 (or 5.9+) as a
devDependency for typesugar (npm i -D typescript@6); see
https://typesugar.org/getting-started/troubleshooting#typescript-7` instead of an
    opaque `Cannot read properties of undefined (reading 'ES2022')`. TypeScript older
    than 5.9, or a module missing `ts.factory` / `ts.createProgram`, is rejected the
    same way.

- Updated dependencies [e92220f]
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [f8dcade]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [c5ebf64]
- Updated dependencies [2ec1797]
- Updated dependencies [d79d995]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [810833a]
- Updated dependencies [0435dc6]
- Updated dependencies [b8d6753]
- Updated dependencies [95602ac]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [c9a1e3e]
- Updated dependencies [810c4d8]
- Updated dependencies [4b0d84d]
- Updated dependencies [977888e]
- Updated dependencies [283fe78]
- Updated dependencies [d7d6236]
- Updated dependencies [eb6e5a8]
- Updated dependencies [0780883]
- Updated dependencies [f6e9683]
- Updated dependencies [0079f40]
- Updated dependencies [f66c14f]
- Updated dependencies [b893cb6]
- Updated dependencies [4e1787c]
- Updated dependencies [f7e2283]
- Updated dependencies [2f7a375]
- Updated dependencies [945648a]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [718090c]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [2376483]
- Updated dependencies [5d3d92a]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [a591082]
- Updated dependencies [2b2fda8]
- Updated dependencies [c30101d]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [563e46b]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [93ea406]
- Updated dependencies [e0694af]
- Updated dependencies [c3ad41c]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [e064ef7]
- Updated dependencies [cf7c08b]
- Updated dependencies [2f1744b]
- Updated dependencies [5d86014]
  - @typesugar/core@0.2.0
  - @typesugar/std@0.2.0
  - @typesugar/testing@0.1.2
  - @typesugar/type-system@0.1.2
  - @typesugar/graph@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/std@0.1.1
  - @typesugar/graph@0.1.1
  - @typesugar/type-system@0.1.1
  - @typesugar/testing@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/std@0.1.1-rc.0
  - @typesugar/graph@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
  - @typesugar/testing@0.1.1-rc.0
