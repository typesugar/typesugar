# @typesugar/core

## 0.6.0

### Minor Changes

- abe0381: The cache of expanded files (`diskCache`, `typesugar run`) notices every change that a file's expansion rested on. It used to give old output after, among others: another value of an environment variable that `comptime` or `cfg()` reads, an edit to the typesugar config, a new file that adds to a global type, a rebuilt macro of a linked package, `pnpm patch`, and an update of a package that only another package imports.

  A file whose macros read the clock or a random number is expanded on every run, because its result can't be compared: `comptime(() => new Date().toISOString())` is now the time of this run. During one run it keeps one value. webpack and Rspack don't keep such a file in their own caches.

  New for macro authors: `ctx.doNotCache("the time")` says the same for a macro that reads such a value with its own code. `ctx.addDependency` is still the way to report a file.

  `docs/PERFORMANCE.md` names the two kinds of change that can't be noticed: what a macro reads with its own code without saying so, and a file in `node_modules` that was edited after the install.

  A `TransformCacheEntry` of `@typesugar/transformer` is now `{ result, record }`: its `contentHash` and `dependencies` are in the record.

- 71fb846: Shorter and clearer output, for people and coding agents:
  - `typesugar expand` prints the statements the macros changed or added, each with its lines in the source. `--full` prints the whole file, as it did before. `--diff` compares the two texts formatted alike, so it no longer lists every re-indented line. `formatExpansions` gives the same diff.
  - When `@derive(Eq)` fails on a `Set`, `Map` or `Record` field, TS9106 gives the declarations to write, such as `/** @impl */ export const eqSetString: Eq<Set<string>> = eqSet(eqString);`. Its help and its fix also reach the contents of an array and a field that can be missing (`at?: Date[]`).
  - A resolution trace lists only the fields that failed.
  - An `@impl` for a type of a library, such as `Eq<Set<string>>`, no longer warns that it has no companion, and a call outside any function that makes an instance (`eqSet(eqString)`) no longer warns that it isn't specialized (TS9602).
  - `expand` and `run` print an error's line and column instead of its offset.
  - The `AGENTS.md` section that `typesugar init` writes is half as long, and says that `===` on a derived type needs `import "@typesugar/std/syntax/eq/ops"`. Run `npx typesugar init` again to update yours.

- 34976a2: The check of the expanded code and the declarations give what a macro computed the type its call has. They read the value,
  whose type can be narrower than the one you see, so `check` and `build` with TypeScript 7.1, and `check --strict`, reported
  valid code: a string key into the `Record<string, number>` that a `comptime` made, `=== true` on a `comptime` flag, a
  property that `includeJson<Config>()` declares and the file lacks. This covers `comptime`, `cfg`, `config.when`, and each
  macro that turns plain data into plain data, such as `includeJson`, `typeInfo` and `fieldNames`.

  So a `.d.ts` now says the type that your editor shows: `export const max = comptime(() => 42)` is a `number`, no longer
  `42`, and `includeJson("./data.json")` without a type argument is `unknown`. Ask for the narrower type where you want
  it: `comptime(() => 42 as const)`, `includeJson<Data>("./data.json")`.

  The value that `cfg` or `config.when` leaves out is checked too, with the macros in it expanded: an error in it is
  reported, and a name used only there counts as used. Its `comptime` calls don't run.

  For macro authors: `checkAsWritten` takes the arguments that an expansion leaves out: `plain` TypeScript, and `unused`
  code, whose macros are expanded for the check. While they are, `ctx.isOnlyChecked` is true.

  With TypeScript 7.1, an error that it finds while it reads `tsconfig.json`, such as `target: "ES3"` or a removed option,
  fails `check` and `build`. It was dropped. The cache of `typesugar run` tells the project's TypeScript 7.1 from TypeScript 6,
  and from another version of 7.1.

- 296e9d4: A call that passes a known instance is now specialized whatever statements the function has: loops, `try`, `throw`, `let`, `switch` and any number of `return`s. Before, TS9602 said that it was skipped, "loop" or "try/catch".

  ```typescript
  function find<A>(items: A[], target: A, E: Eq<A>): A | undefined {
    for (const item of items) if (E.equals(item, target)) return item;
    return undefined;
  }
  find(ids, 7, eqId); // the copy compares with `item === target`
  ```

  - An instance's code keeps the type that the call had (`let r = { kind: "none" } as Shape`), so `typesugar check --check=expanded` accepts the copy. It failed for a `const` before.
  - An `enum` declared in the function no longer takes the place of one with the same name that an instance's method uses.
  - When the function passes the instance on to another one or stores it, TS9602 says "the body needs the instance itself, or calls a method whose code can't take its place".
  - `getInlineFailureHelp` is no longer exported from `@typesugar/macros`: its advice was to avoid loops and the like.

- 1709379: **An instance gives a call its types.** With a `GraphLike<Links, number, Link>`, `nodeList(links)` is a `number[]`. It was an `unknown[]`, because TypeScript worked out the types before the instance was added. A second instance that depends on the first is found too, and so is the type of a callback's parameter: `(e) => e.hours`.

  This changes some errors. For `= implicit()` with a typeclass of several types:
  - An argument of another type than the only instance has is TS9014, which names both types. It was TS9001, "No instance found".
  - A result that is used as another type is TypeScript's error. It was TS9001 or none.
  - A default (`<S, A = string>`) no longer keeps an instance for another type from being used.

  TS9015 warns where typesugar can't do it, because another variable has the instance's name there, for one.

- 716f13c: **A derive uses the instance in scope for a field that is a primitive, a literal, an enum, a brand, an array or a tuple.** With an `/** @impl */` `Eq<string>` that ignores case, `@derive(Eq)` on `{ name: string }` ignores case too, and so do the elements of a `string[]`. It used to write `a.name === b.name`, whatever was in scope. This goes for every typeclass:
  - **With a `Json<string>` of your own, a derived `Json` writes other JSON than before.** What an earlier version stored may not be read back.
  - The warning TS9054 names each type whose code changes. It goes in a later release, so don't skip this one when you upgrade.
  - An instance without a tag isn't used for these fields. Without a tagged one, the code is as before.
  - TS9053 warns when the instance came with an import made for something else. `typesugar fix` imports it by name.
  - TS9052 is the error for two instances that fit equally well. A derive used to say that there was none.
  - TS9109 warns when a type derives std's `Eq` and `Hash`, under whatever name the file imports them, and only its `Eq` uses an instance of yours.
  - **An instance has to stand above the first use that runs while the file loads.** With `caseless` below the type, `User.Eq` used at the top level throws "Cannot access 'caseless' before initialization", where it compared in place before. The help of TS9054 says so when the instance stands below the type.
  - `Ord`, `Hash` and `Show` now derive for a literal, a brand and an enum, and for a tuple with an instance of yours. `Ord` and `Show` also derive for arrays that they refused: `readonly string[]`, `(string | null)[]` and arrays of enums.

  These are refused, because the instance was wrong:
  - `@derive` on a type with a built-in underneath, such as `interface Tags extends Set<string>` (TS9106). `Eq` compared the sizes, and `Clone` gave `{}`. Make the set a field.
  - `@derive(Clone)`, `Debug` and `Json` on a generic type (TS9106), as `Eq` mostly was. Declare an instance for one use of it: `derived<Clone<Box<number>>>()`.
  - An `@impl` tag that names another type or typeclass than the constant has (TS9012). It may name a typeclass that the constant's own extends, such as `Eq<Money>` above an `Ord<Money>`.

  These worked, and are refused too. The message of each has the way out:
  - A union such as `Sku | Id` or `Sku | "none"`, with an instance of yours for only one part (TS9106): nothing tells the parts apart when the code runs. Declare an instance for the whole union.
  - A derived `Json` for a `string | number` field, with a `Json<string>` of yours in scope (TS9106). Declare a `Json<string | number>`.
  - A function that `Clone` has no instance for, wherever the derive meets it: in `derived<Clone<T>>()` (TS9107), in `summon<Clone<T>>()` (TS9001) and in a member of a union with `@derive(Clone)` (TS9106). The copy shared the function with the original, without a message. Only `@derive` on an interface or a class refused it. To share it, say so: `/** @impl */ const cloneRun: Clone<() => void> = { clone: (f) => f };`.
  - `/** @impl Money */` above a constant of type `Eq<Money>`, and a note of one word, such as `/** @impl caseless */` (TS9012). Write `/** @impl */`.
  - `/** @impl Eq<Money> */` above a constant whose type is only assignable, such as `Eq<Readonly<Money>>` or `Eq<{ cents: number }>` (TS9012). Correct the annotation.

  Also fixed:
  - A field whose instance has a name that the derived code uses itself, such as `const a`, is TS9106. The code called the wrong `a` and threw.
  - A derived `Eq` compares the holes of an array: `[, 1]` and `[0, 1]` were equal.
  - A derive or an `@impl` on a type in a function writes no `namespace` there, which `check --strict` refused.
  - `derived<…>()` writes an `/** @impl */` tag in the output and the `.d.ts`.
  - TS9013 warns when a build's `removeComments` drops the tags from its `.d.ts` files. Projects that install the package need them.

- 5258306: Breaking: a derived `Ord` compares the fields of `Omit`, `Pick`, `Record` and other mapped types in the order they are written, and refuses a type for which no declaration gives one.

  The order used to be the one in which the type checker first met the fields' names, anywhere in the program, so an unrelated `type SortKey = "given" | "surname"` could change how a derived `Ord` sorts. `Omit`, `Pick`, `Partial` and the like now have the fields in the order of the type they are made from, and `Record` in the order of its keys: a named union or an enum. `Ord<Record<"y" | "x", number>>` is now an error (TS9106): declare the fields in an interface, or list their names in a type of its own and use that. An interface that extends `Pick<T, …>` or `Omit<T, …>` of its own type parameter `T` is refused too: declare the fields in it. The type of an object literal with a spread has its fields in the order they are written too: `{ ...defaults, priority: 1 }` starts with those of `defaults`, where it used to start with `priority`. The other derives, `fieldNames<T>()` and `typeInfo<T>()` also use the written order where there is one.

- 5648e7a: **Before you upgrade: stop at each release that has the warning TS9054, clear its warnings, then go on.** Some code now uses another instance than it did, or none, and only TS9054 says where. It goes in a later release. In this one:
  1. Run `npx typesugar fix`. It adds the `/** @impl */` tag that your constants now need, and they are used where they were.
  2. Run `npx typesugar check`. What is left needs you: two values for one type, a value from a package, or a derived field that uses a constant for the first time.
  3. In a library, tag the constants that you export for others and don't use yourself. No warning names those. A package built with an earlier version has no tags: declare its instance in your project until its author adds them.

  [TS9054](https://typesugar.org/errors/TS9054) has the details.

  **A type with a `Set`, a `Map` or a `Record` in it derives `Eq` and `Clone` with nothing to declare.** An instance can be written once for every `Set<A>`, as a function with the `@impl` tag. typesugar builds the one a type needs, at any depth: for `Eq<Map<string, Set<Money>>>` it is `eqMap(eqString, eqSet(Money.Eq))`. It also works for `summon` and `= implicit()`. `@typesugar/std` has the functions for its containers, and now for `ReadonlySet`, `ReadonlyMap`, readonly arrays and pairs too, with `cloneSet`, `cloneMap` and `cloneRecord`. Where an instance inside is missing, TS9001 and TS9106 show the way to it. A tag on a function that can't be an instance is TS9012, which says why.

  **Nothing is used without a tag.** A constant with only an annotation, `const eqItem: Eq<Item> = …`, is no longer an instance for `summon`, `= implicit()`, a derive, an operator, do-notation or `match`. Pass it by hand and it needs none. `@derive` and `derived<…>()` need none either. Where nothing is found, the message names the constant that lacks a tag, and `typesugar fix` adds it. With two for one type it leaves the choice to you.

  `===` on a type whose only `Eq` has no tag compares references again. In a generic function, a constant that is declared there, `const E: Eq<A> = make()`, needs the tag too. A parameter doesn't.

  **Which instance is used is one rule for `summon`, `= implicit()`, an instance's method and the fields of a derive:** the best match for the type, then the nearest: the file's own, one imported by name (a default import too), one that came with another import, and last the typeclass's own package. Two that are equal in both are TS9052. 0.5 took the nearest first, so an instance with a tag can lose to a better match, and TS9054 says so. TS9053 warns where an import made for something else decides.
  - `a.equals(b)` and `extend(a).equals(b)` run the instance that `summon` gives, also a generic one (`new Set(["a"])`), or give the same error. An imported instance with an `@impl` tag, long or bare, only says that `a` has the method. In 0.5 an import with a long tag was itself called, before the file's own: TS9054 says where that changes. If no instance fits and the value has the method itself, as a `Record<string, any>` can, that is called. `/** @extension */` on the import still names what is called. On a constant with a type like `Record<string, any>` or `Map<string, any>`, 0.5 called the constant's own method before an imported instance or function for that type. Now the imported one runs, as on any other value, with TS9054. If the file imports a function `equals` for the type as well, `a.equals(b)` is the error "Ambiguous extension method". It was that with a long tag only, and is now with a bare one, with `derived<…>()` and with std's `eqArray` too. Write `equals(a, b)`.
  - An imported instance for a union, `Name<string | number>`, no longer has its methods on a value that is only a `string`: `"a".who()` and `extend("a").who()` are TS9001, as `summon<Name<string>>()` is. Give the value the type of the union, or declare the instance. A value that is narrowed from the union keeps them.
  - If several typeclasses have a method of one name, the best match for the type is called, then the nearest. Two that are equal in both are an error that names the calls to choose from, for `extend(x).m()` too, which took the first. So `extend(7).div(2)` is an error, and so is `extend(5).combine(3)` in a file that imports from `@typesugar/std` (with only `typesugar` imported it is 8, where it threw before): write `semigroupNumber.combine(5, 3)` and `fractionalNumber.div(7, 2)`, or import that instance by name. A `Semigroup` and a `Monoid` for one type don't clash: `p.combine(q)` runs the `Semigroup`'s, and is no longer an error where the syntax of both is active.
  - `a.show()` above the `/** @derive(Show) */` of its type is TS9001 where the call may run first, such as in a function that is handed to another. It built, and worked if the call ran later. Move the type up.
  - `extend(a).equals(b)` that finds two equal instances, or one that isn't there yet, is that error. It no longer calls an imported function named `equals`.
  - With the syntax module imported, `check` took a method of an instance that the file declares for its own type for an error. It doesn't now.
  - The companion of an interface that its module exports with `export default`, or that another module exports with `export type { Money }`, is found where it can be imported. If the type's own module exports it only as a type, `interface Money {…} export type { Money }`, a method is an error that says so, also through `export { Money } from "./money.js"`, which built and failed when the program loaded.
  - A typeclass with two types, `Conv<A, B>`, is compared for both: one instance is a better match if it is at least as good for each type and better for one.
  - An instance that the typeclass's package exports in a namespace, `TC.eqMoney`, is compared with its other exports. It was used only if nothing else fitted. So `eqMoney` and `alt.eqMoney` of one package are TS9052 now: import `eqMoney` by name, or declare one that is `alt.eqMoney`.
  - An instance for a wider type serves a narrower one everywhere: `Eq<number>` serves an enum of numbers, and `Clone<number>` now does too.
  - A derived `Clone` no longer copies a field with the instance of a type that is only similar, which could lose fields. TS9054 names the field.
  - One fix changes what is used without a warning, because the old answer was wrong: `summon<EqBox<number>>()`, with `type EqBox<T> = Eq<Box<T>>`, finds the `Eq<Box<number>>`, not the `Eq<number>`.
  - Where 0.5 derived an instance in place, with the warning TS9009, and one in scope fits now, that one is used without a TS9054.
  - With a type argument that is a literal or a template type, `copy<"s">(x)`, `= implicit()` no longer takes the instance for `string` if the typeclass returns its type, as `Clone` does. That is TS9001.
  - A second type `null`, `undefined`, `never` or `[]` needs an instance that gives it: `= implicit()` for a `Codec<User, null>` no longer takes a `Codec<User, string>`. That is TS9001, also where the `null` comes from a default (`B = null`), from where the result goes (`const x: null = codec(user)`) or from what a callback takes. `codec(user, null)` still takes it, where the type is that of an empty argument.
  - An optional field `a?: X` uses the `Eq<X>`, and no longer an `Eq<X | undefined>`. With only the second, the derive is an error that names the `Eq<X>`: TS9106, or TS9101 where `X` is a function.
  - A constant with only a long tag, `/** @impl Eq<string[]> */ const words = { … }`, is now used by `summon` and a derive too, not only by `= implicit()`.
  - A project that can import only `typesugar` finds std's instances through `typesugar/instances`. Any package that re-exports typeclasses can have such an entry.
  - An import that typesugar adds from a package goes before the file's first import of a project file, so files that import each other can call each other while they load.
  - `eqSet` and `eqMap` are faster: about five times on three equal elements.
  - For macro authors: `ctx.declareOnce(container, key, label, declare)` puts one declaration at the start of a block or file, which several expansions share.

- 58290bb: **A published function gets its instance.** A call of a package's `shown<A>(a: A, S: Show<A> = implicit())` left the instance out without a message, and the function threw when it ran: a `.d.ts` has no default values, so nothing said that the parameter is to be filled in. `typesugar build` and tsup with `withTypesugar({ dts: true })` now declare it as `S?: Implicit<Show<A>>`, and calls of such a function are filled in as those of your own are. A package that was published before has to be built again.

  **`Implicit<T>`, exported next to `implicit`,** is the type of such a parameter where it can't have a default: `type Print = <A>(value: A, S?: Implicit<Show<A>>) => void`, an interface or an overload. If something other than typesugar makes your declarations, write it in the source: `S: Implicit<Show<A>> = implicit()`.

  **`new` fills `= implicit()` in.** `new Walker(graph)` and `super(graph)` get the instance for a constructor's parameter, as calls do. They threw when they ran. Where no instance is found, that is TS9001, and where only a constructor's implementation has the parameter, not the overload that is called, that is an error too.

  An `undefined` that is passed for such a parameter of a published function is an error, as it is for one of your own.

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- a823361: **"No instance found" says where one is.** TS9001 now names an instance that the file doesn't import, with the import as a fix: in another file of the project, or in another entry of the typeclass's package, such as `graph/links` for a typeclass of `graph`. In a generic function it says which parameter to add. It says when an `@impl` isn't a tag because it comes after other text on its line, with a fix. Where nothing says the type, as in `new HashSet()`, it asks for the type argument. It no longer suggests `@derive` for a typeclass that can't be derived.

  **More places where `implicit()` would throw are errors:**
  - TS9016: a default that no call can fill in, such as `{ S = implicit() }`. It is reported where the function is declared, so a library finds it before its users do. Before, each call was an error, and in another package none was.
  - TS9017: `undefined` passed for such a parameter. This was TS9999.
  - TS9018: the function used as a value of a type without the parameter, as in `const print: (n: number) => string = log`, for a `log(value, S = implicit())`, or `promise.then(print)`. This passed the check and threw when it was called. The fix is a function that calls it, `(n) => log(n)`, and `typesugar fix` writes it. For an argument, and for a variable or member that can change, it is only offered. A function inside another value is found too, as in `const api: Api = table`, and so is a class with such a constructor, as in `make(HashSet<number>)`. `[1, 2].map(print)`, where `map` passes an index for the instance, says this in place of TypeScript's TS2345.

  **fp's, math's and sql's functions that make an instance are found**, such as `getOptionEq` for an `Eq<Option<number>>`, `moneyOrd` and `Meta.array`. `List`'s have to be passed still: an empty list is `null`, which such an instance can't be for (TS9012).

  **math's `normedNumberArray` and effect's `effectOptionMonadError` are found too.** They had no tag.

- 0ec06cf: `@adt` is removed. TypeScript didn't know the constructors and guards it generated, so `check` and `build` refused a program that used them.

  Write `@derive(Destructure)` on a union whose members have a tag field instead. It generates a constructor for each member, which is a pattern in
  `match` too:

  ```ts
  import type { Destructure } from "@typesugar/std";

  /** @derive(Destructure) */
  type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };

  const c: Shape = Circle(5); // { kind: "circle", radius: 5 }
  ```

  For a guard such as `isCircle(s)`, compare the tag: `s.kind === "circle"`. A member can't be represented by `null` any more, as
  `@adt { Empty: null }` did. An `@adt` tag that is still there does nothing.

  `@typesugar/macros` no longer exports `adtAttribute` and `deriveAdtTypeRewrite`.

- 480a070: A call to a function that returns a registered `Result` type is no longer rewritten where an `Option`, `Either` or `Promise` is expected.
  No typesugar package registered a `Result`, so this changes nothing unless a macro package of yours called `registerResultSource`. Convert the
  value where you use it instead.

  These exports are gone:
  - `@typesugar/macros`: `registerResultSource`, `getResultSources`, `resultSourceKey`, `registerResultAlgebra`, `getResultAlgebras`,
    `resultAlgebraKey`, and the types `ResultSource`, `ResultAlgebra` and `DeclarationRef`.
  - `@typesugar/fp/macros`: `optionResultAlgebra` and `eitherResultAlgebra`.
  - `@typesugar/std/macros`: `promiseResultAlgebra`.
  - `@typesugar/transformer-core`: `tryReturnTypeDrivenSpecialize`, `specializeForResultAlgebra`, `rewriteResultCalls` and
    `getContextualTypeForCall`.
  - `@typesugar/core`: the type `KeptImport`, and the `imports` option of `eraseTo`.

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

- c4cedd3: **A generic instance can be for several types.** `mapLookup<K, V>(): Lookup<Map<K, V>, K, V>` is found for a `Map<string, number>`, and TypeScript checks the other types at the call. The first type has to mention every type parameter.

  **A generic instance can be for every type under a bound.** `zodParser<S extends ZodType>(): Parser<S, output<S>>` serves each class that extends `ZodType`. An instance for the type itself comes before it, and a narrower bound comes before a wider one. A bound that nearly every type meets, such as `{}`, is TS9012.

- ab0188c: `?.` before a call that typesugar rewrites means what it means in JavaScript. `user?.label(suffix()).trim()`, with an extension `label`, became `label(user, suffix()).trim()`: the `?.` was dropped, so the extension ran on `undefined`. Now a missing `user` gives `undefined`, and neither `suffix()` nor `.trim()` runs. The value before the `?.` is evaluated once, and `await` and `yield` work in the arguments. The same goes for typeclass methods and for the methods of `@opaque` types.

  What can change in a program that has such a call:
  - The type of the result gains `undefined` in `check --strict`, the editor and `.d.ts` files (plain `check` doesn't look at the result of an extension call, with or without a `?.`). A new error there points at a value that can be missing.
  - An extension that takes a missing value itself (`(u: User | undefined) => …`) isn't run after a `?.` when the value is missing. Call it as a function: `nameOr(user, "nobody")`.
  - A new error, TS9233, where the `?.` can't be kept: a missing value that is the same as an erased one at run time (`Option<User> | null`, where `None` is `null`; use `undefined`), and a method called through parentheses around the chain (`(user?.profile().save)()`).

  A method call after `?.` on an `@opaque` type (`order?.total.plus(tax)`) was left as it was, with TS9228. It works now.

- 077a996: In a project on TypeScript 7.1 or later, macros can ask the project's own type checker instead of TypeScript 6's: set `checker: "project"` in typesugar's configuration. It applies to `typesugar build`, `check`, `watch`, `fix` and `expand`, and is off by default. A question TypeScript 7 can't answer is an error, TS9706.
- 7c321b9: A call that isn't specialized (TS9602) is information now, not a warning. The code is right and there is usually nothing to change, so `build`, `check`, `run`, `watch`, the bundler plugins, `node --import typesugar/register` and `tsc` with ts-patch don't report it. `typesugar expand` prints it, and the editor shows it as a hint at the call. If `tsc` with ts-patch failed only because of TS9602, it passes now.
  - It isn't reported for a parameter that takes no instance, such as in `console.log(ordNumber)` or `Object.hasOwn(fields, key)`.
  - `// @no-specialize-warn` is removed. There is no warning to turn off, and one left in your code does nothing. `// @no-specialize` works as before.
  - The rule is for every diagnostic of severity `info`, a macro's own too: `expand` and the editor show it, and a build doesn't. It was reported as a warning.
  - For code that uses the API: `severity` of a `TransformDiagnostic` can be `"info"`, `onDiagnostic` isn't called for information, and `createMacroTestContext`'s `warnings` don't include it.

- 210ad31: **A ts-patched `tsc` and `tspc` read typesugar's JSDoc tags.** The `tsc` command skips most JSDoc comments, so `/** @derive(Eq) */`, `@extension` and `@opaque` did nothing there without a message, and an instance with `@impl` was not found. The transformer now asks ts-patch to have all JSDoc read, also with `--watch` and `-b`.

  **TS9709** is an error where `tsc` has read the files before that: in a `--watch` that was running when you added the plugin to `tsconfig.json`, and with `tsc -b` when a project without the plugin is built first. Start the watch again, or add the plugin to every project. If the project has a `.tsbuildinfo` file, then also build once with `tspc -b --force`, or delete the file.

  ts-patch 3.3.0 is the oldest version that can patch TypeScript 6.

  **After you upgrade, build once with `tspc -b --force`, or delete the `.tsbuildinfo` files**, if you build with `tspc` and `-b`, `incremental` or `composite`. TypeScript doesn't build a project again whose files are the same, so its output stays without the derives and instances that it lacked.

- ab9df75: Three caches that nothing used are gone, with their options:
  - the cache of macro results: `cacheable` in a macro's definition, `cacheDir`, `MacroExpansionCache`, `ctx.expansionCache`, `saveExpansionCache` and `getExpansionCacheStats`. No macro of typesugar's set `cacheable: true`, so nothing gets slower
  - its second level for derived instances
  - a layer of preprocessed text in `TransformCache`, with its methods, `PreprocessedCacheEntry` and `preprocessedCount` in the statistics. `createTransformCache()` is `new TransformCache()`

  These go too: `TransformCache.updateDependencies`, `isHasherInitialized`, `TransformerState`'s `expansionCache`, `save()` and `getStats()` (its only option now is `verbose`), and `fromCache` on `ExpansionRecord` and `recordExpansion`.

  `cacheable` and `cacheDir` are now errors in TypeScript code. `typesugar fix` removes them, except one whose value is a call, such as `cacheDir: path.join(…)`. In a tsconfig, `cacheDir` is ignored: delete it. A macro package that was built with `cacheable` still works. `.typesugar-cache/expansions-*` folders can be deleted.

  The cache of expanded files (`diskCache`, `typesugar run`) stays.

### Patch Changes

- 24501d1: A method call on what an extension call returned is rewritten in more cases. These were left as method calls, which failed at run time, and `check` said nothing about most of them:
  - a chain of extensions declared in the same file: `[1, 2].addTo(1).addTo(2)`
  - an extension called on a part of the result, or on what a method of its own returned: `users.sortBy(byAge).slice(1).chunk(2)`, `"a".toTeam().name.shout()`, `(await id.load()).name.shout()`
  - a method of an `@opaque` type: `[1, 2].firstOption().map(f)`

  Which method runs goes by the declared type of the value. `moneys.take(2).first()!.clone()` calls the money's own `clone`. So does `items.firstOf().label()` where the result is declared as a type parameter: it called the extension `label` before. When `"a".toTeam().owner` is declared as `{ id: number }`, `"a".toTeam().owner.label()` now calls the extension `label` for that type, though the owner may have a `label` of its own. The [extension guide](https://github.com/typesugar/typesugar/blob/main/docs/guides/extension-methods.md#chains-through-generic-extensions) has the details.

- 09dfd19: In a project on TypeScript 7.1 or later, the project's own TypeScript checks the expanded code and writes the JavaScript and `.d.ts` files, for `typesugar check`, `build` and `watch`, for `emitDeclarations()`, and for the bundler plugin's `strict` check. Macros still run on typesugar's TypeScript 6.

  There, these always make the check that `--check=expanded` makes: errors that only the source as written has are no longer hidden by rules, and errors in the expansion that the default check missed are reported. Projects on TypeScript 6 or 7.0 are checked as before. A file with no macro can now use syntax TypeScript 6 doesn't know, such as `import source`.

  The expanded check also reports an import that leads nowhere when a macro removed the import from its output.

- 044ed5c: In a project with `"module": "commonjs"` and bundler resolution, its default, methods of an `@opaque` type from a package (`Option`'s `.map()`, for example) are erased again. They were left in the output without an error, and the program failed at run time. With `"moduleResolution": "node10"` each call is an error (TS9228).
- 643ed99: The check of the expanded code (`check --strict`, `--check=expanded`, and `check` and `build` with TypeScript 7.1) no longer
  reports errors about valid `compose` and `pipe` calls:
  - `compose(f, g)` gives the function it makes a parameter type, the one `g` takes, and optional where `g`'s is. Without it,
    that was TS7006, "Parameter implicitly has an 'any' type". Where `g` takes nothing, the parameter is an optional `any`.
  - `compose` takes functions with no parameter, or more than one, as it does as written. That was "Expected 0 arguments, but
    got 1" (TS2554).
  - `pipe(…)` is read as the call you wrote, so `pipe(1, () => 3)` is right, and the same for `compose(…)` in a JavaScript file, which
    can't hold the types.
  - An error about a whole expansion is reported at the call it came from, not at the first name in it, so an `@ts-expect-error`
    above a call that takes a `compose(…)` or `pipe(…)` over several lines finds it.
  - An error about an argument without a name in it, such as `() => {}`, is reported at that argument, also in a call of an
    extension method, and in the editor.
  - `pipe(cents, show)`, where `show` takes any object with a `value`, is reported as reading an `@opaque` value as an object
    (TS9230), as `show(cents)` is. So is any other call that hands a value on to a function beside it. An overload, or a type
    in a union, that takes the value makes the call right.

- 660dbac: Calling another file's function through a namespace, `lib.shown(x, eqNumber)` with `import * as lib` or `Inner.shown(x, eqNumber)` with an imported `export namespace Inner`, could give JavaScript that didn't parse, or that had other strings and numbers than the source, with no error. Such a call now passes the instance, as a call of any imported function does. `typesugar expand` says so (TS9602).
- b6373a1: - `seq:` and `par:` pass over an instance that has the name of the bind's type but is for another type. With two libraries' `Option` in one file, each gets its own instance, also in a parallel group inside `seq:`. An instance for a type function serves each member of the type it makes, so a bind typed `None<never>` gets the one for `Option`.
  - `@impl Functor<LookupF>` takes a type function that isn't named after its data type, such as `interface LookupF { __kind__: unknown; _: Option<this["__kind__"]> }`. It was TS9305.
  - The help of TS9225 names `@typesugar/effect/syntax/do` for Effect's `Option` and `Either`, where it named `@typesugar/fp`. It names a module only when that has an instance for the bind's type.
  - `par:` reports TS9225 when nothing in scope combines the binds and their type has no `map` method. It wrote calls of `.map` and `.ap` that failed when the program ran.
  - `@do-instance-module` reads a scoped package's name, such as `@typesugar/fp`. The tag did nothing with one. It counts for the instance that it is on, and no longer for others of the same type.
  - `pow` no longer computes a square it doesn't use, the largest number it made.
  - An instance that `seq:` or `par:` calls by name, and that its module doesn't export, is an error. The name was left undefined, or taken from `@typesugar/fp` when the type was called `Option`, `Either`, `List` or `IO`.
- 3d59791: Do-notation compares the type of a bind with the built-in types by declaration, not by name. A class of your own, or of a library, that is called `Array`, `Promise`, `Iterable` or `AsyncIterable` no longer gets std's instance for the built-in one, also when it extends it:
  - In `par:`, its own `.map` and `.ap` are called. The output was `Promise.all(…)`, or read the value as an iterable, also when the class had an instance.
  - In `seq:`, it needs an instance, as every other class does: without one it is the error TS9225. It passed when the class happened to have the methods that std's instance calls, such as `then`.

  A bind whose type is an alias:
  - An alias of a union of promises, such as `type Loaded = Promise<number> | Promise<string>`, is served by std's instance for `Promise`, and an alias of an object type, such as `type Task<A> = { run(): A }`, by your instance for a tag `TaskF`. Both were errors.
  - An instance for the alias itself comes before one that only covers it, also a nearer one, and however the bind is written. For `a << Task.load()`, which returns `type Loading = Task<number> | Task<string>`, that is your `FlatMap<Loading>`; it was `FlatMap<Task>`.
  - `par:` over an alias with a static-style `FlatMap` of its own no longer combines through a `ParCombine` for the one class that all its members are. With your `FlatMap` for an alias of a union of Effects, it called `Effect.all`. It now chains through your instance, one bind after the other, unless there is a `ParCombine` for the alias or for a union that covers it.

  Two new diagnostics for a `ParCombine` with an `all=`:
  - TS9234 (warning): a `par:` block doesn't use a `ParCombine` in scope that may be meant for its binds. They are usually chained instead, which keeps only the first error. It happens with one for a tag, such as `ResultF`, when the binds go by the name of an alias, and with the last case above.
  - TS9235 (error): a bind in `par:` can hold a value that the `ParCombine` isn't for, such as a bind typed `Task<number> | Failed` with a `ParCombine<Task>`. Its `all` crashed on that value, or went on with it as if it had succeeded. Declare the instance for the whole union, or turn the value into a `Task` in the bind. A type that has every member that `Task` requires counts as one, and nothing changes for `Promise`.

- 0d73ec4: More of what do-notation left without a message:
  - TS9235 (error) is for `seq:` too: a bind that can hold a value the `FlatMap` isn't for, such as one typed `Task<number> | Failed` with a `FlatMap<Task>`, when the instance's functions get the value (`style=static`). They crashed on that value, or went on with it. It is also reported where `par:` chains through such a `FlatMap`. This can stop a program that worked: if the functions handle the other type already, name the union (`type Loading = Task<number> | Failed`) and declare the instance for it, `@impl FlatMap<Loading>` in place of `@impl FlatMap<Task>`.
  - TS9234 (warning) is also given for a `ParCombine` for a tag that is named through a namespace import (`ParCombine<Tags.ResultF>`), and for one of your own for `Array`, `Promise`, `Iterable` or `AsyncIterable` that has no `all=`: `par:` uses its own output for those types.
  - TS9225 names the type as TypeScript shows it. It named only the first member of a union, the object that the bind calls a method of (`api` for `api.load()`), or `__object`. For a type without a name it says to give it one.
  - A bind that is a union of a class of your own called `Promise` or `Array` is TS9225 when it has no instance. It got std's instance for the built-in type, and the program failed when it ran.

  An `@impl` tag may name its type through a namespace, for every typeclass. An instance with `@impl Eq<Shapes.Point>` and no annotation is found for that type wherever one is looked for: by `summon`, `= implicit()`, a derived instance of a type with such a field, and an operator, so `===` on two `Shapes.Point`s now calls it where the file has imported the operators of `Eq`. It was passed over, mostly for a derived one. Do-notation compares such a type too:
  - `FlatMap<Lib.Task>` is for that `Task`, and for no other type of the name. A tag that names no type still serves only the type that it is in the namespace of, as `Option.OptionTypeLambda` does `Option`.
  - Every instance for the bind's own type counts alike, whatever its tag calls that type: `FlatMap<Lib.Task>`, `FlatMap<Task>`, or `FlatMap<T>` with an `import { Task as T }`. The nearest is used, and two as near are an error that says they are ambiguous. One that uses the type's own name was taken first, also from another file.
  - A generic interface is a type of its own: with `@impl FlatMap<Task.Kind>` for an `interface Kind<A>`, a bind typed `Task` is now TS9225. Write `@impl FlatMap<Task>`.

- 8663db1: Do-notation whose binds hold different types passes `typesugar check` and `typesugar build`, which reported errors in correct programs:
  - `par:` with two or more binds over a type with its own `.map` and `.ap` was TS7006, "Parameter 'b' implicitly has an 'any' type". Without `strict`, `b` was `any`, and a wrong use of it was not reported.
  - `par:` over arrays or iterables, such as `par: { n << [1, 2]; s << ["a"]; }`, was TS2769. The output is now `as.flatMap((n) => bs.map((s) => …))`, where it was a `reduce`. Like `seq:`, it reads the array of a later bind again for each item of the ones before it, so a `yield:` that adds to that array sees what it added.
  - In a parallel group inside `seq:`, each name had the type of all of them together, such as `string | number`.
  - `seq:` over an `Iterable` or `AsyncIterable` gave each name the type `unknown`.

  A name that an enclosing block binds is no longer taken for an outer variable of that name. In `seq: { t << load(); u << (seq: { v << t.inner; } yield: v); }`, the inner block called the instance for the type of the outer `t.inner`, when there was one. It now goes by what `t` is bound with, so `v << t` works too. Where that can't be told, the output is as it was, with a warning. Where the inner value's own type has no instance, such as a subclass of `Promise`, the block is now the error TS9225, as it already was without the outer variable: declare the value as the type that has one.

  The same goes for `= implicit()`: `show(t)` in `seq: { t << users; }` took the instance for the type of an outer `t`, and `check` passed when TypeScript accepts one type for the other. It now takes the one for the type of the bound `t`, or, where that can't be told, the same as before with a warning. Where the bound value's own type has no instance, the call is the error TS9001: an `Admin` with only a `Show<User>` in scope, as for any variable of that type. Such a call gets no specialized copy where the copy would have the outer variable's type.

  A `readonly T[]` is an array in `seq:` and `par:`, and gets the instance that a mutable array gets. It was TS9225 in `seq:`, and TS2339 in `par:` with two or more binds. Where a `FlatMap` or `ParCombine` for `ReadonlyArray` is in scope, readonly arrays never use the ones for `Array`, so declare both if you use both blocks. Two results of `par:` change, both to what a mutable array gives:
  - With one bind, it called `.map` on the readonly array. It now uses your own `ParCombine<Array>`, if you have one: declare its parameters `readonly`, or the call is a type error.
  - If you added an `ap` method to `Array`, `par:` over readonly arrays called it. It now gives the cartesian product.

  Of a type with two type arguments, such as `Result<A, E>`, a bound name now has the type that the value's own `map` passes. In a function with a `Show<A>` and a `Show<E>` parameter, `= implicit()` takes `Show<A>` for it, where it took neither.

  `seq:` and `par:` also call an instance that its module exports under another name (`export { box as boxFlatMap }`), as the default, or in a namespace. The output used the name it is declared under, which the file didn't have.

  A second bind of `par:` is still TS7006 where its type can't be told or written: when it calls a generic function with a name that an enclosing block binds (`c << Box.of(x)`), or is itself a comprehension, inline or stored in a variable. State its type: `c << (Box.of(x) as Box<number>)`, or `c << (<Box<number>>stored)` for a name, as TypeScript can't parse `<< (stored as Box<number>)`. The error for a bind whose type isn't known suggests a form that parses.

- 7a99794: More errors in a file that a macro changed are at their place in the source.
  - **`typesugar build`** gives an error of a declaration (TS4060, TS4094) at its line in the source. It gave the line of the expansion.
  - **`check --strict`** gives an error about `a` in `a.equals(b)` or `a + b` at `a`. It could be at `b`, or at another name on the line. The editor can now rename `a` there, and go to its definition.
  - **`check --strict` with `noUnusedLocals`** reports one unused name of several (`import { used, unused }`, `const used = 1, unused = 2`) at that name, and no longer says that all of them are unused. An import that only the tag of a failed `@derive` names isn't reported beside the failure. An unused import is reported where a tag names another type of its name, such as `@impl Show<Item>` in a namespace with an `Item` of its own.

- 4ecb6ed: What follows `extend(value).method()` is called on its result. `extend(point).next().text()` became `text(point)`, without the call of `next`, and `extend(point).show().toUpperCase()` threw at run time. Another extension can follow, as after `value.method()`.

  `extend(point).show()` calls the method of the instance also in a function or class above the `@derive(Show)` of the type in the same file. With an imported function `show`, it called that one there.

  A macro can now say `chainable: "first"` to take only the first call that is chained on its own.

- 5f68c3a: A generic extension is also called on a value with a method that returns a `Record` of its own type parameter, such as `groupBy<K extends string>(f: (a: A) => K): Record<K, A[]>`. With `@typesugar/std/globals`, that includes every class that extends `Array`.
- 7038d55: An imported generic function can be called as a method on a value that fits its first parameter by its members. This used to need an array, or a value of the very interface or class that the parameter names. With `first<A>(self: Iterable<A>)`, `new Set([1]).first()`, `"abc".first()` and the same call on a class with a `[Symbol.iterator]` were the error TS2339, although `first(value)` was right.

  A function that now fits can also change what an existing call means:
  - With `total(self: readonly A[])` in one namespace import and `total(self: Iterable<A>)` in another, `[1].total()` is now the error that the method is ambiguous. Call the one you mean: `Arr.total([1])`.
  - An imported `equals<A>(self: { x: A }, …)` now comes before the `equals` of `@derive(Eq)` for a class with an `x`, as an imported `equals(self: { x: number }, …)` did already.
  - A generic function of the file itself comes before an imported one, as every function of the file does. With `/** @extension */ function first<A>(self: Iterable<A>)` in the file, `"abc".first()` runs that one, where 0.5 called an imported `first(self: string)`. TS9054 says where.

- 6e4e51d: Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

  With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

  An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

  For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.

- 396ed76: `x.f(y)` is always `f(x, y)`: TypeScript is given the function call to check, for every extension that is called as a method. The types, the errors and the code are the function call's.
  - An extension with an `= implicit()` parameter gets its instance. `point.same(other)` became `same(point, other)` without the `Eq` instance and threw at run time, though `check` and `build` had reported nothing. That includes a call after a `?.` and a method of an `@opaque` type.
  - An extension that is a type guard or an assertion narrows: after `if (pet.isCat())`, `pet` is a `Cat` in `check`, `build` and the editor too. Only `check --strict` knew that before.
  - The type of an extension call is known wherever its result goes. `for (const u of users.sortBy(byId)) u.name.shout()`, `users.mapAll((u) => u.name.shout())` and a call on a value that another file exports now call `shout`. They were left as written with a warning, and failed at run time.

  What can need a change in a project:
  - `typesugar check` and `build` report a wrong argument of an extension call, and a wrong use of its result (`const n: string = p.size()`). Only `check --strict` did before.
  - `money.pick(["clone"]).clone()` calls the value's own `clone`, because the type `Pick<Money, "clone">` has one. It called an extension `clone` before.
  - A call on a value of type `never` calls the extension, also when the value has a method of that name when it runs. It called the value's own before.
  - `check` and `build` report an extension that is called as a method on what a comprehension gives (`list.length.plus(1)`, after `const list = seq: { ... }`), which failed at run time. Give `list` a type annotation, or call the extension as a function.
  - In `(user = find())?.label(user.name)`, `check` and `build` report that `user` is possibly `undefined`, as `check --strict` did. Set `user` on a line of its own.
  - `named.show().shout()`, an extension called on what a typeclass's method returns, is an error where typesugar can't tell the type of the value. It was a warning, and the call failed at run time. Call the extension as a function, or give the value a variable with a type annotation.
  - A call of an `@extension` object that runs above the object's declaration is TypeScript's error (TS2448), and not typesugar's.
  - A macro of your own that shows its argument with `node.getText()` gets the function call, `same(point, other)`. The new `sourceTextOf(node)` from `@typesugar/core` gives the source as written. typesugar's own macros use it.

  Where TypeScript can't be given the function call, a method call that needs an instance is an error that says what to write instead: under a ts-patched `tsc` and in the `@typesugar/playground` package, on a value whose type only typesugar knows, after `extend()`, and after a `?.` in a JavaScript file.

  Also fixed:
  - An extension can be called on what a macro returns, such as `comptime(() => "a").shown()`.
  - `super.f(x)` for an extension `f` is TypeScript's error (TS2339). It compiled, and threw at run time.
  - An import that typesugar adds no longer takes the name of a global that the file uses. With a method `isNaN` on an `@opaque` type, `isNaN(1)` in the same file ran that method's function.
  - The source maps of `build` and `watch` lead to the source as written in a file with labels (`seq: { ... } yield: { ... }`) or `F<A>`. What came after one on its line had the wrong column.

- 51a402e: The check of the expanded code (`check --strict`, `--check=expanded`, and `check` and `build` with TypeScript 7.1) and the
  declarations read a call of an instance's method as you wrote it. The body that takes its place is only in the
  JavaScript. It could have another type than the method, or be an error by itself:
  - `S.formatter(n)()` was "Expected 1 arguments" (TS2554) where the method returns `(width?: number) => string` and its
    code `(width) => …`.
  - `E.equals(OK, GONE)` was "no overlap" (TS2367), for two constants.
  - A parameter that only the method gives a type to had none (TS7006).

  In a JavaScript file, which can't hold types, that check doesn't report a generated parameter without one.

- ed0eab2: **The variable of a kept instance has a type that is right where it is written.** typesugar keeps an instance that a function makes, such as `eqSet(eqNumber)`, in a variable of the file. Two of those variables were wrong:
  - For a type that has itself in it, such as a Zod schema with a getter, the variable's type ended in `any`. What such a call gave was then `any` too, so `check` missed errors in what was done with it. Such a type can't be written, so there is no variable now: the instance is made at each use.
  - In a JavaScript file the variable had a type, which is a syntax error there. It is now in a comment: `/** @type {Eq<Set<number>> | undefined} */`.

- f203f40: `this.show()` in a class runs an `/** @impl */` constant for the class, as `x.show()` does outside it. Before, only a `@derive` was found there, and with a constant it was TS2339.
  - `User.show(x)`, on a class whose instance is a constant, is no longer TS2339. It ran before.
  - A method call that nothing gives has its TS2339 also where the type has the tag of a `@derive` and no companion, as in a `declare namespace`. It passed, and failed when it ran.
  - Removed, because nothing used them: `getTypeclassesForMethod` and the type `SyntaxEntry` (`@typesugar/macros`, `@typesugar/typeclass`), and `isMethodSyntaxActivated` of the resolution scope (`@typesugar/core`).

- 916080b: Under `"moduleResolution": "node10"`, a call of a method that an `@opaque` type from a package has (`Option`'s `.map()`, for example) is an error in every check and build, TS9228. It was left in the output without one, and threw at run time: that setting doesn't read a package's `exports`, so unless the main entry exports the method's function, typesugar finds no module to import it from. The error names the settings that work for a CommonJS project: `nodenext` or `node16`, or `bundler` with `"module": "commonjs"` from TypeScript 6 on.
- e5761c2: A call of an `@opaque` type's method works when no file of the project imports the package that declares the type, as when another package returns the value. It becomes a call of the type's function, imported from that package, or by a relative path from a `.d.ts` of the project. It was left as written, which fails when it runs.

  The import is chosen for each file that makes such a call. One could import another copy of the package than the value came from, or a name that leads nowhere from that file. A result kept by `typesugar run` or a bundler is made again when an install changes where the import leads.

  When there is no function to call, the call is an error, TS9228, that says why and what to do. Either the file can't import it (add the package to the dependencies, install one copy of it, or export the function from one of its entries), or the value is of a union that no single function takes. For a package that is linked into `node_modules` the first was TS9999.

- 0adc945: An operator on a name that a `seq:` or `par:` block binds uses the typeclass instance for its type:

  ```ts
  const same = seq: {
    a << findPoint(1);
    b << findPoint(1);
  } yield: a === b; // now `Point.Eq.equals(a, b)`
  ```

  It was JavaScript's own, without a word: `===` compared references, `<` was false, and `a + b` made a string. An outer
  variable with the name of a bind no longer decides which instance is used.

  Where the left operand's type isn't known and
  an instance may be meant, as for a comprehension's result (`points[0] === p`) or a name that a `match` arm binds, the
  new warning TS9238 says that the operator is JavaScript's own, and how to state the type.

- df37fd6: A file is expanded again when a package that so far only another package could import gets a link in the project's own `node_modules`, as in pnpm's layout, and no package manager's list says what is installed. `cash.doubled()` on an `@opaque` type of that package stayed a method call in cached output, and `summon<Label<string>>()` stayed an error, also in `typesugar watch`, until the file was edited. `watch` notices the link at the next change, or at once if a file imports the package.
- 94b44fd: The expanded code keeps the parentheses it needs when a call is replaced by the body of an inlined function:
  - Under `as` and `satisfies`. `f(a, b) as T`, where `f` is inlined to `a ?? b`, was printed as `a ?? b as T`, which
    asserts `b` alone: a wrong error, or, in `if (f(a, b) as number > 9)`, a wrong program from `typesugar run`, a bundler
    plugin or TypeScript 7.1.
  - Around a `<` with a `>` after it in a list of arguments or elements. `g(less(n, m), greater(m, (n + 1) * 2))` was printed as
    `g(n < m, m > (n + 1) * 2)`, which reads as a call with type arguments.
    A bundler that parses the JavaScript as TypeScript, such as esbuild and Vite, read `g((a < b) as boolean, c > (d))` that way
    too, also as you wrote it.
  - Around a unary operator left of `**` or after a `-`, also under an assertion (`-(negate(n) as number)`), and an `in` at
    the start of a `for` header. Here TypeScript 6's JavaScript had the fault too.

- d6bb5ef: Four macros and methods that went wrong without an error:
  - A value of your own named `macro` keeps its members. `macro.comptime(f)` was always taken for typesugar's `comptime`. If you wrote it for that, use a namespace import: `import * as macro from "typesugar"`.
  - `ops.same(1)`, with `ops: Record<string, (n: number) => number>`, calls the entry `same`, also in a file that imports a function `same`. So does a member of type `any` or `Function`: `{ same: any }`. An entry that can't be called, and one of a `Record<string, any>`, still leaves the call to the extension. A typeclass instance for the type of `ops` still comes first. TS9054 warns of each call that ran the function in 0.5: write `same(ops, 1)` for that.
  - A decorator through a namespace counts: `@C.invariant(…)` after `import * as C from "@typesugar/contracts"` runs, and one that was removed (`@T.derive(Eq)`) is the error TS9232. `@config.when("debug")`, which never did anything, is the error TS9232, which says to write `/** @cfgAttr("debug") */`.
  - A method of an instance that uses `config.when(…)` is no longer inlined with that call left in it.

- db1e227: A specialized copy of a function (a call that passes a known instance) is now right in cases where it wasn't:
  - A function that is declared with `let`, or assigned to later, isn't copied. The copy ran the old function.
  - A copy goes to the top of the module, as a function declaration, and calls with the same instances and types share it. For a call inside a function it was created on every run.
  - The types of the call replace the function's type parameters in its body too, so `typesugar check --check=expanded` no longer reports "Cannot find name 'A'". A function that uses a type, a variable or a helper that can't be reached from the top of the module isn't copied, and neither is one with overloads, or one that tests the type of a value (`typeof x === "string"`).
  - A method that has a helper with the name of a parameter of the function no longer calls that parameter.
  - `equals: () => true` is inlined as `true`.

  A package's instance is now always passed, also when the package ships its `.ts` source: its code stays in the package, so a new version or a patch takes effect. Before, that depended on whether TypeScript found a `.ts` or a `.d.ts` file. A method called on such an instance stays a call. For a hot path, declare the instance in your own source.

  `createHoistedSpecialization` returns a function declaration, and takes an arrow function.

- 38e448b: `@typesugar/std` no longer declares its functions as methods of the built-in types. With an import of `isEven`, `(4).isEven()` works as before in `typesugar check`, `build`, `run`, the bundler plugins and the editor. Without the import, it is TypeScript's error TS2339. TypeScript accepted it until now, and it threw when it ran. In a program that uses std, the error names the import to add. The editor's quick fix adds it, and so does `typesugar fix` in a file that already imports from typesugar. The editor completes such a method once its function is imported.

  **With a ts-patched `tsc`**, which checks the source before typesugar runs, add the declarations to the tsconfig: `"types": ["@typesugar/std/globals"]`. Where the import is missing, the call is then an error (TS9062) that says what to import.

  A project that relied on std's declaration for a method that it adds to the prototype itself now declares that method itself.

- be44101: A macro's tag in an example comment of several lines, quoted in another comment, is no longer reported as "ignored here".
- d936116: When a project has two versions of a macro package installed, each file runs the macros of the version that it imports. The version that was loaded first used to run for every file, so another order of the files could give other code. Where the version that a file imports isn't loaded, its functions stay ordinary calls; another version's macros don't stand in for them.

  This holds for every macro package that an import loads, `@typesugar/std` included. The exception is `@typesugar/macros`, which has the macros of `typesugar` itself: the transformer's version always runs, and an import that leads to another version is now a warning, TS9708.

  If a package of your workspace still has `@typesugar/std` 0.4.0, its files now give the error TS9707, whatever else is installed: macros of that version don't name their module. Update it to 0.5.0 or later.

  `typesugar doctor` names the macro packages that have several versions, and `typesugar doctor --verbose` lists every version that is loaded, with its folder.

  For macro authors, `MacroRegistry` has five new members, `loadFrom`, `copyFor`, `shareMacros`, `loadedFolders` and `filesFoundFor`, and `getLabelMacro` takes the files that the import leads to. A macro that your code registers itself, before the loader brings one with the same module and name, is kept without a conflict.

- 4660256: Vite's dev server, `vite build --watch` and Rollup's watch transform a file again when an edit of another file's imports changes its output. A call of an `@opaque` type's method can take the import of its function from what another file imports; the old import was kept until the calling file itself was edited. In a watch build, so does a file, at the next rebuild, whose types come from a package that was installed or removed since. Vite's dev server sends a hot update for an edit where it loaded the page again before, if no file that imports the edited one changes its output. From Vite 6, it also transforms a file again when a file that its macros rest on is deleted.

  For macro authors, `recordProjectRead("imports")` in `@typesugar/core` says that an expansion rests on which files the project has and on what they import from packages and declaration files, and on nothing else in them.

- 753858b: `typesugar watch` sees more of what an edit changes in other files:
  - A label that a module exports again (`import "@typesugar/effect/syntax/do"`, or your own module) works in an expression, `const xs = seq: { … }`. It gave syntax errors that `check` doesn't.
  - A file whose macro looks at the whole project, such as `moduleIndex()`, is expanded again when any file changes.
  - A call of an `@opaque` type's method is looked at again when a package begins or stops to export the function that it becomes, or when an import somewhere in the project makes that function importable.
  - It goes on after a change of `jsx`, or of `type` in `package.json`. It ended with a crash when a file had a call of an extension, `p.same(q)`.

  In JavaScript, an object or array cast to `any` where a refined type is wanted is an error, as in TypeScript: `half(/** @type {any} */ ({ n: -1 }))`.

  A macro's tag below a comment line that opens and closes a code fence (` ```x``` `) is read. It was taken for a part of an example.

## 0.5.0

### Minor Changes

- 1bac2a0: A call that breaks a function's `requires:` is a compile error (PEP-069 Wave 6).
  - With `proveAtCompileTime`, `clamp(level, 100, 0)` is TS9901 when `clamp` requires `lo <= hi`. The message gives the condition, the arguments and the facts that show it is false. Nothing is said of a call that may be right.
  - `// @ts-expect-error` on the line above accepts a call that is meant to fail. `typesugar build`, `check` and `watch` and the editor don't report that comment as unused; plain `tsc` does.
  - `contracts.warnOnUnprovenCallSite: "warn"` also warns about each call that is not proven to meet a `requires:` (TS9902).
  - An exported function with a `requires:` gets `@contractRequires` tags in its `.d.ts`, so this works across packages too.
  - `typesugar check --contracts-report` counts, for each `requires:`, the calls proven to meet it, those not known, and those that break it.

- d4037ca: `--check=expanded` now checks `@opaque` and `@adt` types as declared, and their erasure happens only in the JavaScript (PEP-060 item 3 W2). The text that is type-checked still has `Some(x)`, `None` and `m.value` where the JavaScript has `x`, `null` and `m`, so TypeScript infers, narrows and contextually types them itself, also on names that `match` and `let:` bind and on a rewritten operator's result (`Box(half * half)` is a `Box<Rational>`). `check`, `build`, the bundler plugins' `strict`, `strictOutput`, the ESLint processor and the editor check that text and report the same errors. The editor no longer shows false errors on `Some(...)` and `None` (seven on `docs/examples/fp/option-either.ts`).

  What you may notice:
  - Some real errors that were hidden now appear, with `--check=expanded` and in the editor.
  - The `.d.ts` of a declaration with no type annotation has the type TypeScript infers from the expanded code, which can differ from before. Annotate an exported declaration whose type matters.
  - `build --emit-expanded` and `check --emit-expanded` write the type-checked text, with the calls still in it. `typesugar expand` shows the code that runs. Plain `tsc --noEmit` over that text gives the same errors, except TS9228 below, which only typesugar reports.
  - `TransformResult` has a new `checked` field (`{ code, sourceMap, mapper, erasedReads }`), set when the file erases something: use `result.checked ?? result` to type-check a transform's output.
  - A consumer's `m.value` on a library's `@opaque` type is erased to the value; it used to read `undefined` at run time.
  - An `@opaque` constructor or constant is erased only where nothing else can be meant. The rest stays as written, where it used to be erased:
    - A constructor whose body does anything but return its parameter is called: one that validates (`if (n < 0) throw …`), rounds, parses or has a default. `Percent(200)` used to be `200`, with the check skipped.
    - From a library's `.d.ts`, only a constructor marked with the new `/** @opaque-identity */` tag is replaced by its argument. Any other is called, since a `.d.ts` doesn't show what it does. Mark your library's constructors that only return their argument, as `@typesugar/fp` now does with `Some`, to keep them free for consumers. Building the library with typesugar checks the mark against the body; plain `tsc` doesn't.
    - A constant is replaced only by a literal. `const Marathon = Meters(42195)` is imported; from a `.d.ts` it used to become `null`.
  - `m.value` is erased unless the type in the tag has a `value` of its own: on `@opaque { value: number; currency: string }`, it reads the field. A `value` declared with another type than the tag's (`value: number` on `@opaque string`) is an error at the declaration, and `m.value` is still `m`. A description may follow the type in the tag (`@opaque number The distance in metres`), and JSDoc's braces are accepted (`@opaque {number}`); a tag that doesn't start with a type is an error. `typesugar-dts-transform` leaves the description out of the alias it writes.
  - `typesugar watch` emits a file again when the body of a constructor it uses changes.
  - A power assertion (`assert` from `@typesugar/testing`) shows the value of an erased expression instead of failing on it.

  New error TS9228, under `--check=expanded`: a member of an `@opaque` or `@adt` type that the expansion left in the code and that its run-time value doesn't have (`const { value } = box`, `box["value"]`, `.value` on a name `match` or `let:` binds, or any member used inside the type's own module). It used to read `undefined` or throw with nothing reported. To fix it, read the member directly (`box.value`), or convert explicitly inside the type's own module.

  More accessors are erased: after an optional link (`o?.b.value.k`), called directly (`b.value(42)`), and on a union or constrained type parameter. An instance method that reads an erased member (`twice: (a) => Box(a.value * 2)`) is called rather than inlined, and a function with such a body is not specialised; the copy gave `NaN` or `undefined`. `Box(~1).value ** 2`, `Box(await p).value ** 2` and `Box(...args)` no longer emit invalid code, and an exported `Box(class { … })` keeps its type in the `.d.ts`.

  **Breaking:** under `--check=expanded` (and `--strict`, the unplugin's `strict`), an implicit conversion between an `@opaque` type and its representation is an error: `const o: Option<number> = numberOrNull` and `const n: number = meters` report TS2322, and a representation passed where the type is expected reports TS2345. Today's default check still hides them, except inside `match`, `let:` and contracts: there it reads the expanded code, so it can report an implicit conversion that it used to miss, and a project that builds today can fail. To migrate, convert explicitly: for fp's `Option`, `fromNullable(x)` (or `Some`/`None`) to make one and `toNullable(o)` (or `getOrElse`, `fold`) to read one, both from `@typesugar/fp/data/option`; for your own type, its constructor, its identity accessor (`m.value`), or `x as unknown as Meters` where you mean to change the view. Inside the module that declares an `@opaque` type nothing is rewritten, so convert explicitly there too: `m.value` and method calls on the type itself are not erased in that file, and the expanded check reports them (TS9228).

  **Breaking:** `@typesugar/core` removes `opaqueTypesAsUnderlying`, `opaqueTypesAsUnderlyingServed` and `ServedText` (the runtime view the expanded check used to read `@opaque` types through). It adds `eraseTo`, `eraseTagName`, `isErased`, `erasedValueOf`, `skipErasures`, `parenthesizedErasure`, `exponentBase`, `withKeptForms`, `findErasedReads`, `isTypeNodeNameableAt`, `canonicalSymbol`, `typeInTag`, `writtenFormOf`, `OPAQUE_IDENTITY_TAG`, `returnsItsParameter`, `valueAccessorOf`, `askMember`, `hasMember`, `withoutCasts`, `onlyValueOf`, `getTypeRewriteDeclarations`, `getTypeRewritesWithin` and `forEachTypeWithin`; `@typesugar/transformer-core` adds `CheckedText`, `placementInSource` and `survivingMemberDiagnostics`; `@typesugar/macros` exports `opaqueTagType`, `opaqueIdentityAttribute` and `readsOpaqueMember`. A macro that replaces an `@opaque` constructor call or accessor itself should wrap the value with `eraseTo`, so the check still sees the original.

- 937e307: `typesugar check --json` and `build --json` print one JSON document with each diagnostic's
  position in the source as written, notes, help, explanation and fixes, described by a JSON
  Schema in `@typesugar/transformer`. `typesugar fix` applies the fixes that should leave
  the rest of the program as it is, checks again and takes back any that add an error,
  `typesugar explain TS9001` prints an error's explanation offline, and the
  editor offers the same fixes.

  `check` and `build` warn when a `tsconfig.json` lists only `references`, because nothing is
  checked; the exit code stays 0. An unknown `--check` value is an error; it was ignored. A
  file's TS9224 warnings come before its errors.

  TS9106 on a JSDoc `@derive` is reported at the type instead of the top of the file, and names
  the instance to import when a package has one (`eqDate` for a `Date` field). A JSDoc
  `@derive` of a name that isn't imported is now a TS9060 warning instead of TS9999.

  `build` with `noEmitOnError` reports an output it can't write (TS5033) and exits 1; it
  reported success. `--project=<path>` works like `--project <path>`, and `types` in a
  tsconfig are found from its directory when a command runs in another one.

  With TypeScript 6, `typesugar build` now matches `tsc` for a project that sets `outDir`, has
  all its files in a subdirectory such as `src`, and sets no `rootDir`: it reports TS5011, exits
  1, and writes to `dist/src`. It used to pass and write to `dist`. To keep that output, add
  `"rootDir": "./src"` to `compilerOptions`. TypeScript 5.9 is unaffected.

- cbf9846: `@codec` reads a field's `@since(2)`, `@removed(3)`, `@renamed(3, "old")` and `@defaultValue("")`
  from JSDoc tags too, on interface members and class fields, with the same result as the decorators.
  `@codec 2`, `@codec v2`, `@codec {version: 2}`, `@codec({ version: V })` and other versions it can't read are now
  errors, and `{ "version": 3 }` is read; before, all of them meant version 1. `@since 1.2.0` on a type is documentation.
  A `format` that isn't the literal `"json"` or `"binary"`, such as `format: FORMAT` or `"json" as const`, is now an
  error; before, it was ignored.
  A field with two annotations of one kind, or a type with two `@codec`, is now an error; before, one of them was
  silently used.

  New `codecSchema<User>(2, { theme: DEFAULT_THEME })` generates a type's schema with defaults that aren't
  literals, which TypeScript checks against the members' types.

  An attribute macro can set `tagArgumentsAdvice`, which ends the error for an argument that its JSDoc tag can't pass.

- 4d317ae: `match(x).case(FOO)` warns when `FOO` is a `const` that holds one known value (TS9231). A name in a pattern of a chain binds the value, so the
  arm matched everything instead of comparing with the constant. The warning has a fix to review: a guard, `.case(v).if(v === FOO)`, or the value
  itself where the type lists it (`"admin" | "user"`). It isn't reported when the value's type can't equal the constant, or when the arm's own
  guard reads the name. What the arm does is unchanged.

  A template literal with no `${…}` is a literal pattern, compared as the string it is, in a chain and inside a pattern of a `match: switch`.
  Both reported an unsupported pattern.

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

- 4c79686: **Some `staticAssert` conditions that used to compile now fail with TS9219, some `comptime(expr)` calls with TS9209, and some paths given to `includeStr` and its siblings with TS9205.** These are expressions whose value typesugar can't work out. It used to skip the parts it didn't understand and carry on, so an assertion could pass on a false condition.

  A `const` object or array of the file is now known only while every use of it reads a primitive from it (`config.port`), asks an array a question (`includes`), prints it with `console`, or is a type or an export. If it holds only primitives, looping over it, spreading it and methods such as `map` are fine too. Passing it to a function, returning it or giving it a second name isn't, and the error names the line. If that line leaves the value alone, declare the constant `as const`. An assignment to it, or a call such as `push` on it, makes it unknown even then.

  When `comptime(expr)` can't work out an expression that uses the file's own names, it reports why. It used to run the expression apart from the file, where a global could answer for a constant of the same name. A recursive helper that takes too long is an error instead of a build that hangs.

  These now give the value JavaScript gives:
  - object literals with spreads, shorthand properties, and numeric or computed keys: `comptime({ ...defaults, port: 8080 })` no longer drops the fields of `defaults`, and `comptime({ "content-type": 1 })` prints a key that parses;
  - arrow functions with `if`, nested blocks, default and rest parameters;
  - `includes`, `startsWith` and `endsWith` with a second argument, `[null].includes(null)`, and a local variable named `Math`.

  `ctx.evaluate` returns an error for everything else, such as loops, assignments, functions that declare a `var`, and calls that throw. An object with a member it can't work out (a method, an accessor, a call) still gives the values of the others. `ctx.isComptime` is now false for BigInt and regular-expression literals and for assignments, which `ctx.evaluate` never has a value for.

- d6a7b0b: The contracts prover uses what the function body establishes, and `assert:` blocks state it (PEP-069 Wave 3).
  - With `proveAtCompileTime`, a check can be proven from branches, early exits, checks that ran before it and constants of the file, not only from parameter types. A postcondition is proven at every `return`.
  - New `assert: { ... }` block, in any block of a function: a check at that point, which throws `AssertionError`, or nothing if it is proven there. `mode` strips it together with preconditions.
  - **Breaking:** `assert` is a contract label in every file that imports `@typesugar/contracts/syntax`.
  - **Breaking:** a `requires:` or `ensures:` block inside another statement is a compile error. It was never checked there.
  - A condition without braces (`requires: x > 0;`) is checked when it is the function's only contract. It was silently ignored.
  - A condition with a message, such as `(n > 0, "n must be positive")`, is no longer reported as TS2695, nor `result` in an `ensures:` block as TS2448 when the body declares its own `result`.
  - `comptime(...)` is evaluated once per call, also when a proof needs its value.

- 96ae2ca: `Frozen<T>`: objects and arrays that can't change after they were checked (PEP-069).
  - New `Frozen<T>` in `@typesugar/type-system`: `Readonly<T>`, and a `T` or a `Readonly<T>` is not assignable to it. `Map`, `Set`, `Date` and typed arrays are refused, because freezing doesn't reach what they hold, and so are functions.
  - New `frozen(refinement)`: `.refine`, `.from` and `.safe` test a value and then freeze it, and `.is` is true only for a value that is frozen already. Its values are `Frozen<Refined<Base, Brand>>`. It freezes the object it is given; pass a copy to go on changing the original.
  - New `freeze(value)`: `Object.freeze`, with the type `Frozen<T>`. It refuses a refined value, which may have changed since it was tested. In a generic function, bound the type parameter by `Freezable`.
  - With `proveAtCompileTime`, a `@refinement` tag on a `Frozen` type gives facts about properties that hold primitives, and `Frozen<Positive[]>` says that each element is positive.
  - A `forall` proven from the type of a frozen array is guarded, not removed: `if (!Object.isFrozen(xs) && !forall(xs, ...)) throw ...`. A frozen array skips the loop, and one that plain JavaScript passes unfrozen gets the full check. `typesugar check --contracts-report` counts and lists these apart, as `guarded`.
  - New `unsafeFrozenRefine<T>(value)`, which freezes and tests nothing. `typesugar check --contracts-report` lists its uses.
  - **Breaking:** `Vec<T, N>` is `Frozen`. A value typed `Refined<readonly T[], "Vec<…>">` by hand is no longer a `Vec`: make it with `Vec.from`.
  - **Breaking:** a copy with a frozen type is an error, because it is not frozen: `structuredClone(v)`, `Object.assign({}, v)`, and `{ ...x }` where `x` is of a type parameter bound to a frozen type. Refine or `freeze` the copy, or give it a type that isn't frozen.
  - `@typesugar/core` exports `isFrozenType(type)` and `excludesRefined(type)`.

- 0881a6e: A JSDoc macro tag can pass string, number and boolean literals, and objects and lists of them,
  to its macro. `/** @effect("io") */` and `/** @decidable("runtime", "linear") */` do what
  their decorators do, and `/** @cfgAttr("debug") */` also works on a class's methods, accessors and
  fields. Any other expression in the list is an error at that argument. Such a tag after other text on
  its line, or in a comment above the last one, runs nothing, and is now a warning. A mention in backticks,
  an `@example` or a `@see` is not.

  `/** @effect io */`, with names of built-in effects and no parentheses, is a warning. Other text after
  `@effect` is documentation.

  Two options for an attribute macro: `takesTagArguments` passes it the arguments of its JSDoc tag, and
  `expandsTaggedMembers` expands it for a tag on a class member.

- 79b923d: Any labeled-block macro can return a value (PEP-066 Wave 1). Define `expandExpression` instead of `expand` and the label works as a `const`/`let` initializer, after `return`, as an arrow body and after `export default`, as `let:` and `par:` already did: `const r = sum: { a; b; }`. Renamed labels now work in those positions too.

  Fixes: `later(() => let: { ... } yield: f(x), 1000)` no longer loses the argument `1000`; a comprehension on a second declarator (`const a = f(), r = let: { ... }`), or on several, works; so does one in the arrow a `yield:` returns; `c ? () => par : { a: 1 }` is left alone; TS9223 also covers `yield: <expr>`; TS9223 no longer fires on `yield:` in a comment, string, property or nested function, and no longer suggests `return:`, which never parses.

  For macro authors: `LabeledBlockMacro.expand` is optional, so code that calls it must check for it. Removed from `@typesugar/std/macros`: `findValueSlot` and `emitComprehensionResult`, which macros no longer need.

- 1170b92: A labeled block works inside an expression (PEP-066 Wave 2): as an argument, an array element, an operand, a property value, in parentheses, in a template or JSX expression, and after `await`: `render(page, let: { x << load(); } yield: { x })`. The order of evaluation is kept and nothing is left around the value in the output. A `return`, `break`, `continue` or `yield` that would leave such a block is TS9229.

  For macro authors: `enclosingFunction(node)` in `@typesugar/core` finds the function a block is in as the user wrote it.

- dcba9d5: Labels are imported names (PEP-066 Wave 0). A label such as `let:` or `requires:` means a macro only in a file that imports it, and a named import can rename it: `import { let as doLet } from "@typesugar/std/syntax/do"`, then `doLet: { ... }`. Side-effect imports of a syntax module work as before and bring in all its labels. A renamed label works in statement position only for now. Two packages may offer the same label; importing both under one name is an error in that file (TS9227).

  For macro authors: a label macro must declare `syntaxModule`, and that module must export each label under its own name. Removed from `@typesugar/core`: `getLabeledBlock`, `getAttributeByTriggerLabel`, `activateLabelSyntax`, `isLabelSyntaxActivated`, and the `labels` tier of the syntax-marker fallback.

- 981455c: **Breaking, for macro authors:** a macro definition must say its `module`, the package that exports the macro. Without one, a macro was known only by its name, so it also ran for a function of that name imported from another package. `globalRegistry.register` now throws for it, and a file that imports the macro package gets an error (TS9707) that names the macro. If the source already says it, the built macros file is from before that: delete it and build again.

  The fix is in the macro's definition:

  ```ts
  defineExpressionMacro({
    name: "myMacro",
    module: "my-macros", // the package that exports myMacro
    expand(ctx, call, args) { ... },
  });
  ```

  For a project's own macros, the module is the `name` in the project's `package.json`. A labeled-block macro still has a `syntaxModule` instead.

  The types ask for it too: `module` is required in every `define…Macro` call, in the options of `defineCustomDerive`, `defineCustomDeriveAst`, `defineFieldDerive` and `defineTypeFunctionDerive`, and as the last argument of `defineSyntaxMacro`, `defineRewrite` and `pipeline`. `registry.isImportScoped` is gone, since every macro now is.

  The derives `Generic`, `Arbitrary`, `Read`, `Write`, `Codec` and `Meta` had no `module` and now do. They also say their `exportName`. On a derive this now means that a `/** @derive(Name) */` tag needs `Name`, or that export, imported by its name: an import of something else from the package, or `import * as`, doesn't turn the tag on. A derive that says no `exportName` works as before.

  A package that defines one macro twice now gets the warning TS9704, which `tspc` counts as a failure. Until now the second definition was dropped without a word.

  With `--cache`, a warning or error about a macro package that couldn't be used came back from the cache after the package had been fixed. It is no longer cached.

- ac08e38: New error TS9230, under `--check=expanded`: an `@opaque` value used as a structural type. Its interface has a `value` or a method that the run-time value lacks, so TypeScript accepts it for `{ value: number }`, for a constraint such as `T extends { value: string }`, or in a spread (`{ ...meters }`), and the code that receives it reads `undefined` or throws. Earlier versions reported some of these as TS2322, TS2344 or TS2698, and the default check did so inside `match` and `let:`; now `--check=expanded` (and `--strict`, the bundler plugins' `strict` and the editor) reports them, and the default check doesn't. Pass what the other type needs instead (`total([{ value: m.value }])`), or write a function that takes `Meters`.

  **Breaking:** a `value` accessor that only some of the underlying type's values have is an error where it is declared, in every build. That is `value: string` on `@opaque { value: string } | string`, `value: T` on `@opaque { ok: true; value: T } | { ok: false }`, and `value: A` on `@opaque { value: A } | null`. Code that tests first (`r.ok ? r.value : -1`) worked in the default build and stops building too; `--check=expanded` already rejected that read. To migrate, do one of these:
  - declare the whole type, `value: { ok: true; value: T } | { ok: false }`, and read through it: `r.value.ok ? r.value.value : -1`;
  - declare what the read gives where every value is an object, `value: T | undefined`, which `--check=expanded` now accepts;
  - replace the property with a method and export its function: `item(): T | undefined`, and `export function item<T>(r: Res<T>) { … }`.

  A member that typesugar doesn't rewrite, such as a brand (`readonly __currency: "USD"`), isn't part of TS9230: a type that requires it accepts the value.

  TS9228 no longer reports a member of a mapped type (`Readonly<Point>`) that the run-time value does have.

  An `@ts-expect-error` over a TS9228 or TS9230 counts as used in the editor, and in a file that the macros don't change.

  `@typesugar/core` adds `programWithInsertions`, and `askMember` and `hasMember` take `copied`, to ask about a copy of the value. `survivingMemberDiagnostics` of `@typesugar/transformer-core` takes a set for the `@ts-expect-error`s it answers.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

- dce3090: Contract conditions must be pure (PEP-069 Wave 1).
  - **Breaking:** a condition in `requires:`, `ensures:`, `requires()`, `ensures()` or `@invariant` that can have a side effect is a compile error: an assignment, `++`/`--` or `delete` of anything but a callback's own variables, `new` of anything but a built-in value, `await`, `yield`, `using`, a tagged template, using up an iterator, or a call to anything not marked `@pure` and not a built-in that only computes a result. Its effect used to vanish with its check when the check was proven or stripped. To keep a call, mark the function `@pure` (the decorator from `@typesugar/type-system`, or a `/** @pure */` tag). Reading an unmarked getter is a warning.
  - An impure `@refinement` predicate that the prover can read is reported and gives no facts.
  - Nothing is proven about a parameter that another parameter's default value assigns, and an inline `requires()` is proven only after calls of this package's own `requires`, not any function of that name.
  - **Breaking:** an `old()` that reads a callback's variable or the result is a compile error. It runs at function entry, where neither exists.
  - An `old()` behind a test (`x === null || old(x.n) > 0`) no longer throws at entry when the test would have kept it from being read. What it throws at entry is thrown where the condition reads the value.
  - `old` is recognised by its import: `import { old as prev }` works, and your own function called `old` is left alone.
  - **Breaking:** a `@pure` function that assigns a variable it does not declare, or writes to a property or element of an object it did not create, is a compile error. A `/** @pure */` tag is checked the same way, on methods, getters, class fields and object properties too.
  - `@pure` is allowed on getters and setters, and as a `/** @pure */` tag on any `const`: a promise when it holds a call's result (`memo(...)`).
  - `@pure` leaves a `/** @pure */` tag on the function, so a published `.d.ts` keeps it. `@typesugar/core` exports the helpers for this, `withJsDocTag` and `hasJsDocTag`, `assignmentTargets`, the places a node assigns, `isOwnTarget`, whether one belongs to the code that writes it, and `isStructuredClone`. An attribute macro can check a class member or object property that carries it as a JSDoc tag (`checkMember`).

- 2d8a801: A refined value comes from a check, and a removed contract check names what it trusts (PEP-069 Wave 2).
  - **Breaking:** a cast to a refined type (`5 as Positive`, `JSON.parse(s) as Config` where `Config` has a refined property) is a compile error, unless the value's own type already says that the part is refined. So is `any` where a refined type is expected (`const rows: Row[] = JSON.parse(s)` too, up to three levels deep), `++`/`--` on a refined variable, and a write through a cast (`(p as number) = -5`). Use the refinement's `.refine()`, `.from()`, `.safe()` or `.is()`.
  - New `unsafeRefine<T>(value)` in `@typesugar/type-system`, for a value you know is right. It compiles to the value.
  - **Breaking:** `widen` and `widenTo` are errors unless the source type's `@widens` tags reach the target. `widen<Positive>(Negative.refine(-5))` used to compile, and the prover then removed a check that failed. Passing `widen` as a value is an error.
  - `typesugar check --contracts-report` (`=json` for CI) lists every contract check the prover removed, with the facts, custom rules and plugins its proof used, and every place that makes a refined value unchecked.
  - `ProofResult` has `trusts`, and `TypeFact` has `source`.
  - `@typesugar/core` exports `registerFileCheck`, for a package's check over whole files, and `refinedBrandOf`, `ImportedUses` and the report's record functions.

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

- 734151c: `match(value, { … })` is a retired form (TS9232, a warning at each use, and `@deprecated` in editors). It works as before. Write the chain:

  ```ts
  match(shape, { circle: ({ r }) => r * 2, _: () => 0 });

  match(shape)
    .case({ kind: "circle", r })
    .then(r * 2)
    .else(0);
  ```

  `typesugar fix --code TS9232` rewrites a call where the chain is certain to give the same result. For the others the warning says why not, and which arm to write. Where other code may take its type from the result, the fix is only in the editor, because the chain keeps literal types (`1 | 2` instead of `number`).

  An arm of a chain whose value has a comment on the line before it gave `undefined`. It gives its value now.

- 9a56cad: Names that have a newer one are retired (TS9232, a warning). They work as before, and `typesugar fix --code TS9232` rewrites them, imports included:

  | Retired                                         | Write                                                                                                          |
  | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
  | `let:` and `all:` blocks                        | `seq:` and `par:`                                                                                              |
  | `includeText(…)`                                | `includeStr(…)`                                                                                                |
  | `@instance`                                     | `/** @impl … */`                                                                                               |
  | `@deriving`                                     | `/** @derive(…) */`                                                                                            |
  | `registerExtension(…)`, `registerExtensions(…)` | `/** @extension */` on the declaration                                                                         |
  | `"use extension"`                               | nothing: it has no effect                                                                                      |
  | `@contract`                                     | nothing: the `requires:` and `ensures:` blocks are enough in a file that imports `@typesugar/contracts/syntax` |

  An import from a file that doesn't export the new name of a label is left for you.

  `typesugar check` and `build` end with the number of retired forms. A build that fails on warnings needs the rewrite first.

  A macro of your own can retire a name: set `renamedTo` on it, or `retiredLabels` on a labeled block macro. `@typesugar/typeclass` now exports `impl`.

- ac73e75: A function's `ensures:` proves checks in the functions that call it (PEP-069 Wave 4).
  - With `proveAtCompileTime`, after `const v = clamp(x, 0, 100)` the prover knows what `clamp` promises about its result. It uses the promises of functions and static methods, never of one whose check was stripped.
  - An exported function with an `ensures:` gets `@contractEnsures` and `@contractStatus` tags in its `.d.ts`, so this works across packages too.
  - `typesugar check --contracts-report` lists these as `callee-ensures`, with the function and whether its condition was proven or is checked.
  - `typesugar watch`, the bundler plugins and the editor rebuild a file when a promise it relied on changes. A ts-patched `tsc` with `--incremental`, `composite`, `--watch` or `--build` can't, so there only functions in the same file are used.
  - The disk cache is no longer reused after a change to the `contracts` settings.

### Patch Changes

- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- c27d39e: `case { role: ADMIN }:` in a `match: switch` warns when `ADMIN` is a `const` that holds one known value (TS9231), as `.case({ role: ADMIN })`
  does in a chain. Inside a pattern the name binds the value, so the case matched every role. The warning has a fix to review: a guard,
  `case { role: v } && v === ADMIN:`, or the value itself where the type lists it. `case ADMIN:` compares with the constant, as before.
- 8d098ba: Importing `@typesugar/core` no longer runs the project's `typesugar.config.*`. The config is read when something first asks for a setting.
- 50b73b0: `invariant(ok, await describe())` compiles to valid JavaScript. A message that turns out to be `undefined` gives "Invariant violation", as it does without the transformer.
- 7112bd6: After `ctx.safeRef("Eq", "@a/x")` returns the bare name `Eq`, `ctx.ensureImport("Eq", "@b/y")` returns an alias. It used to import `Eq` from `@b/y`, so both references meant that one. A bare name from `safeRef` still comes with no import; the macro adds it.
- 1da235f: `ctx.ensureImport("default", module)` returns a usable reference: the file's own default import of the module, or an aliased import. It used to add `import { default } from …`, which is a syntax error. A default import that a local of the same name shadows is referred to through the same aliased import.
- 72b0ff3: The explanation of TS9107 says that each field that can't be derived needs an instance: `derived<Eq<Feature>>()` needs an `Eq` for `Geometry` as well as for
  `GeoJsonProperties`.
- a2919d8: `check --strict`, `build --strict` and the bundler plugins' strict check honour a `// @ts-expect-error` or `// @ts-ignore` below a labeled block in a template (`${let: { … } yield: { … }}`), and report one that nothing needs. They no longer call a used one unused inside a nested labeled block or a callback in one, and report none as unused in a `// @ts-nocheck` file. The editor no longer calls one below such a template unused when it accepts a broken `requires`.

  A directive between `const x =`, `return` or `export default` and a labeled block, or between two declarators, stays where it is, so it applies to the line below it.

- d4200c6: `/** @extension */` works on a `const` object. Every function in the object is an extension method in the file that declares it, as for a namespace:

  ```ts
  /** @extension */
  const NumberOps = { double: (n: number) => n * 2 };

  (5).double(); // NumberOps.double(5)
  ```

  A `let` object, a destructuring pattern, and a call at the top level above the object are errors. Another file still needs the tag on its import.

  `typesugar check`, the editor and the ESLint plugin no longer report a file's own `@extension` function, object or namespace as unused when an extension call uses it. A function's own properties are never extension methods.

  `mayHaveLocalExtension` takes the type checker and the program as a third argument.

- 46cb2c3: Fix output that stayed out of date after a change in another file (PEP-069).
  - The bundler plugins, the editor and the disk cache expand a file again when one of its imports leads to another file: a new `x.ts` beside `x/index.ts`, another `paths` target, another copy of a package whose promises it used. The disk cache starts empty after the upgrade.
  - All of them, and `typesugar watch`, expand a file again when a type it can reach changes: behind a re-export, in a global declaration or a module augmentation, in a workspace package, or in another version of an installed one. Until now a contract check that had been proven unnecessary could stay out.
  - The disk cache also serves a file that is asked for before the files it imports.
  - `typesugar watch` emits a file again when a `@refinement`, `@widens`, `@decidable` or `@pure` tag it relied on changes, also in a file it imports indirectly.
  - `typesugar watch` reports calls that a new or changed `requires:` in another file breaks.
  - `typesugar watch` no longer emits every caller after an edit inside a function's body, only those that use a promise from that file.
  - Declaration files of the project (`src/*.d.ts`) count as dependencies.

- c31f745: What a decorator means is decided by the file's imports. One that a file declares, or imports from its own project or from another package, is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`: it was taken for typesugar's by its name, removed, and often reported as an error. `@derive` can be renamed on import (`import { derive as d } from "typesugar"`), as other macros can. Functions of a project named `resolveLayer` and `layerMake` are no longer taken for typesugar's either.

  For macro authors: `form: "decorator"` on an attribute macro says that it has no JSDoc tag. `deriveNamesOf` moved from `@typesugar/macros` to `@typesugar/core`, and takes the type checker first.

- 8392a4d: A function or method whose body uses syntax typesugar rewrites is called instead of being inlined, specialized or copied into a `forward()` wrapper. That covers a labeled block (`requires:`), a macro call (under any name it is imported by), an extension method, a method of an `@opaque` or `@adt` type such as `Option`, an operator that has an instance, and, in an instance method or advice, a call that leaves out its `= implicit()` argument. The copy kept that syntax as written, so `codec.enc(-5)` skipped its `requires: { n > 0; }`, `p === q` compared references instead of using the `Eq` instance, and extension methods and `Option`'s `map` threw. A skipped specialization is reported as TS9602.
- 9259ad5: An import used only by a JSDoc macro tag no longer stays in the JavaScript when `verbatimModuleSyntax` is on. `import { Clone } from "typesugar"` for `/** @derive(Clone) */` used to leave a runtime import of `typesugar` in the output; the decorator form never did. The same goes for `@tailrec` and other tags, and for every type an `@impl` tag names, as in `/** @impl Eq<Option<Point>[]> */`.

  Under `noUnusedLocals`, `typesugar check` no longer reports an import as unused when an `@impl` or `@instance` tag names it, or when it is the macro a tag applies (`import { tailrec }` with `/** @tailrec */`). It already did this for `@derive`.

  An import that only `import C = Clone` or `export import` refers to now stays; it used to be dropped once a macro from the same import had expanded. When the names left in a trimmed import are all `type` ones, it becomes `import type`, so nothing is imported at run time.

- fbebeac: `check`, `build` and `watch` expand the macros in the source of a workspace package that the project imports (a folder linked into `node_modules`, whose `exports` name a `.ts` file). TypeScript checks that source with the project, but its macros weren't expanded, so `--strict` reported correct code there, and a labeled block used as a value was a syntax error with or without it.

  What a macro reports in such a package is now part of the project's result, and `build` fails on its errors. Declarations that rest on it, also those of `emitDeclarations` and `withTypesugar`, now have the type that the macro makes instead of `any`. The method syntax of an `@opaque` type in a linked package works: the function behind a method is imported from a module that the file loads already or from an entry of the package, and it is an error when neither exports it. `resolveLayer` finds the layers of a linked package, and an `import "typesugar/required"` there covers the files that load it, in the bundler plugins too. The plugins' `strict` option checks such source as they expand it. `strict: "incremental"` left it out before, so it can now report type errors there.

- ff6697f: Files a macro reads are dependencies of the file that calls it. Editing a file read by `includeStr`, `includeBytes`, `includeJson`, `includeText` or comptime's `fs.readFileSync` now re-expands the call. This works in the transform cache (including the disk cache), the bundler plugin's watch list, `typesugar watch` and the editor (once the file is saved), and also when a missing file is created. Before, the old contents stayed until the calling file itself changed. Macro authors record a read with the new `ctx.addDependency(absolutePath)`.
- 67f2aa3: `match(value, { variant: handler })` reports a variant or case with no handler as TS9226. It used to compile and throw at
  run time. Add the missing handler, or a `_` handler for the rest. A value that can be `null` or `undefined` needs a
  handler for it. A value with no list of cases (a `string`, a `number`, `any`, a type parameter, a mix of objects and
  primitives) is still not checked; the other two forms ask for a fallback there.

  It also picks the discriminant as the runtime `match` does: per value, the first of the property names it knows (`kind`,
  `_tag`, `type` and ten more) whose value has a handler. For `{ kind: "msg"; type: "a" | "b" }`, handlers `a` and `b` used
  to be compared with `kind`, and every value threw. Two things need the property's name as the third argument, and a
  message says so: a discriminant with a name it doesn't know, which used to compile and throw for every value, and
  `undefined` or `null` handlers for a missing or null discriminant. That argument can now be a constant, or `0` for the
  first element of a tuple.

  Where values can be matched on different properties, or the types don't show which one, the call is left to the runtime
  `match` instead of being compiled to a conditional chain. The same goes for handlers that aren't functions written in
  place or names of functions (`{ a: make("a") }`): all of them are evaluated, as in the runtime form.

  The runtime `match` calls `_` for an object with no discriminant. It used to throw. It matches a function that carries a tag
  (`Object.assign(() => {}, { kind: "a" })`) by the tag, not by the function's text. Where a compiled call finds no
  handler for an object, it throws `MatchError` with the value, as it did for a string or a number.

  In an editor and under plain `tsc`, the call has the type its handlers return (it was `unknown` without a `_` handler),
  and each handler gets its variant, whichever of the known properties it is matched on. That includes nullable values,
  numeric and boolean tags and `"a|b"` keys. A handler that names no value is an error.

- b3bc52c: A tagged-template macro can handle a member of its tag, such as `` name.member`...` `` or `` name["member"]`...` ``, by setting `memberTags: true`. It reads the member with the new `tagParts(node.tag)`.
- 7d66167: Error messages and `typesugar explain` show the forms that stay: JSDoc tags, `seq:` and `par:` blocks, and `layer<…>()` calls.

  `/** @impl Show<Point> */` on a class says that the tag goes on a const. It has never registered a class.

- fa0552e: Methods of an `@opaque` type are rewritten on a narrowed or branded value. `if (isSome(o)) o.map(f)` compiled to a call of a method that doesn't exist at run time, because `isSome` narrows `o` to `Option<A> & { __some: true }`. `Option<A> & Brand`, `T extends Option<A>` and the result of a fluent `match(…)` had the same fault. So did an accessor (`b.value`) on an intersection. A method of a union is rewritten when one call of the companion function takes every member.

  Still left as written, and reported as TS9228 by `typesugar check --check=expanded`: a member that another part of the type declares too, a union with a type that isn't `@opaque`, a method of a union such as `Option<number> | Option<string>` whose companion is generic (write `(o as Option<number | string>).toArray()`), a method call after a `?.` on one of these types, and any of these inside a `let:` or `match` that binds a name another variable in scope has (rename one).

  If a value leaves such a `match` and its member is read afterwards (`const z = match(m).case({ k: "l", p }).then(p)…; z.value`, where another `p` in scope is `@opaque`), it is now rewritten by the other variable's type. The expanded check reports that, unless the member is a method whose companion function also accepts the value it gets. Rename one of the two here as well.

  Three uses that compiled to wrong or invalid JavaScript are reported as TS9228 too: `b.value` where `let:` or `match` binds a `b` that isn't `@opaque` and another `b` in scope is, a member of `super`, and a method whose companion function is exported under a name that no import can bind (a reserved word, `await`, `eval`).

- 607bec7: `@pure` reports a write to a row of a table when another array may have got into the table through a method that returns it (`d.reverse().push(row)`, `d.sort().unshift(row)`) or hands it to a callback (`d.forEach((_, i, all) => all.push(row))`).
- 5a81048: An incremental check no longer reads and hashes a file that macros read once per source that uses it. It checks the file's size and times, and reads it again only when they changed.

  In the editor, a script that a macro read now counts as changed when its unsaved text changes too, not only once it is saved. In webpack and Rspack, a file that a macro looked for and didn't find is watched as a missing dependency.

- 8c8a3b6: `testCases(test, [[…], […]])` and `laws(instance, lawGenerator, options)` are call forms of `@testCases` and `@laws` that plain `tsc` accepts. They register the tests themselves, so they also run without the transformer. `tsc` checks each case against the test function's parameters, and the instance and `eq` against the law generator's.

  A call that would test nothing is an error: no cases, a hole in the list, no laws, or no `describe` and `it`. The transformer also reports `testCases(cases)` and `laws(lawGenerator)`, which leave out what to test. A `testCases` test that returns `false`, a generator or a function fails.

## 0.4.0

### Minor Changes

- aec0c18: **Breaking:** a derivation applies to a typeclass by its declaration, not its name (PEP-060 item 13, wave 3). `@derive(X)`, `derived<X<T>>()` and `summon`'s derivation resolve `X` through the checker and pick the strategy registered for the declaring package and name, so std's derivations apply to std's typeclasses however they are imported or renamed (`import type { Eq as Equal }` with `@derive(Equal)` gives `Point.Equal`), and not to a typeclass of your own that has the same name. A decorator `@derive(X)` whose `X` names no typeclass in scope is an error that says to import it. Migration: import the typeclass (`import type { Eq } from "typesugar"` is enough), or register a derivation for your own typeclass.

  **Breaking:** `registerGenericDerivation(typeclass, strategy)` takes `{ module, name }` (the package that declares the typeclass and its declared name); a bare name throws with that hint. `getGenericDerivation`/`hasGenericDerivation` take a typeclass reference or key. `GenericDerivation.fieldTypeclass` is a `{ module, name }` key, and the new optional `dependsOn`, `rejectsFunctionFields` and `probeField` replace the derive-order, function-field and field-probe tables keyed by typeclass name. New: `stdTypeclass(name)`, `typeclassKeyOf(ref)` and `derivedTypeclassesOf(...)`. Removed: `withDerivationContext`, `companionPath`, `resolveInstanceInScopeByName`, `hasInstanceInScopeByName`, the transitive-derivation planner and the primitive-companion table; `resolveFieldInstance(ctx, typeclass, fieldType)` takes a typeclass reference and a `ts.Type` and returns `undefined` when no instance is in scope; `tryExpandGenericDerive` takes the resolved typeclass. A strategy's output that reads `TC.<member>` needs `TC` imported as a value in the derive's file (it is no longer imported from `@typesugar/macros` for you).

  **Breaking:** `@typesugar/derive`'s and `typesugar`'s markers (`Eq`, `Ord`, `Clone`, `Debug`, `Hash`, `Default`, `Json`, `TypeGuard`) are also `@typesugar/std`'s typeclasses as types, so `import { derive, Eq } from "@typesugar/derive"` serves `@derive(Eq)` and `Eq<Point>`; `@typesugar/derive` now depends on `@typesugar/std`. `Eq` and the other markers imported from `@typesugar/macros` are not typeclasses and no longer drive `@derive`.

  **Breaking:** `@verifyLaws` infers the law generator from the annotation's typeclass by declaration (std's `Eq`, `Ord`, `Semigroup`, `Monoid`, `Show`; fp's `Functor` … `Alternative`) and no longer guesses the typeclass from the variable's name (`semigroupNumber`); pass the generator explicitly otherwise. `erased<[...]>()` resolves each capability through the checker: `@typesugar/erased`'s `XCapability` or `@typesugar/std`'s `X`, imported; any other name is an error instead of a skipped warning.

  In a host that can't resolve modules (the playground), a typeclass imported from `typesugar` or `@typesugar/derive` is `@typesugar/std`'s (their typeclasses are std's). One imported from `@typesugar/fp` there derives nothing, because fp mixes its own typeclasses with std's: import `Eq`, `Ord` and `Show` from `@typesugar/std` or `typesugar`. A library `.d.ts` derive companion is identified by its own `@impl import("…").X<T>` tag, which names the package that declares the typeclass (`@impl import("@typesugar/std").Eq<Point>`, also for an `Eq` imported from `typesugar`, `@typesugar/derive` or `@typesugar/fp`). A typeclass's home package is searched for instances exported only inside a namespace (`export * as TC from "./instances"`) even when the file imports the package.

  An `@impl` instance's `Type.TC` companion takes the name its tag uses, as `@derive`'s does: with `import type { Add as AddB }`, `@impl AddB<V>` gives `V.AddB`. Instances of two same-named typeclasses from different modules each get a companion when one is renamed, and are no longer reported as ambiguous.

- bb98960: `import "typesugar/required";` makes a file fail to bundle or load if the transformer didn't process it. The transformer removes the import; the module has types and no JavaScript, so a bundler or Node that meets it can't resolve it and names the file (at run time, if the bundler leaves `typesugar` external). `@typesugar/core/required` is the same guard for a project without the umbrella package.

  The builds, the bundler plugins, the Node loader and the editor warn (TS9705) about a file that uses typesugar, has no guard, and loads no other guarded source file of the project. Set `requiredGuard: "off"` in `typesugar.config.ts` to turn the warning off. A ts-patched `tsc` prints the warning without changing its exit code. `typesugar init` and the project templates write the guard.

- 7d016b3: **Breaking:** an `@impl`/`@instance` tag's typeclass is the declaration its name resolves to at the instance, never the name it spells (PEP-060 item 13, wave 3). A tag whose typeclass is not a type in scope there is skipped with a warning (and the `@impl` macro generates no `Type.TC` companion for it); a `: TC<T>` annotation or `derived<TC<T>>()` whose `TC` resolves to nothing is not an instance either (TypeScript already reports the unknown type). Migration: import (or `import type`) the typeclass the tag names; a library whose tag type would otherwise be used only in the tag (declaration emit drops such an import) writes it by module, `@impl import("@typesugar/std").Destructure<…>`. A `@derive` companion's generated tag does the same when the derive's file imports the typeclass (`/** @impl import("@typesugar/std").Eq<Point> */`), so a library's `.d.ts` built with this release keeps its companions as instances; rebuild a library's declarations to pick it up. In a host that can't resolve modules (the playground), an import from an unresolved package names `(package, name)`. `resolveTypeclassNameAt` takes an optional program for `import("…")` names, `ScannedInstance` gains `typeclassModule`, and `ScannerCheckerFailure` a `kind`. Module specifiers are resolved through the host the program was created with (`resolveModuleInProgram`), not `ts.sys`.

  **Breaking:** `@typesugar/std` declares `Show` (`show(a)`, a method) with primitive instances, `makeShow`, `showArray` and a `@typesugar/std/syntax/show` marker. `@typesugar/fp` re-exports std's `Show`, `Semigroup` and `Monoid` instead of declaring its own, so `Monoid.empty` is a method: write `empty: () => x` in instances and call `M.empty()`. fp's primitive `Show` instances, `showArray`, `makeShow`, `semigroupString`/`monoidString` are std's, and `semigroupSum`/`monoidSum` are std's `semigroupNumber`/`monoidNumber`. fp's `SumWriterMonoid` is std's `monoidNumber` too. fp's alternatives (`semigroupProduct`, `monoidProduct`, `ProductWriterMonoid`, `semigroupAll`/`monoidAll`, `semigroupAny`/`monoidAny`) are checked with `satisfies` instead of annotated, so they are dictionaries to pass explicitly, not instances that would make `summon<Monoid<number>>()` ambiguous. `typesugar`'s `Show` type is std's. `@typesugar/macros`' primitive dictionaries (`showNumber`, `eqNumber`, …) and fusion's `LazyPipeline` dictionaries are no longer `@impl` instances (their tags named typeclasses those packages don't declare); std's instances serve those types.

## 0.3.0

### Minor Changes

- 12e2681: **Breaking:** removes `globalCoherenceChecker`, which nothing read or wrote. Create a `CoherenceChecker` where you need one.
- fd99d44: Extension methods, specialization instances and Result algebras are found by declaration, not by name (PEP-060 D2).
  - `@extension` methods are import-scoped: a file gets one by importing the function (a renamed import renames the method: `import { clamp as clip }` → `(42).clip(0, 10)` is `clip(42, 0, 10)`), by importing an object with the `@extension` tag (PEP-064), or by declaring it itself with `@extension`. Same-file declarations are read from the declaration and checked by symbol identity at the call, and the receiver is matched by the first parameter's type, not by a type-name string. Nothing is registered process-wide, and compiled output no longer carries `__typesugar_registerExtension` calls. `registerExtensions()` / `registerExtension()` (deprecated) work only in the file that calls them, for a value declared there.
  - Specialization instance methods are cached by the instance's declaration only.
  - Result algebras and sources are registered under the declarations they target, so two with the same `name` no longer replace each other.
  - A reference a macro emits at a call site means the declaration it was resolved to, even where a parameter or local of the same name shadows it there: an `= implicit()` fill-in, `summon<TC<T>>()`, and `extend(x).m()` (to a typeclass instance or an `@extension` function) use a protected alias in that case (an aliased import for an imported binding, a module-level `const __name_tsN__ = name;` after a same-file declaration). Before, the shadowing local was passed or called. New `MacroContext.referenceModuleBinding(name, at)` builds such references.
  - `registerExtension()` / `registerExtensions()` are typesugar's macros only when the callee resolves to typesugar's export (renamed imports included). Another library's function of that name is called as written; before, it was erased and its import dropped.

  **Breaking:** removes `standaloneExtensionRegistry`, `registerStandaloneExtensionEntry`, `findStandaloneExtension(s)`, `getStandaloneExtensionsForType`, `getAllStandaloneExtensions`, `withStandaloneExtensionFile`, `clearStandaloneExtensionsForFile`, `StandaloneExtensionEntry` (core and macros), `createRegistrationCall` and `isRegistryExtensionCalleeBound` (macros), and `getInstanceMethods`, `isRegisteredInstance`, `getRegisteredInstanceNames` and `getInstanceOrIntrinsicMethods` (macros). `registerInstanceMethodsFromAST(declaration, brand, methods)` now takes the declaration first and no name or program. An unmarked same-file function named after a method is no longer an extension. Re-registering a Result algebra now replaces only one with the same target declarations.

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 56218cb: `@opaque` and `@adt` method sugar is now found from the value's type, resolved through the checker to the declaration that made it opaque (PEP-060 D2). Two packages that each declare an `@opaque Option` no longer collide, an alias or renamed import of an opaque type rewrites, a file that never imports the type name rewrites, and the output no longer depends on which file is transformed first.

  Companion functions are imported by a specifier that module resolution confirms, never one guessed from the file path: the consumer's own import of the declaring file, a relative path for a project source (a user's `packages/app/src/opt.ts` was imported as the nonexistent `@typesugar/app/opt`), or the subpath another package's `exports` map resolves to it. Types declared in dotted namespaces (`namespace A.B`) are indexed again, and an `@opaque` declaration that ends up unindexed is reported as a warning. A published `.d.ts` bundled into one file with an `export { ... }` list (rollup-plugin-dts) now gets its companions and constructors, renamed exports included, and a renamed constructor import (`import { Some as Just }`) is erased. An `@adt` null variant (`Empty` in `@adt { Empty: null }`) imported into another file, by a value, renamed or type-only import, is erased to `null` there; it used to stay a bare `Empty`. If building the index throws, the partial result is not cached and the next lookup retries.

  **Breaking:** the name-keyed type-rewrite registry is removed from `@typesugar/core`: `registerTypeRewrite`, `getTypeRewrite`, `findTypeRewrite`, `getTypeRewriteBySymbol`, `hasTypeRewrite`, `getAllTypeRewrites`, `getTypeRewritesByModule`, `clearTypeRewrites` and `typeRewriteEntryCoversFile`. Use `getTypeRewriteForType(program, type)` / `getTypeRewriteForSymbol(program, symbol)` to look a rewrite up, and `registerTypeRewriteProvider(provider)` to derive rewrites for your own declarations. `TypeRewriteEntry.declarationFile` is now required. `@typesugar/macros` replaces `registerOpaqueInterface` with `deriveOpaqueInterfaceRewrite`, adds `deriveAdtTypeRewrite`, and removes `resolveSourceModule` (an entry's `sourceModule` from a project source is now the declaring file's path, resolved per consumer). `@typesugar/core` adds `getModuleExportSymbols` and `hasTypeRewriteProviders`. `@typesugar/transformer-core` removes `discoverOpaqueTypesFromImports`, `resetDtsDiscovery`, `DtsFileAccess` and `registerProgramOpaqueTypes`; call `ensureTypeRewriteProviders()` before consulting the index outside the transformer.

- fbd2c2e: PEP-068: a library can declare its lazy `pipe` steps with `defineLazyPipe` (from `@typesugar/fusion/macros`), and typesugar compiles each `pipe` call into one loop with the library's semantics (`"remeda"` implemented). A declaration's package now comes from its `package.json` name (outside `node_modules`), not from a `packages/<name>` path segment, so a monorepo's `packages/core` is no longer taken for `@typesugar/core`. `fused()` recognises `lazy()` through the checker (renamed and namespace imports fuse; a local function called `lazy` does not). `take(n)`/`drop(n)` count like `slice` compiled or not (`take(NaN)` takes nothing, `take(2.5)` takes 2). New in `@typesugar/core`: `packageNameOfFile`, `declaredExportOf`. A package's own files importing it by its own name (Node's self-reference, or a tsconfig `paths` entry onto its source) now load its macros as project code, without approval.
- 11bee67: **Breaking:** syntax activation and operator, method and do-notation dispatch identify a typeclass by its declaration, not its name (PEP-060 item 13, wave 2). A marker's `@syntax-operators`/`@syntax-methods <TC>` tag is resolved in the marker module, so the module must declare, import or re-export the typeclass; a tag that resolves to nothing activates nothing and the importing file gets a warning. Migration: add `export type { TC } from "<where TC is declared>"` to the marker module (std's and fp's markers do). The typeclass index no longer merges two typeclasses that share a name (`TypeclassOpInfo.conflictedOps` is gone), and `OperatorCandidate`/`MethodCandidate` carry `typeclass: TypeclassRef`. `ResolutionScope`'s activation methods take a `TypeclassRef`. `registerSyntaxMarkerFallback` entries and the typeclass index's built-in seeds name a typeclass as `{ module, name }`, and `findSyntaxMarkerSpecifiers` takes one for operators and methods; these apply only to the declaration of that module and name, and only where the checker can't resolve the marker import (the playground). `let:`/`par:` use instances of std's `FlatMap`/`ParCombine` and `match` uses std's `Destructure`: an instance of a different typeclass with the same name (one declared in your own module) no longer serves them, while a renamed import of std's does. `resolveDoNotationInstance` takes the typeclass (`STD_FLATMAP`, `STD_PAR_COMBINE`). std now declares `Default` and `TypeGuard` as typeclasses, for their markers to re-export. The identity helpers (`TypeclassRef`, `sameTypeclassRef`, `TypeclassRefSet`, `followTypeclassSymbol`, `typeclassModuleOf`) moved to `@typesugar/core`; macros re-exports them. A marker's tag name is looked up in the module's exports before its scope, and a name that means only a default-lib global (lib.dom's `Range`) activates nothing, with the warning. A tag on an `export … from` statement still activates in source but warns, because `.d.ts` bundlers drop comments on export statements (put it on an exported `const`). A typeclass's module is read from package.json through the host the program was created with (`registerProgramHost`, called by the transformer), cached per program, and from the `node_modules/<package>` path where there is no file system. `sameTypeclassRef` compares a `{ module, name }` reference with a declaration's module, as `isSameTypeclass` does, and treats one package's ESM and CommonJS declaration files (`index.d.ts`, `index.d.cts`) of a typeclass as the same typeclass. std's do-notation fallback table (`resolveStdDoFallback`, which now takes the macro context) is consulted only for a marker import the checker can't resolve, like the syntax marker fallback.

### Patch Changes

- 5be714d: The configuration state (`config.get`/`set`/`load`/`runWith`) is shared by the ESM and CJS copies of `@typesugar/core` in one process, as the macro registry already was. The macro loader `require()`s macro packages, which load the CJS copy, so a `config.set()` (or `@typesugar/contracts`' `setContractConfig`) made through the ESM copy before the first transform used to be invisible to the macros.
- 7b0d998: State a package's `./macros` entry writes is now shared by the CommonJS and ESM builds. A `./macros` entry is loaded with `require()`, so it registered into the CommonJS copy of `@typesugar/core`/`@typesugar/macros` while the transformer read the ESM copy: Result sources and algebras (including fp's Option/Either algebras), generic derivations, syntax-marker fallbacks, diagnostic suppression rules and type rewrite providers registered that way were never seen. They now live on `globalThis`, as the macro registry and instance scanner already did, along with the loaded configuration, the suppression audit mode, the import-suggestion export index, `derived<…>()` outcomes, the resolution scope tracker, and the state the derivation strategies read (so a strategy works whichever build calls it). The built-in derivations are registered by whichever build loads first. New helper: `sharedAcrossBuilds(key, create)` in `@typesugar/core`. Only the built-in derivations write the derivation disk cache.

## 0.2.0

### Minor Changes

- e92220f: 1.0 public-API pruning (audit/ARCH-REVIEW-2026-11-TRIAGE.md, PR 3). Removes exports that
  nothing in the compiler used, that were deprecated, or that duplicated a newer API.

  **`@typesugar/core`**
  - Macro capabilities (`capabilities.ts`, never enforced): `createRestrictedContext`,
    `resolveCapabilities`, `DEFAULT_CAPABILITIES`, `MacroCapabilities`.
  - Prelude table (`prelude.ts`, never consulted): `DEFAULT_PRELUDE`, `getPreludeTypeclasses`,
    `getPreludeEntry`, `isPreludeMethod`, `isPreludeOperator`, `generatePreludeDeclaration`,
    `METHOD_TO_TYPECLASS`, `OPERATOR_TO_TYPECLASS`, `PreludeEntry`. The `resolution.prelude`
    config option is unchanged.
  - Manifest discovery (never called): `discoverManifests`, `createManifestRegistry`,
    `mergeManifestIntoRegistry`, `getManifestRegistry`, `resetManifestRegistry`,
    `DiscoveredManifest`, `ManifestDiscoveryOptions`, `ManifestRegistry`. The manifest schema types,
    `loadManifest` and `validateManifest` stay.
  - Diagnostics: `legacyToRichDiagnostic`, `printDiagnostic`, `printDiagnostics`,
    `renderDiagnosticsCLI`, and the `writer` option of `CLIRenderOptions` (only the printers read
    it). `renderDiagnosticCLI` stays.
  - `createInstanceLocation`, `InMemoryExpansionCache`.

  **`@typesugar/macros`**
  - The `impl("TC<T>", {...})`, `typeclass("Name")` and `instance("TC<T>", {...})` expression
    macros (`implMacro`, `typeclassMacro`), left over from the removed preprocessor. Use
    `/** @impl TC<T> */` and `/** @typeclass */` (JSDoc) or the decorator forms; they are the only
    forms. The instance scanner no longer recognises a `const x = impl("TC<T>", …)` initializer.
  - The runtime stubs `typeclass(name)` and `impl(desc, obj)` lose their expression overloads;
    `typeclass`, `impl` and the deprecated `instance` remain as decorators.
  - `generateStandardTypeclasses`, `getAllTypeclassDefs`, and the `SemigroupPrimitives` /
    `MonoidPrimitives` aliases (use `Semigroup` / `Monoid`).

  **`@typesugar/typeclass`**: `implMacro` and `generateStandardTypeclasses` re-exports.

  **`typesugar`**: the expression overloads of the `typeclass`, `impl` and `instance` stubs, as
  above.

  **`@typesugar/transformer-core`**
  - `isExtensionEnabled` and `fallbackNameLookup` (internal, unused).
  - `JSDOC_MACRO_TAGS` is now a `ReadonlySet<string>` of tag names instead of an identity map,
    without the dead `operators`/`operator` entries (no macro has either name; an `@operators` JSDoc
    tag is now left alone instead of being reported as an unknown macro tag).

  **`@typesugar/std`**
  - Range: the deprecated function API (`range`, `rangeInclusive`, `rangeBy`, `rangeReversed`,
    `rangeIterator`, `rangeToArray`, `rangeForEach`, `rangeMap`, `rangeFilter`, `rangeReduce`,
    `rangeContains`, `rangeSize`, `rangeFirst`, `rangeLast`, `rangeIsEmpty`) and the `RangeExt` and
    `RangeExtensions` objects. Use the extension methods: `(1).to(10).step(2).toArray()`. The
    `Range` type, `eqRange` and `ordRange` stay.
  - Legacy typeclasses that duplicated newer ones or had no instances: `Parseable` (and
    `ParseResult`), `Printable`, `Coercible`, `Defaultable`, `Copyable`, `Sized`, `Identifiable`,
    `Reducible`, `Zippable`, `Splittable`, `Searchable`, with all their instances
    (`parseableNumber`, `printableNumber`, `numberToString`, `defaultNumber`, `copyableArray`,
    `sizedString`, …). Use `Clone`, `Debug`, `Json`, or fp's `Show`.
  - `registerParCombine` (deprecated) and its generic fallback builder, which emitted an
    unimportable `getParCombine("X")` call. Declare an `@impl ParCombine<F>` instance instead.

  **`@typesugar/fp`**: the third Option/Result implementation (`ZeroCost`, `ZeroCostOptionOps`,
  `ZeroCostResultOps`, `ZeroCostOption`, `ZeroCostResult`, `ZeroCostOk`, `ZeroCostErr`, the
  `@typesugar/fp/zero-cost` subpath) and the `zeroCostOptionMacro`/`zeroCostResultMacro` macros
  that only inlined calls to it. fp's `Option` (`A | null`) is the zero-cost Option.

- 3709f72: Macro identity is (module, export name); validate's `assertType<T>()`; `is<T>(value)`
  - **`@typesugar/core`** (behaviour change, PEP-060 item 8): a macro that declares a `module`
    is now identified in the registry by its kind, `module` and `exportName ?? name`, not by
    its bare name. Two packages can register macros with the same name and both stay loaded.
    Before, the second registration threw "… is already registered" (or, between two
    `@typesugar/*` modules, was silently dropped), so whichever package loaded second lost
    that macro and every macro it registered after it. Registering the same definition again
    (an ESM/CJS or src/dist copy) is still a no-op. A different definition under one identity
    still throws, and so do two different module-less macros of one name and two macros
    claiming one labeled-block label. The bare-name getters (`getExpression(name)` and the
    others) return the module-less macro of that name, else the only macro of that name,
    else `undefined` when several modules provide it. They no longer return whichever loaded
    first. New: `getCandidates(name, kind)` and an optional `kind` argument on
    `getByModuleExport`. `getAll()` lists each macro once.
  - **`@typesugar/transformer-core`**: a call resolves to the macro of the module its import is
    declared in (named, aliased and namespace imports). The import-literal fallback for
    synthetic or detached nodes now picks by the import's module and imported name, and an
    import from `typesugar` that matches two packages' macros is left unexpanded with a
    warning rather than picking one. `@derive` names, JSDoc tags and decorator expand-order
    lookups use the file's imports when several modules provide a name
    (`lookupMacroByName`). `resolveModuleSpecifier` reads the package from the last
    `node_modules/` segment, so pnpm store paths (`node_modules/.pnpm/…/node_modules/@scope/pkg`)
    map to the package and not to `.pnpm`.
  - **`@typesugar/transformer`**: a `__typesugar_macros__` package with one conflicting macro
    still registers the rest and reports the conflict as a load warning.
  - **`@typesugar/validate`**: its macros now declare `module: "@typesugar/validate"`, so
    `assert<T>()` coexists with `@typesugar/testing`'s `assert(cond)` (also on the
    playground, which now preloads validate). New `assertType<T>()`, an alias of
    `assert<T>()` (the typescript-is and typia name), for files that import testing's
    `assert` as well. `is<T>(value)`, `assert<T>(value)`, `assertType<T>(value)` and
    `validate<T>(value)` now check `value` immediately (typia's form). Before, the argument
    was silently dropped and the call returned the checker function, so `if (is<T>(x))` was
    always true. More than one argument is a compile-time error.

- d3243f9: New `derived<TC<T>>()`: declare a derived instance once, in your own module,
  for a type you can't put `@derive` on (a library type such as `Feature` from
  `@types/geojson`):

  ```ts
  // geo-instances.ts
  import type { Feature } from "geojson";
  import type { Clone } from "@typesugar/std";
  import { derived } from "typesugar";

  export const cloneFeature = derived<Clone<Feature>>();
  ```

  - The call expands to the same code `@derive(Clone)` generates (one
    derivation, emitted once), with field instances from scope: a hand-written
    `Clone<GeoJsonProperties>` declared above it is used for `properties`.
  - The const is the instance: `summon`, `= implicit()` and method syntax find
    it in every file that imports the module, as they find a typed or `@impl`
    const. An `@impl` tag is optional (and must agree if present).
    `export const cloneFeature: Clone<Feature> = derived();` is the same
    instance, typed by its annotation, and its `.d.ts` is that annotation as
    written. Neither form leaves a `typesugar` import in the `.d.ts`.
  - Every typeclass `@derive` supports through a structural derivation (Eq,
    Ord, Clone, Debug, Hash, Default, Json, TypeGuard, Show, Semigroup, Monoid).
  - Errors: a field with no instance that can't be derived is TS9107 at the
    `derived` line, naming the field and its type; a type with free type
    parameters is TS9011 (not supported yet); anything but the initializer of a
    top-level `const` is TS9010. Two instances in scope at a use site are the
    existing ambiguity error.
  - Exported from the `typesugar` root and `@typesugar/typeclass` (runtime stub,
    like `summon`).

  **Deprecated: `summon` and `= implicit()` deriving in place.** When no
  instance is in scope they still derive one at the call site, a new copy at
  each call, but now warn once per typeclass and type per file with TS9009,
  which names the `derived` declaration to write. A later release removes the
  fallback, and such a call becomes TS9001. TS9001 for a type declared outside
  the project now suggests `derived<...>()`.

- 851809b: `match: switch` — the statement form of pattern matching. A `match:` label on
  a `switch` (activated by `import "@typesugar/std/syntax/match"`) keeps the
  switch, with arm bodies in place and plain `break`/`return`/`continue`/
  `throw`/fallthrough, and adds the exhaustiveness check (TS9226, as for the
  fluent form):
  - literal cases (literals, consts, enum members) compile to the same switch,
    label removed: the JavaScript is the hand-written switch;
  - destructuring cases (`case { type: "Point", coordinates: [x, y] }:`)
    compile to a switch on the shared discriminant with the bindings
    destructured in a block per case; built-in extractors (`case Some(v):`)
    work too, and cases with no shared discriminant compile to `switch (true)`;
  - `default:` covers the rest, except one that only throws (a runtime safety
    net), which keeps the check; an unreachable `default:` is a warning.

  Supporting changes: `LabeledBlockMacro.statement` (`"block"` | `"switch"`)
  selects the statement a label attaches to; `erasableSyntaxModule` removes a
  marker-only activation import from the output; a `MatchSwitch` diagnostic
  suppression rule hides TS2304/TS18004 for names a case binds and TS7028 on the
  `match` label in files that activate it.

- a591082: New warning TS9804, "operator syntax not activated" (the operator counterpart
  of TS9224). Since PEP-052, `a + b` only dispatches to a typeclass's `@op +`
  method in a file that imports the typeclass's `/ops` marker (or declares the
  typeclass). Without the import, the operator silently stayed native JavaScript.
  Now, when the operand type has an in-scope instance of a typeclass that maps
  the operator, the transformer warns at the operator and names the import to add.
  For example: `Add import "@typesugar/std/syntax/numeric/ops";`. The warning
  covers binary and prefix-unary `@op` operators, including `===`/`!==` on Eq
  types.

  It only fires when activating the typeclass would actually rewrite the
  expression. It never fires for primitive operands, for types with no instance,
  in activated or `"use no typesugar"` files, or for operators no `@op` maps. Use
  `// @ts-no-typesugar operators` to keep a native operator on purpose.
  - `@typesugar/core`: the `TS9804` descriptor, and `findSyntaxMarkerSpecifiers()`
    for reverse lookup of registered marker specifiers.
  - `@typesugar/macros`: `getInactiveOperatorCandidates()`.
  - `@typesugar/transformer-core`: the hint, in `operator-activation.ts`.

- d8f810b: PEP-052 Wave 2: labeled-block macros are now import-scoped (`@syntax-labels`
  activation), matching the operator/method syntax gates.
  - BREAKING (pre-1.0): `let:`/`seq:`/`par:`/`all:` do-notation comprehensions
    only expand in files that import `@typesugar/std/syntax/do`, and bare
    `requires:`/`ensures:` contract blocks only apply `@contract` in files that
    import `@typesugar/contracts/syntax`. The explicit `@contract` decorator form
    is unaffected (importing the symbol is the opt-in).
  - NEW: TS9224 warning when a block-shaped label matches a registered macro
    whose syntax is not activated, with a help hint naming the exact import to
    add (unexpanded do-notation is still valid JS — `x << effect()` silently
    becomes a bit-shift — so the hint matters).
  - NEW: `@syntax-labels <macroName>` activation-marker tag (read alongside
    `@syntax-operators`/`@syntax-methods`) and an optional `syntaxModule` field
    on `LabeledBlockMacro`/`AttributeMacro` that feeds the TS9224 hint and
    doubles as a resolution-free activation fallback — an import specifier
    exactly matching a macro's `syntaxModule` activates it even in hosts that
    cannot resolve modules (the playground's in-memory host, virtual file
    names).
  - FIXED: ordinary loop labels colliding with macro label names
    (`all: for (…)`) were dispatched to the macro (a hard error) when the file
    had the syntax activated; labeled non-blocks are no longer dispatch
    candidates at all.
  - FIXED: an expression-position comprehension in a file that never activates
    do-notation was text-rewritten by the preprocessor and then left mangled
    (invalid JS) by the gate; the preprocessor is now gated on activation too,
    leaving such files untouched.
  - FIXED: activation markers (all kinds, operators/methods included) were
    silently dropped in files rewritten by the expression-comprehension
    preprocessor — the re-parsed file isn't part of the `ts.Program`, so
    checker-based marker resolution failed. Markers now resolve against the
    program's own copy of the file.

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

- 563e46b: PEP-052 Wave 6: resolution-free operator/method syntax-marker fallback,
  closing the gap for hosts (the browser playground) that cannot resolve
  modules via the checker.
  - NEW: `@typesugar/core` exports `registerSyntaxMarkerFallback`/
    `getSyntaxMarkerFallback` — a small, provider-declared registry that lets a
    package register "this exact import specifier activates operator/method
    syntax for typeclass X" without needing real module resolution.
    `scanImportsForScope` consults it as a purely additive fallback alongside
    the existing checker-based marker discovery.
  - NEW: `@typesugar/std` registers all 21 of its syntax markers (13 method +
    8 operator) via this mechanism from its `./macros` entry; `@typesugar/fp`
    registers its one marker (`@typesugar/fp/syntax/show`) from its root `.`
    entry (fp has no separate `./macros` compile-time entry).
  - FIXED: `@typesugar/playground`'s `transform()` — the actual in-memory host
    this wave exists for — never loaded std's or fp's compile-time
    registrations at all (both were only imported for runtime values via a
    separate iframe-sandbox bundle). A playground snippet importing e.g.
    `@typesugar/std/syntax/eq/ops` could not activate Eq operator syntax.
    Fixed with two side-effect imports; verified negligible bundle-size impact.

- 8aaf40f: PEP-053 Wave 2: source-based instance extraction now covers everything the
  static builtin table covered. Auto-specialization recognizes instances across
  import aliases (including renames), identifier-alias consts
  (`const stdFlatMapArray = flatMapArray`), zero-arg factory instances
  (`eitherFunctor<E>()`), indirect object-literal members
  (`map: optionFunctor.map`, shorthand `{ map }`), and companion paths
  (`Point.Numeric`). Acceptance criteria are unified across both pipelines:
  an `@impl`/`@instance` tag OR a typeclass-shaped type annotation suffices.

  Cross-module method bodies that reference the instance module's local helpers
  or imports are NOT inlined — those calls fall back to dictionary passing
  (always correct) instead of capturing dangling identifiers.

  The extraction implementation is now shared (`@typesugar/macros`
  instance-extraction module) and consumed by both the legacy transformer and
  transformer-core, replacing the duplicated per-pipeline copies. New
  `cloneNodeDeep` utility in `@typesugar/core` protects foreign-file ASTs from
  in-place position stripping during inlining.

- c56886c: PEP-054: Rename "SFINAE rules" to "diagnostic suppression rules"

  "SFINAE" borrowed C++ template-metaprogramming terminology (overload-resolution
  failure) for a mechanism that actually suppresses a TypeScript diagnostic when
  typesugar's macro transformer will resolve it at emit time — an unrelated,
  misleading analogy. Renamed throughout to `DiagnosticSuppressionRule` and its
  family.
  - **`@typesugar/core`** (breaking): `packages/core/src/sfinae.ts` and
    `sfinae-rules.ts` are renamed to `diagnostic-suppression.ts` and
    `diagnostic-suppression-rules.ts`. Every exported symbol is renamed:
    `SfinaeRule` → `DiagnosticSuppressionRule`, `SfinaeAuditEntry` →
    `DiagnosticSuppressionAuditEntry`, `SfinaeEvalResult` →
    `DiagnosticSuppressionEvalResult`, `registerSfinaeRule(Once)` →
    `registerDiagnosticSuppressionRule(Once)`, `clearSfinaeRules` →
    `clearDiagnosticSuppressionRules`, `getSfinaeRules` →
    `getDiagnosticSuppressionRules`, `getSfinaeAuditLog`/`clearSfinaeAuditLog` →
    `getDiagnosticSuppressionAuditLog`/`clearDiagnosticSuppressionAuditLog`,
    `isSfinaeAuditEnabled`/`setSfinaeAuditMode` →
    `isDiagnosticSuppressionAuditEnabled`/`setDiagnosticSuppressionAuditMode`,
    `evaluateSfinae` → `evaluateDiagnosticSuppression`. No deprecated aliases
    (pre-1.0, matching PEP-053's precedent). The `TYPESUGAR_SHOW_SFINAE`
    environment variable is renamed to `TYPESUGAR_SHOW_SUPPRESSED_DIAGNOSTICS`.
  - **`@typesugar/macros`** (breaking): `sfinae-rules.ts`/`sfinae-registration.ts`
    renamed to `diagnostic-suppression-rules.ts`/`diagnostic-suppression-registration.ts`.
    `SfinaeRegistrationOptions` → `DiagnosticSuppressionRegistrationOptions`,
    `registerAllSfinaeRules` → `registerAllDiagnosticSuppressionRules`,
    `ALL_SFINAE_RULE_NAMES` → `ALL_DIAGNOSTIC_SUPPRESSION_RULE_NAMES`. Individual
    rule creator functions (`createExtensionMethodCallRule`, etc.) are unchanged.
  - **`@typesugar/transformer`** (breaking, CLI): the `--show-sfinae` flag is
    renamed to `--show-suppressed-diagnostics`. No deprecated alias — the old
    flag is now silently ignored (typesugar's CLI does not error on unrecognized
    flags), so scripts/CI invocations using the old name will stop enabling
    audit mode without a warning. Update any tooling that passes `--show-sfinae`
    or reads `TYPESUGAR_SHOW_SFINAE`.
  - **`@typesugar/lsp-server`, `@typesugar/playground`**: internal call sites
    updated to the renamed core/macros exports; no public API changes.

  Not renamed (deliberately out of scope, see PEP-054): `type-rewrite-registry.ts`
  (a separate, correctly-named mechanism), and PEP-011/PEP-034's own historical
  titles.

- 51a72ca: `typesugar check` no longer hides real errors next to a rewritten operator. A
  `DiagnosticSuppressionRule` can now report `replacementDiagnostics` in place of a diagnostic it
  suppresses (identical ones are reported once; if computing them throws, the original is kept).
  `RewrittenOperatorResult` uses it to re-check the arguments after a rewritten `a * b`, since tsc
  reports only a call's first failing argument: `g(a * b, 5)` with a `string` parameter is now
  an error at `5`. `OperatorOverload` uses it to report a rewritten value used as a number, which
  TypeScript (typing `a * b` as `number`) accepts and which threw at run time:
  `(a * b).toFixed(2)` (TS2339), `const n: number = a * b` (TS2322, also for `+`), a `number`
  argument (TS2345), and `a * b > 0` when `>` isn't rewritten (TS2365).

### Patch Changes

- 612112b: Fixes from the 2026-11 architecture review (audit/ARCH-REVIEW-2026-11-TRIAGE.md):
  - A decorator the file implements itself is no longer taken for a macro of the same name:
    `function reflect(t) { … }  @reflect class A {}` keeps the user's `@reflect` instead of
    dropping it and emitting `__A_meta__`. An ambient declaration (`declare function reflect`)
    still reaches the macro.
  - Every opt-out feature in docs/guides/opt-out.md now works. `"use no typesugar typeclasses"`
    turns off `@typeclass`, `@impl`/`@instance` and `summon`/`summonAll` (it was accepted and
    ignored), and `"use no typesugar derive"` covers a JSDoc `/** @derive … */` tag as well as
    the decorator. Core exports the feature names as `OptOutFeature`/`OPT_OUT_FEATURES`, and a
    macro can declare the feature that turns it off (`optOutFeature`), checked by
    `isMacroOptedOut`.
  - An expression-position comprehension (`const f = (x) => par: { … } yield: { … }`) in a file
    that hasn't activated the label syntax gets the TS9224 hint, as the block form does, instead
    of only TypeScript's syntax error.
  - An ambiguous typeclass method-sugar instance (and a failure resolving one) is reported at the
    call, not at the start of the file.
  - TS9602 for an imported generic function says that only same-file functions are specialized,
    instead of advising a different declaration form.
  - std's `ordArray(O).lessThan` and the other comparison methods no longer rebuild the `Ord` and
    `Eq` dictionaries on every call.

- de93aa3: Macros inside `assert(...)` expand. The argument used to be instrumented before the macros in
  it ran, so `assert(showAll(xs, summon<Show<number>>()) === "…")` compiled to
  `(values[i] = summon)()` and threw "summon() must be processed by the typesugar transformer" at
  run time, and `extend(x).m()` / extension methods inside it were skipped. Expression macros can
  now set `expandArgumentsFirst: true` to receive their arguments already expanded; `assert` does,
  and instruments the expanded expression (the diagram still shows the values of the parts of the
  source the expansion kept).
- e3065ec: `typesugar check` and `build` type-check the expansion of the constructs whose bound names the
  source as written can't check: a do-notation comprehension's steps, a `match:` case's pattern,
  an `ensures:` block's `result`. `fetchAge(user.nme)` in a `let:` was reported only by `--strict`,
  at its position in the expanded code; it is now reported by plain `check` and `build`, at the line
  you wrote. Only what lies inside those constructs is reported, and an error that exists only in
  generated code is left out (`--strict` still reports everything).

  The expanded program reuses the first program's SourceFile for every file the macros didn't
  change, so `--strict` is cheaper too (examples/basic: 1.2 s to 0.9 s, 512 MB to 374 MB peak), and
  `--strict` reports an error at the line you wrote when it maps to one.

  `filterDiagnostics` takes an optional `onSuppressed(diagnostic, ruleName)` callback.

- 4d4ce68: `typesugar check` (and the IDE) no longer reports errors for code the transformer handles,
  found by type-checking every package example:
  - `@reflect interface User` was TS1206 ("Decorators are not valid here"): the MacroDecorator
    rule's name table missed it. Any registered attribute macro's decorator is now suppressed.
  - `.show()` for a `/** @typeclass */ interface Show` the file declares itself was TS2339: the
    rule only knew the standard typeclasses' methods. It now reads the program's typeclasses, as
    the rewrite does.
  - `ensures: { result >= 0; }` was TS2304 "Cannot find name 'result'" and `ensures: (r) => …`
    TS7006, in files that import `@typesugar/contracts/syntax`. A new ContractBlock rule
    suppresses exactly those two.
  - `eff.map((x) => …)` with `import { EffectExt }` was TS2339 and TS7006: the rule matched the
    receiver against the generic `Effect<A, E, R>` parameter with plain assignability. It now uses
    the transformer's own match (`receiverMatchesFirstParam`, moved to `@typesugar/core`), and an
    untyped callback parameter of a rewritten call is not "implicitly any".
  - `summon<Read<User>>()` against the published `@typesugar/sql` was TS9001 "No instance found
    for `Read$1<User>`": its bundled `.d.ts` declares `interface Read$1` and exports it
    `as Read`. A typeclass renamed that way is keyed by its exported name.

- f8dcade: A derived `Clone` of a class returns an instance of that class: the copy is
  created with the original's prototype (`Object.create(Object.getPrototypeOf(a))`)
  and its own fields copied onto it, so methods, getters, `instanceof` and a
  subclass's overrides work on the clone. It used to be a plain object typed as
  the class. A class whose instances can't be copied field by field, one with a
  `#private` member (or an `accessor` field) or one that extends a built-in such
  as `Map`, is now a TS9106 error that says why, instead of a broken clone.

  Generated code no longer prints a comment from the user's file inside an empty
  argument list (a derived `Map` clone printed `v.slice(/** @derive(Clone) */)`):
  `stripPositions` and the derivation parser reset node lists' positions too.

- 2543157: A left-nested binary chain deeper than about 2,000 levels (a long string
  concatenation or arithmetic line, as generated code has) failed with
  "Transform failed: RangeError: Maximum call stack size exceeded": the macro
  visitor recursed once per level, as did hygiene's binding scan, the pipeline's
  source-map walk and its scratch-token pass. They now walk such chains with a
  loop (same steps, same order, same output), and the operator rewrite rejects an
  arithmetic operand before the checks that walk up the node's ancestors. A
  20,000-term concatenation transforms in well under a second; plain tsc handles
  that depth too. `@typesugar/core` exports the iterative walker,
  `forEachDescendant`. In a file with a macro expansion
  too: the import cleanup's reference scans and the source map's output-token pass recursed
  once per level and overflowed on such a chain.
- c5ebf64: Security: a dependency's config is never read, and the editor ignores a dependency's own
  project. Opening a file inside `node_modules/evil` in VS Code gave it the project
  `node_modules/evil/tsconfig.json`; the language-service plugin attached to it and loaded
  config from `node_modules/evil`, which ran evil's `typesugar.config.cjs` in the editor and let
  a `"typesugar": { "security": { "allowedMacroPackages": ["evil"] } }` block in evil's
  package.json approve evil's macros for your own project. Now:
  - no host reads a config file or a package.json `"typesugar"` block inside a `node_modules`
    directory (by real path); a search starting inside one walks past it to the project's
    config;
  - the language-service plugin does nothing in a project whose tsconfig is inside
    `node_modules`;
  - config is kept per project: a `TransformationPipeline` given `config` (`config.capture()`
    after `config.load()`; `createPipeline`, the editor and the ts-patch entry do this) makes
    that project's config current around its work (`config.runWith()`), so one editor or Node
    process serving two projects applies each project's config to its own files only.

- d79d995: `/** @derive(Eq) */` on an `enum` was silently ignored; it is now TS9102, like
  `@derive` on a `const` or a function (another macro tag on an enum warns that it
  was ignored).

  Documentation that mentions `@derive` no longer trips TS9102: on a declaration
  `@derive` can't apply to (a derive macro's own `const`), a `@derive(X)` line
  followed by prose (`@derive(Read) — derives a Read instance`) is documentation,
  and a macro tag after an `@example` tag (`@example` then `@derive(Validation)` on
  its own line) is example code, like one in a fenced example. A bare
  `@derive(Eq)` line on a `const` is still TS9102.

- 0b5bcf8: `@derive` on something that is not an interface, class or type alias is error TS9102 at the tag,
  with help that points at `derived<TC<T>>()` for a variable. A JSDoc `@derive` on a `const` used to
  be ignored without a word, and one on a function only warned.
- a070a0c: Every reader of a `@derive` / `@deriving` JSDoc tag uses one parser, `deriveTagNames` (exported
  from `@typesugar/core`), so they agree with the derive macro on what a type derives. Method syntax
  matched the typeclass name anywhere in the tag's comment: with `@derive(Eq)` and a description
  line that mentioned "Show", `p.show()` became `Point.Show.show(p)`, a companion that never
  exists. The TS2339 suppression rule took every word of the comment as a derive name, the
  auto-derive check and std's `Destructure` planner had the same kind of match, and the instance
  scanner dropped the last name of `@derive Eq, Clone` when a description line followed. Tags in
  prose or fenced examples no longer count in any of them.
- 01a547c: `derived<Eq<Array<number>>>()` reported TS9107 for a field named
  `__@unscopables@22`, and `derived<Eq<Map<string, number>>>()` silently
  generated an `Eq` that compared `a["__@toStringTag@35"]`: a built-in type from
  TypeScript's lib was "derived" from its methods and internals. It is now
  TS9106, saying it is a built-in and to use a library's instance (std's) or
  an `@impl` of your own; `summon`'s TS9001 help for one no longer points at
  `derived<...>()`.

  An `@impl` tag on a `derived<...>()` const is compared with the call's type
  argument as types, not as text: an alias of the type (`/** @impl Eq<P2> */`
  with `type P2 = Pt` on `derived<Eq<Pt>>()`) agrees, and the tag's typeclass
  is resolved through imports and aliases.

- 2694138: `derived<Eq<Readonly<Point>>>()`, `Partial<Point>`, `Record<"a" | "b", number>`,
  `Pick<Point, "x">` and the lib's other utility types were refused as
  "built-in" (TS9106), because the check read the type's alias, which the lib
  declares. It now reads the resolved type's own symbol: only an interface or
  class declared in TypeScript's lib (Array, ReadonlyArray, Map, Set, Date,
  Promise, ...) is a built-in, so the utility types derive from their fields,
  and an alias of a built-in (`type Nums = number[]`) is refused like the
  built-in itself instead of being "derived" from `__@unscopables`. A utility type over a built-in
  (`Readonly<Map<string, number>>`, `Readonly<Set<T>>`, `Partial<Date>`, or an alias of one) is a
  built-in too, TS9106, instead of being derived from the built-in's internals
  (`a["__@toStringTag@24"]`). Decided by the type the utility maps, by symbol: a user interface that
  extends a lib type (`interface AppError extends Error { code: number }`) is not a built-in, and
  `Readonly<AppError>` derives like `AppError` does, though some of its properties are declared in
  lib's `Error`.
- 3ae83a6: The values `@derive(Destructure)` declares (the constructor functions `Point`, `Circle` and their
  instances) can be imported, called and re-exported by name before expansion. Checked as written,
  the source reported `export { Circle } from "./shapes"` and `import { Circle }` as TS2305,
  `Point(1, 2)` as TS2693 and `Circle(2)` in the deriving file as TS2304, so `emitDeclarations` (tsup's
  `withTypesugar`) wrote nothing for an index file that re-exports them. A derive macro can now say
  which names it declares (`generatedNames`), and the `DerivedDeclarationReference` suppression rule
  accepts exactly those. `typesugar build` keeps those names in the JavaScript's imports and
  re-exports, which TypeScript dropped as type-only.
- 7d84596: Docs and comments brought in line with the extractor typing, covering-match,
  marker-type and scoping fixes: the fp README's `Some`/`None` output (the
  assertion, no `MatchError`), the std and macros READMEs on when a match has no
  throw, the umbrella README on markers being types, the reserved TS9702 (no
  "automatic"/"explicit" modes in 1.0), and core's prelude, resolution-scope and
  `ResolutionConfig` comments (the mode and prelude are not read).
- 3460709: `==` and `!=` now dispatch through std's `Eq` the same way `===` and `!==` do.
  Before, in a file that imports `@typesugar/std/syntax/eq/ops`, `a === b` called
  `Eq.equals(a, b)` but `a == b` stayed a reference comparison, and without the
  import TS9804 warned for `===`/`!==` but not for `==`/`!=`. Now `a == b` compiles
  to `Eq.equals(a, b)`, `a != b` to `Eq.notEquals(a, b)`, and TS9804 covers all four.
  Comparisons with `null` or `undefined` (`a == null`) and primitive operands stay
  native, as before. For reference identity in a file that activates Eq, write
  `Object.is(a, b)`: it is a call, so it is never rewritten.
  - `@typesugar/macros`: a typeclass method may carry several `@op` tags, one per
    operator, for equivalent spellings of the same operation (`@op ===` and
    `@op ==` on `equals`). Every tag maps its operator to the method. New
    `extractOpsFromJSDoc()` returns all of a member's `@op` operators, and
    `TypeclassMethod.operatorSymbols` lists them; `extractOpFromJSDoc()` and
    `operatorSymbol` keep returning the first. The built-in `Eq` seed maps `==`
    and `!=` too.
  - `@typesugar/std`: `Eq.equals` is tagged `@op ===` and `@op ==`, and
    `Eq.notEquals` `@op !==` and `@op !=`.
  - `@typesugar/transformer-core`: TS9804's help for `===`/`!==`/`==`/`!=` names
    `Object.is(a, b)` as the way to keep reference equality. The operator rewrite
    now honors the documented `operators` opt-out (`// @ts-no-typesugar operators`,
    `"use no typesugar operators"`); before, only `extensions` stopped it, so the
    `operators` opt-out silenced TS9804 but still rewrote in an activated file.
  - `@typesugar/core`: the TS9804 explanation covers `==`/`!=` and `Object.is`.

- aa8c52f: `import "@typesugar/std/syntax/do"` is removed from the compiled output once the file's comprehensions are expanded, as `syntax/match` already was. It only activates the `let:`/`par:` labels; left in, it made `@typesugar/std` a runtime dependency of every do-notation user and loaded std's instances for nothing. A comprehension that calls one of those instances (static-style `Iterable`/`AsyncIterable`) still imports it by name.
- 810833a: An imported object or namespace supplies extension methods only when its import opts in
  (PEP-064): a JSDoc `/** @extension */` on the import declaration, or `import * as X`. A
  typeclass instance declared with `/** @impl */` needs neither; one made
  by `derived<TC<T>>()` needs the tag (its `.d.ts` is a plain annotation). A
  function named after the method (`import { clamp }`) is unchanged. A type-only import never
  supplies extensions, nor does an import shadowed by a local at the call, and `typesugar
check` now hides TS2551 as well as TS2339 on a rewritten call and keeps both in a scope opted
  out of extensions. Before, any imported object with a member whose first parameter accepted the
  receiver was a provider, so `user.info()` with `log.info(msg: unknown)` imported became
  `log.info(user)`, and `typesugar check` hid the TS2339. Add the tag to imports of extension
  objects such as `EffectExt`:

  ```ts
  /** @extension */
  import { EffectExt } from "@typesugar/effect";
  ```

- 0435dc6: Instances for types you don't own (a library type such as `Feature` from
  `@types/geojson`), written in your own module and imported, now resolve
  everywhere:
  - An `@impl Clone<Feature>` for a generic whose type parameters all have
    defaults matched `summon<Clone<Feature>>()` but not a value typed `Feature`,
    so `implicit()` and `f.clone()` (with a bare `import "./instances"`) missed
    it. The bare name now matches its default instantiation.
  - `implicit()` resolves its instance by the inferred type, not only by its
    printed name (`Feature<Geometry, GeoJsonProperties>` never matched
    `Feature`).
  - `summon` in an instance's own initializer no longer resolves to that
    instance (`const cloneFeature = cloneFeature`, a ReferenceError at load), so
    `/** @impl Clone<Feature> */ export const cloneFeature =
summon<Clone<Feature>>();` derives it once, for importers to use.

  TS9101's explanation and the error-messages guide no longer tell you to wrap
  a library type in a newtype; they point to the typeclasses guide's new
  "Instances for types you don't own" section.

- 8b4060d: Diagnostics suggest `/** @impl Typeclass<Type> */` for a hand-written instance. The
  "no instance" help used to say "provide @instance Eq<Color>", and a bare `@impl` said
  `@impl("Type")` / `@impl(Typeclass, Type)`: decorator forms, which TypeScript rejects
  on a `const`.
- a6584d7: Docs: instances are declared with `/** @impl Typeclass<Type> */` on a const
  - The `@typesugar/typeclass` README quick start showed `@instance("Show<number>")`
    as a decorator on a `const`, which TypeScript rejects (TS1206: decorators are
    not valid on variables). It now uses `/** @impl Show<number> */`.
  - The TS9002 and TS9003 explanations no longer show the decorator-on-a-const
    "legacy" form, and TS9006, TS9007/TS9050, TS9104, TS9401, TS9802 and TS9803
    recommend `@impl` instead of `@instance`.
  - The TS9001 and TS9102 error pages' examples are rewritten against what the
    transformer does: `p1 === p2` on a type with no `Eq` instance is not TS9001
    (it stays reference equality, with no diagnostic); TS9001 comes from
    `summon` on a type parameter or on a type with no instance that can't be
    derived. TS9102's page described a missing field instance (that is TS9101)
    and showed an `@noDerive` field annotation, which doesn't exist.

- c9a1e3e: A call that `= implicit()` completes with an instance from a package's `.d.ts` (std's `ordNumber`, a
  library's `Point.Eq`) warns TS9602, as the same call with the instance written out already did: the
  declaration has no method bodies, so the call keeps dictionary passing. It used to fall back without
  a word, and the specialization guide said a specialized copy was made.
- 810c4d8: An imported function is an extension for `recv.method(args)` only when it can take the rewritten call: the receiver plus the call's arguments (any number with a spread argument). Found porting remeda: a generic first parameter accepts almost any receiver, so remeda's one-parameter `isArray<T>(data: ArrayLike<unknown> | T)` matched `Array.isArray(c)`, and for a method the receiver lacks the same mismatch could pick an import that can't take the call over one that can, or report a false ambiguity between them. The rewrite, the `ExtensionMethodCall` diagnostic rule and the unused-import check share the check, so `typesugar check` keeps the TS2339 of a call no import can take.
- 4b0d84d: An `@impl` instance's method is inlined into another module only where every name its body uses
  resolves there to the same declaration. `ordNumber.eqv(NaN, NaN)` in a file that imports only
  `ordNumber` compiled to `compareNumber(NaN, NaN) === EQ`, a ReferenceError at run time, because
  `@impl` registered its methods without the symbols their names resolve to and the call site
  accepted any name that resolved to nothing. Such a call now goes through the instance and warns
  TS9602 naming the identifier. A type name in an inlined body that doesn't resolve to the same type
  at the call site is written through an import type, and the method's own type parameter as the call
  instantiates it, so the expansion type-checks under `typesugar check --strict`.
- 977888e: An `@impl` method whose body uses a class as a value (`make: (n) => new Pt(n)`) is no longer
  inlined where the call site imports that class only as a type (`import { isPt, type Pt }`,
  `import type { Pt }`, or through an `export type` re-export). It compiled to `new Pt(3)` with no
  binding for `Pt`, a ReferenceError at run time, and the build exited 0. Such a call now goes
  through the instance and warns TS9602 naming the identifier; a plain value import still inlines.
- 283fe78: A real `@derive`/`@impl`/`@opaque`/`@typeclass` tag written after an
  `@example` section was silently ignored on any declaration: every tag after
  `@example` was treated as example code, so `/** A point. @example const p =
…; @derive(Eq) */ interface Point` got no companion (a ReferenceError at run
  time), and a `@typeclass` or `@hkt` below a fenced `@example` registered
  nothing. As in JSDoc itself, an `@example` now ends at the next line-start
  tag; only a line inside a ```fence is example code. Fence example code that
shows a`@derive` line.
- eb6e5a8: A library's `@derive` companions are found by its consumers. `/** @derive(Eq) */ export interface
Point` in a published package used to be invisible from its `.d.ts`: a consumer's `p1 === p2` stayed
  a reference comparison and `summon<Eq<Point>>()` derived a second instance with TS9009. The instance
  scanner now reads an exported type's companions (`Point.Eq`) from its `@derive` tag, and each
  generated companion carries an `/** @impl Eq<Point> */` tag that declaration emit keeps (the
  decorator form leaves no `@derive` in a `.d.ts`). Operators, `summon`, `= implicit()` and method syntax
  resolve them like any other instance, through the type's own binding (`import { Point
as P }` gives `P.Eq`). The same works between two source files of one program, whichever is
  transformed first.

  The scanner no longer takes a function or class for an instance because its JSDoc shows an `@impl`
  example (typesugar's own `impl()` declaration made `= implicit()` pass `impl` as an `Eq<Point>`), and
  ignores `@impl`/`@derive` tags in prose and fenced examples. A macro error on a JSDoc tag's
  arguments no longer crashes the CLI's diagnostic printer.

- 0780883: `match()`: exhaustiveness agrees with the code it generates
  - An arm that names a field its variant declares optional
    (`.case({ k: "b", extra })` with `extra?: string`) tests `"extra" in` the
    value, so `{ k: "b" }` matched no arm and threw `MatchError` at run time, yet
    the match was accepted as exhaustive. Such an arm no longer covers the
    variant: TS9226 reports it and names the optional field. Add an arm for the
    rest (`.case({ k: "b" })`) after it. `match: switch` destructures instead of
    testing, so there the same case still covers the variant and binds
    `undefined`.
  - Enum members are constant patterns: `.case({ k: K.A, n })` tests
    `k === K.A`, and the arms count for exhaustiveness as the members' values.
    Before, `K.A` had no test at all (the arm matched any value with an `n`) and
    the match reported "missing variants". A qualified name is a constant only
    when its type is one literal value; any other sub-pattern the macro can't
    compile is now an error instead of matching anything.
  - A tuple pattern of the tuple's length with only bindings (`[x, y]` on
    `[number, number]`), or `[head, ...rest]` on a tuple at least that long,
    covers the tuple type: no "not enumerable" TS9226.

- 2252df8: A fluent `match()` on a value TypeScript has narrowed reads it at its declared type. The expansion
  reads the scrutinee from a const, which had the narrowed type: after `const circle: Shape = { kind:
"circle", radius: 5 }`, `match(circle)...case({ kind: "square", side })` expanded to a `case
"square":` TypeScript called unreachable (TS2678) and a `side` it typed `unknown` (TS18046), so
  type-checking the expansion (`typesugar check --strict`) reported 5 errors on std's showcase, all
  in valid code. The const is now asserted back to the declared type, `const _circle = circle as
Shape;` (as the file can name the type: an import type when the file doesn't import it). Only the
  members the narrowing removed that are of the kind left come back, so `Shape | null` narrowed to
  `Shape` stays non-null. The JavaScript is unchanged: the assertion is erased.

  `typeToPortableTypeNode` (exported from `@typesugar/core`) writes a type as a type node a given
  file can contain; the declaration emit's `@opaque` annotations use it too.

- 8b0526f: A type or `@opaque` companion declared in a `.mts`/`.cts` file is named with the extension
  TypeScript's module resolution expects: `.mjs`/`.cjs` (or the file's own `.mts`/`.cts` where
  the project writes TypeScript extensions, `allowImportingTsExtensions` /
  `rewriteRelativeImportExtensions`), not `.js`. `typeToPortableTypeNode` wrote
  `import("./lib/shapes.js").Shape` for a type in `shapes.mts` -- TS2307 under `--strict`, an
  `any` read inside a fluent `match()` that asserts its scrutinee to it, and a wrong inferred
  `@opaque` annotation in emitted declarations -- and an erased `@opaque` method call imported its
  companion function from `./opt.js` for an `opt.mts`, which fails at run time. Both use
  `sourceSpecifierExtension` (exported from `@typesugar/core`). An extensionless (bundler)
  import of a `.mts`/`.cts` file gets its `.mjs`/`.cjs` extension, which extensionless
  resolution needs.
- 6f70351: `@opaque` annotations are kept as written in every position, and expanded code is checked against
  the runtime view of opaque types (`opaqueTypesAsUnderlying`: `Option<number>` is `number | null`).
  Annotation stripping covered only a variable or parameter default initialized by an erased
  constructor of a same-project type, so `function fo(o: Option<number>)` called as `fo(Some(2))`
  (now `fo(2)`) and `const a: Option<number> = Some(3)` with fp's `Option` failed `strictOutput`, and
  the declarations emitted from the expanded program lost the opaque type where it did strip.
  `strictOutput` and `typesugar build --strict` serve every file in that view.
- 2b2fda8: A line's `// @ts-no-typesugar` marker is found after a template literal with a substitution. The
  comment scanner read the `}` closing `${...}` as a plain brace and the template's closing backtick
  as the start of a new template, which swallowed the comment, so ``grammar`a ${y}` // @ts-no-typesugar``
  still expanded the macro.
- 4f6ad83: PEP-034: Unified SFINAE registration and shared IDE infrastructure
  - Unified all SFINAE rule registration into `registerAllSfinaeRules()` to prevent drift between IDE paths
  - New `@typesugar/lsp-common` package with shared position mapping, AST helpers, and macro code actions
  - Added `getApplicableRefactors` and `getCompletionEntryDetails` to the TS plugin language service
  - Diagnostic parity test suite exercising all 6 SFINAE rules
  - Zed extension workspace detection (only starts LSP for typesugar projects)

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

- 053978c: PEP-053 Wave 1: specialization is now an always-on compiler optimization, not
  an API.
  - REMOVED: the `specialize()`, `specialize$()`, `mono()`, and `inlineCall()`
    macros and runtime stubs, the `fn.specialize(dict)` extension-method rewrite,
    and the `@typesugar/specialize` package (including the `Specialized<F, N>`
    type). Calls that pass a known typeclass instance auto-specialize — no
    annotation needed; use `// @no-specialize` to opt a call out.
  - REMOVED: `createSpecializedFunction`, `canFlattenToExpression`, and the
    `SpecializeOptions` type from `@typesugar/macros` (dead once the explicit
    surface was gone), and the TS9601/TS9221 diagnostics.
  - FIXED: `// @no-specialize-warn` previously disabled specialization entirely
    (substring collision with `// @no-specialize`); it now only suppresses the
    TS9602 skip warning. Both markers now also work on a comment line
    immediately above the call, matching the documented form.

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

- cf7c08b: `typesugar check --strict` / `build --strict` type-check the expansion the build itself makes (the
  code it emits, and the declarations come from), and filter its diagnostics against that expanded
  program. It used to expand detached copies of every file first, where the macros asked the checker
  about nodes it never bound: some calls expanded wrongly or not at all (fp's `case Some(v)` in a
  `match: switch`), errors such as "Cannot find name 's'" for a parameter leaked into the source's own
  diagnostics, and the expanded program's diagnostics were filtered against the source as written,
  whose text their positions don't refer to. An error the source already reports is not repeated at
  its expanded position.

  A prose "@opaque" in a JSDoc comment ("a call on an @opaque type") is no longer read as an `@opaque`
  tag: typesugar's own `index.d.ts` got a syntax error in the `--strict` view of `@opaque` types, and
  a library's `.d.ts` could register an interface as opaque.

- 2f1744b: TS9602 (auto-specialization skipped) is in the diagnostic catalog, with an explanation and a
  docs/errors page: it was the only typesugar code emitted as a bare "[TS9602]" string. The warning's
  text is unchanged.

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
