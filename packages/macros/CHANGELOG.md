# @typesugar/macros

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

- 7a99794: `check` and `build` report wrong uses of what a derive makes. They say of a companion (`Point.Eq`) or a derived constructor (`Point(1)`) what TypeScript says of one written by hand below the type, in the file that uses it and in each file that imports one, directly or through others. A program with one of these mistakes passed until now:
  - **A wrong use of the value**: a wrong argument (`Point.Eq.equals(1, 2)`, `Circle("one")`), a member that isn't there (`Point.Eq.none`), `const n: number = Point`, or a constructor called through `import type { Point }` (TS1361), which isn't there at run time. The same goes for what is made from it, in another file too: `const s: string = origin()`, for `const origin = () => Point(0)`.
  - **An operator or an extension on what is made from it**: `Point(1) + Point(2)`, `Point(1) === Point(2)`, `Point(1).norm()`. The macros need a type before the value has one, so these threw or gave a wrong value. So did one that got the instance of another type, as in `pick(Point(1)) === pick(Point(2))` for a `pick` with overloads. The error says to give the value a variable with a type. "Values Made from a Derived One" in the derive guide has the details, and the few forms that aren't found yet.
  - **Another value with the type's name**: `const Point = 1`, `function Point() {}` or an imported `Point` beside `/** @derive(Eq) */ interface Point`, a `static Eq` in a class that derives `Eq`, or a default export of that name (TS2652). Most of these built, and then failed to load or lost one of the two.
  - **A value that the derived one hides**: with a derived `Item` in `namespace Shop`, a bare `Item` in any block of `Shop` is the companion, not the file's `const Item`, and with a derived `Map`, `new Map()` in that file is an error. `typesugar build` kept the file's value in another block of the namespace, unlike `typesugar run`.
  - **An operator that is switched off** (`"use no typesugar operators"`) on a type that derives its typeclass: `p + q` is TS2365, as TypeScript says.

  They no longer report errors that the build doesn't have: TS2339 and TS2708 on `Shop.Item.Eq`, TS2693 on `{ Point }` and `show(Point)`, TS1284 on `export default Point` under `verbatimModuleSyntax`, TS2305 on a constructor imported through an `export *`, and, with `noUnusedLocals`, TS6133 on an imported constructor of a derived type.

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

- 8dd3279: `@derive(Json)` and `@derive(Debug)` keep what is in a `Set` or a `Map`. Both wrote it as `{}`, and `fromJson` accepted that.
  - `toJson` gives a `Set` as an array of its elements and a `Map` as an array of its `[key, value]` pairs, at any depth in the type, and `fromJson` makes the `Set` or `Map` again. It throws for anything else, the old `{}` included.
  - `fromJson` makes a `Date` from its ISO string. It used to refuse one in a field of the type itself, and to leave it a string deeper down.
  - `@derive(Json)` is now an error (TS9106) where `fromJson` couldn't tell what to make: a `Set`, `Map` or `Date` in a union of object types that no literal field tells apart (`Set<string> | string[]`) or in a tuple of varying length, a type that extends one of them, and one with fields of its own beside (`Set<string> & { label: string }`). The derive guide has the whole list.
  - `debug` prints a `Set` and a `Map` in the same form.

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

- 76c64d3: **A derivation strategy can return a syntax tree**, where it had to return code as text. `deriveProduct` and `deriveSum` get one more argument for it: the type, and a function that writes it. Text works as before, and typesugar's own strategies still return it, but use a syntax tree for a new one.

  **Breaking: `resolveFieldInstance` is gone. Use `writeFieldInstance`**, which gives the expression for a field's instance: the one that `summon` finds, also when it is generic. With `makeFrom` the strategy says what to make one from for a type that has none, as sql does for `Money | null`. If none fits, it throws, and the derive reports the field.

  `functionProperties` gives the fields that hold functions. The metadata that a strategy gets leaves them out.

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

- 832779e: `typesugar check` and the editor now report "'Circle' refers to a value, but is being used as a type here" (TS2749) when a constructor from `@derive(Destructure)` is written where a type goes (`let c: Circle`), in the file that derives it. Before, only `typesugar check --check=expanded` reported it.
- 43bbf0d: A type with `@derive` can be a default export, and can be in a namespace. Both could build without an error and then fail when the program ran.
  - **Default exports.** `export default Point`, for an interface or a type alias with a derive, was left out of the JavaScript, so `import Point from "./point.js"` failed to load. It is now there, also when it stands above the type, and in `typesugar run`. So are `export default interface Point`, `export default class Point`, `export default Shop.Item` and, in CommonJS, `export = Point`. In `typesugar build`, a default export of an imported type without a derive no longer keeps the import, which failed to load.
  - **Namespaces.** Outside `namespace Shop`, the instance of `Shop.Item` was written as `Item.Eq`, which doesn't exist there. It is now `Shop.Item.Eq`, for an operator too, also in another block of the namespace and in another file. A file that has a `Shop.Item` without importing `Shop`, from a function it calls, gets the import for a method, `extend` or `= implicit()`, and not for an operator. If the namespace or the module doesn't export the type, the error names what to export. A namespace with only types in the source is emitted when a derive gives it a value. `import Item = Shop.Item` and `export import Item = Shop.Item` work too.
  - **A derive in a `declare namespace`** makes nothing, because nothing of it is there at run time.

- 7a99794: A class that derives `Eq` can extend one that does. The functions of a derived instance are now methods, `equals(a, b) { … }`, not `equals: (a, b) => …` (`Destructure`'s `extract`, and the functions of an instance made for `this`, stay as they were). TypeScript refused such a class (TS2417), in the `.d.ts` file and in `check --strict`.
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

- 4ecb6ed: What follows `extend(value).method()` is called on its result. `extend(point).next().text()` became `text(point)`, without the call of `next`, and `extend(point).show().toUpperCase()` threw at run time. Another extension can follow, as after `value.method()`.

  `extend(point).show()` calls the method of the instance also in a function or class above the `@derive(Show)` of the type in the same file. With an imported function `show`, it called that one there.

  A macro can now say `chainable: "first"` to take only the first call that is chained on its own.

- 7038d55: An imported generic function can be called as a method on a value that fits its first parameter by its members. This used to need an array, or a value of the very interface or class that the parameter names. With `first<A>(self: Iterable<A>)`, `new Set([1]).first()`, `"abc".first()` and the same call on a class with a `[Symbol.iterator]` were the error TS2339, although `first(value)` was right.

  A function that now fits can also change what an existing call means:
  - With `total(self: readonly A[])` in one namespace import and `total(self: Iterable<A>)` in another, `[1].total()` is now the error that the method is ambiguous. Call the one you mean: `Arr.total([1])`.
  - An imported `equals<A>(self: { x: A }, …)` now comes before the `equals` of `@derive(Eq)` for a class with an `x`, as an imported `equals(self: { x: number }, …)` did already.
  - A generic function of the file itself comes before an imported one, as every function of the file does. With `/** @extension */ function first<A>(self: Iterable<A>)` in the file, `"abc".first()` runs that one, where 0.5 called an imported `first(self: string)`. TS9054 says where.

- 6e4e51d: Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

  With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

  An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

  For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.

- 60f5ab2: An error about a missing instance no longer prints "Maximum call stack size exceeded" when a type in the file holds ever larger forms of itself.
- 827cc28: `@impl Functor<Option>` expands to the `Option` that the file has in scope. It took the first type of that name in any declaration file of the program, which could be another package's: then the instance wasn't checked against the typeclass, or its parameters had no types. Where the file has no `Option` in scope, that is an error, TS9305, at the tag.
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

- 3ec1d3f: An instance's method that takes fewer arguments than its typeclass gives it (`equals: () => true`) no longer becomes a
  function called with arguments TypeScript refuses, such as `(() => true)(a, b)` or `((a) => a)(6, ...ns)`: `tsc` reported
  those in expanded code. `eq.equals(a, b)` is now `true`. The method is called as written where an extra argument does
  something, or a spread that isn't of a tuple may hold too many.
- ed0eab2: **The variable of a kept instance has a type that is right where it is written.** typesugar keeps an instance that a function makes, such as `eqSet(eqNumber)`, in a variable of the file. Two of those variables were wrong:
  - For a type that has itself in it, such as a Zod schema with a getter, the variable's type ended in `any`. What such a call gave was then `any` too, so `check` missed errors in what was done with it. Such a type can't be written, so there is no variable now: the instance is made at each use.
  - In a JavaScript file the variable had a type, which is a syntax error there. It is now in a comment: `/** @type {Eq<Set<number>> | undefined} */`.

- 8017aff: A function that a comment in a JavaScript file types as `function(number): string`, or as a `@callback` with `@this`, no longer ends the transform of the file with "Cannot read properties of undefined". If the function has an `= implicit()` parameter that the comment leaves out, or lets a call leave out, that is TS9016 now: calls see the comment, and nothing fills the parameter in. A function with such a parameter that is passed where a `@callback` has `[S]` is TS9018 for the same reason; it built, and threw when it was called without `S`.

  A function in the place of a union of function types gets TS9016 if one of them leaves the parameter out, whichever comes first, or if the union also has something that is no function (`Print | string`). Such a value is called as one of the types once it is narrowed, and the function threw then.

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

- 8bc6964: `typesugar check` and the editor no longer report false errors on the names that a `match` arm binds, in both the `match()` chain and `match: switch`:
  - a name that resembles a global: `case { kind: "link", url, progress }:` gave "Cannot find name 'url'. Did you mean 'URL'?" (TS2552), and `module` or `test` asked for the types of Node or a test runner (TS2591, TS2593);
  - the wildcard `_`, in `.case([_, n])` and `.case(_)`;
  - the parameter of a callback on a bound name, or on the value of a match made from one: `.case({ kind: "table", rows }).then(rows.map((row) => …))` gave "Parameter 'row' implicitly has an 'any' type" (TS7006);
  - a name that is also a type, a type-only import or a UMD global: `.case({ kind: "num", number }).then(number.toFixed(1))` gave "'number' only refers to a type" (TS2693);
  - a variable with the name an arm binds: `const rows = match(b).case({ kind: "table", rows }).then(rows).else([])` (TS7022, TS7023, TS7024).

  The arms are still checked in the expansion, against the types the names have there, so a real error in one is still reported.

  `typesugar check` also finds errors it used to miss. A variable that holds a `match` without a type of its own, and a function that returns one, were `any`, so `rows.size` on an array passed in the rest of the file. Most of those uses are now checked in the expansion too. Uses in another file, or in an argument of another macro such as `assert`, still need `--check=expanded`.

- c5d59a0: A method or property that shares a macro's name is no longer taken for the macro. `checker.validate(data)`, with `checker` of an interface that `@typesugar/validate` declares, was expanded as `validate<T>()`, which is an error. In a file that imports `unwrap` from `@typesugar/type-system`, `ops.unwrap(value)` with `ops: Record<"unwrap", …>` became `value`, without an error.

  A package that offers a macro as a member of an object it exports registers it by both names, as `config.when` now is: `defineExpressionMacro({ name: "config.when", module: "@typesugar/core", … })`.

- f203f40: `this.show()` in a class runs an `/** @impl */` constant for the class, as `x.show()` does outside it. Before, only a `@derive` was found there, and with a constant it was TS2339.
  - `User.show(x)`, on a class whose instance is a constant, is no longer TS2339. It ran before.
  - A method call that nothing gives has its TS2339 also where the type has the tag of a `@derive` and no companion, as in a `declare namespace`. It passed, and failed when it ran.
  - Removed, because nothing used them: `getTypeclassesForMethod` and the type `SyntaxEntry` (`@typesugar/macros`, `@typesugar/typeclass`), and `isMethodSyntaxActivated` of the resolution scope (`@typesugar/core`).

- ba35b8b: Which extension a method call means, and which function is `implicit`, follows the scope and not the name:
  - A file's own `@extension` function is called instead of a function of the same name in an object imported with `/** @extension */`. Before, `x.dbl()` could call the object's. typesugar warns that the import's tag has no effect.
  - A `var` in a function's body no longer hides an extension from the default values of its parameters.
  - A method call that leaves an `= implicit()` parameter without an instance is also reported where the project has `implicit` only from a package that exports it under another name.

- 8b0ab20: `typesugar check` and the editor no longer report "Type 'number' is not assignable to type 'Rational'" (TS2322) on a rewritten `a * b`, `a - b` or `a / b` that is a field of an object, the body of an arrow function, an array element, a class field, a default (of a parameter or in destructuring), a JSX attribute or child, a `yield`, a branch of `? :` or a side of `??` or `||`. Only a `const`, a `return`, an assignment and an argument were recognised. A value that doesn't fit is still an error, and so is anything else wrong in the literal, JSX element or call around it.
- 7a99794: `===` between two variants of a union whose instance it uses, `card === cash`, is no longer an error (TS2367, "no overlap"): the build calls the instance's `equals`.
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

- ab0188c: `?.` before a call that typesugar rewrites means what it means in JavaScript. `user?.label(suffix()).trim()`, with an extension `label`, became `label(user, suffix()).trim()`: the `?.` was dropped, so the extension ran on `undefined`. Now a missing `user` gives `undefined`, and neither `suffix()` nor `.trim()` runs. The value before the `?.` is evaluated once, and `await` and `yield` work in the arguments. The same goes for typeclass methods and for the methods of `@opaque` types.

  What can change in a program that has such a call:
  - The type of the result gains `undefined` in `check --strict`, the editor and `.d.ts` files (plain `check` doesn't look at the result of an extension call, with or without a `?.`). A new error there points at a value that can be missing.
  - An extension that takes a missing value itself (`(u: User | undefined) => …`) isn't run after a `?.` when the value is missing. Call it as a function: `nameOr(user, "nobody")`.
  - A new error, TS9233, where the `?.` can't be kept: a missing value that is the same as an erased one at run time (`Option<User> | null`, where `None` is `null`; use `undefined`), and a method called through parentheses around the chain (`(user?.profile().save)()`).

  A method call after `?.` on an `@opaque` type (`order?.total.plus(tax)`) was left as it was, with TS9228. It works now.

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

- adb476f: A function with an `= implicit()` parameter adds 0.2 KB to a browser bundle instead of 3.9 KB (minified, esbuild). The bundler kept the instances for `number`, `string` and the other primitives in every program that imports `implicit`, `pipe` or another placeholder.
- db1e227: A specialized copy of a function (a call that passes a known instance) is now right in cases where it wasn't:
  - A function that is declared with `let`, or assigned to later, isn't copied. The copy ran the old function.
  - A copy goes to the top of the module, as a function declaration, and calls with the same instances and types share it. For a call inside a function it was created on every run.
  - The types of the call replace the function's type parameters in its body too, so `typesugar check --check=expanded` no longer reports "Cannot find name 'A'". A function that uses a type, a variable or a helper that can't be reached from the top of the module isn't copied, and neither is one with overloads, or one that tests the type of a value (`typeof x === "string"`).
  - A method that has a helper with the name of a parameter of the function no longer calls that parameter.
  - `equals: () => true` is inlined as `true`.

  A package's instance is now always passed, also when the package ships its `.ts` source: its code stays in the package, so a new version or a patch takes effect. Before, that depended on whether TypeScript found a `.ts` or a `.d.ts` file. A method called on such an instance stays a call. For a hot path, declare the instance in your own source.

  `createHoistedSpecialization` returns a function declaration, and takes an arrow function.

- 7a99794: A derive that is switched off (`"use no typesugar"`, or `// @ts-no-typesugar derive` on the line) makes nothing for another file either. `summon<Eq<Off>>()` there became `Off.Eq`, which nothing makes, and threw when it ran. It now derives the instance where it is called, with warning TS9009.
- 768654d: An instance of a typeclass that takes a type constructor and another type, such as `/** @impl MonadError<OptionF, string> */`, is no longer refused with "Cannot resolve type constructor `OptionF, string`" (TS9305).
- 6de3d71: A method or a function whose body calls a name that nothing declares, such as a macro whose import is missing, is called and no longer inlined or specialized. The error is given where the name is written. Before, whether a call gave another one depended on the macros that other files had loaded, and a name under `// @ts-ignore` could give a TS2304 at the call.
- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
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
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [51a402e]
- Updated dependencies [ed0eab2]
- Updated dependencies [93ecfd1]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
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
- Updated dependencies [d6bb5ef]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [be44101]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0

## 0.5.0

### Minor Changes

- 212dc86: When two `@extension` declarations in one file both match a method call, the call is now an error that names them, as it already was for two imports. Until now the first in the file was used without a word:

  ```ts
  /** @extension */
  const Anything = { show: (x: unknown) => String(x) };
  /** @extension */
  const Dates = { show: (d: Date) => d.toISOString() };

  new Date().show(); // error: Ambiguous extension method 'show' for type 'Date'
  Dates.show(new Date()); // name the one you mean
  ```

  A declaration matches when its first parameter takes the receiver and it takes that number of arguments; the types of the other arguments don't count. Declarations that take different types can still share a method name. The same goes for objects registered with `registerExtensions`, whatever type name they are registered under.

  Two objects of one interface, class or factory type (`const Hex: Format`, `const Bin: Format`) were taken for one extension. They are now two, also when they are imported with `/** @extension */`: a call that both match is an error. One function under two names (`{ tag }`, `{ tag: First.tag }`, `{ ...First }`, `Object.freeze(First)`) is still one extension. What a call or a condition gives, such as `Object.assign({}, First)`, counts as an extension of its own, and so does a copy of a method that reads `this`.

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

- 0376a39: Breaking: a derived `Hash` gives a different hash for a number field that isn't a 32-bit integer. Hashes that were stored, or compared with ones from an earlier version, no longer match for values with a fraction, a number beyond ±2³¹, `NaN` or `Infinity`. Hashes of 32-bit integers and of the other field types are the same, unless the changed order of a union's members moves them.

  Every such number was cut down to an integer, so `1.5` and `1.25` had the hash of `1`, and `2 ** 32 + 1` too.

  A derived `Hash` also takes a `null` or `undefined` field in a project without `strictNullChecks`, and an absent one with `exactOptionalPropertyTypes`. It threw a TypeError for a string or bigint field.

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

- 4c79686: **Some `staticAssert` conditions that used to compile now fail with TS9219, some `comptime(expr)` calls with TS9209, and some paths given to `includeStr` and its siblings with TS9205.** These are expressions whose value typesugar can't work out. It used to skip the parts it didn't understand and carry on, so an assertion could pass on a false condition.

  A `const` object or array of the file is now known only while every use of it reads a primitive from it (`config.port`), asks an array a question (`includes`), prints it with `console`, or is a type or an export. If it holds only primitives, looping over it, spreading it and methods such as `map` are fine too. Passing it to a function, returning it or giving it a second name isn't, and the error names the line. If that line leaves the value alone, declare the constant `as const`. An assignment to it, or a call such as `push` on it, makes it unknown even then.

  When `comptime(expr)` can't work out an expression that uses the file's own names, it reports why. It used to run the expression apart from the file, where a global could answer for a constant of the same name. A recursive helper that takes too long is an error instead of a build that hangs.

  These now give the value JavaScript gives:
  - object literals with spreads, shorthand properties, and numeric or computed keys: `comptime({ ...defaults, port: 8080 })` no longer drops the fields of `defaults`, and `comptime({ "content-type": 1 })` prints a key that parses;
  - arrow functions with `if`, nested blocks, default and rest parameters;
  - `includes`, `startsWith` and `endsWith` with a second argument, `[null].includes(null)`, and a local variable named `Math`.

  `ctx.evaluate` returns an error for everything else, such as loops, assignments, functions that declare a `var`, and calls that throw. An object with a member it can't work out (a method, an accessor, a call) still gives the values of the others. `ctx.isComptime` is now false for BigInt and regular-expression literals and for assignments, which `ctx.evaluate` never has a value for.

- d4200c6: `/** @extension */` works on a `const` object. Every function in the object is an extension method in the file that declares it, as for a namespace:

  ```ts
  /** @extension */
  const NumberOps = { double: (n: number) => n * 2 };

  (5).double(); // NumberOps.double(5)
  ```

  A `let` object, a destructuring pattern, and a call at the top level above the object are errors. Another file still needs the tag on its import.

  `typesugar check`, the editor and the ESLint plugin no longer report a file's own `@extension` function, object or namespace as unused when an extension call uses it. A function's own properties are never extension methods.

  `mayHaveLocalExtension` takes the type checker and the program as a third argument.

- d79ab1c: `= implicit()` fills each parameter with the instance for the type TypeScript gives the call. Before, the type was matched by its printed name.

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

  These calls are filled in now, instead of failing with TS9001 or throwing "implicit() requires the typesugar transformer" when they run.
  - A name that a `let:` block binds, when what it is bound to says its type: an `A[]`, a `Promise<A>` or another type with one type argument. It gets the enclosing function's instance for that type. A `Result<A, E>` or a fallback (`b << x ?? y`) doesn't say it.
  - A type parameter that comes from a callback's return type, an object's property, a `Map`, a `readonly` array or the type the result is assigned to; `Show<A[]>`; a typeclass behind a namespace import (`S.Show<A>`); and a call that spreads a tuple.
  - `import { implicit as given }`, a re-export under another name, and an object's property or a static method that stands for it (`given.get()`).
  - An instance that a call passes through a spread (`f(...args)`) is used. A specialized `f` used to ignore it.
  - A call in a `let:` block to a function with a parameter such as `o: { v: A }`. It gets the instance as an argument. Before, it could go through a specialized copy of the function, for which TypeScript reported TS7006.

- f558a03: Breaking: an instance is no longer used for a type with other fields. With only an `Eq<Note>` in scope, `summon<Eq<Memo>>()` and `memo1 === memo2` used it for a `Memo` with one more optional field, `by`, so two memos that differ in `by` compared equal.

  `summon`, `= implicit()`, operators, method syntax and `extend()` now follow the rule that derived fields follow: an instance serves its own type, or one with exactly the same fields, all the way down, whatever the types are called. A class is served only by an instance for that class. Otherwise you get TS9001, which names the instance and the field: "`eqNote` is for Note, which has no `by`". `summon` and `= implicit()` first try to derive an instance in place, as they do with none in scope. Derive the typeclass for the type you use, write an instance for it, or call the instance yourself (`eqNote.equals(memo1, memo2)`).

  An instance that reads all of the value although its type is another one is still used: a union's for an operand that was narrowed to a member, `number`'s for an enum, and a type's for an object literal that leaves out its optional fields. That also goes for a field: an `Eq<{ size: number }>` serves `{ size: Size }` when `Size` is an enum.

  The rule also refuses some instances that read everything:
  - One for a type with an optional field that the value's declared type lacks: an `Eq<Memo>` for a `Note`.
  - One for another class, also for a class that extends it and adds nothing, and one for an interface with a class's fields, or with those of a type made from a class (`Pick<C, "id">`).
  - One for a type with an `any` in it (`any[]`, `{ v: any }`) where the value's type has another type there (`number[]`), and the reverse.
  - One for a type with a brand that no value has (`{ id: string }` for `{ id: string; __brand?: "User" }`).
  - One for a type with a function that takes other parameters: `{ on: () => void }` for `{ on: (e?: string) => void }`.
  - One for a type with a generic or overloaded function, a constructor, or a function with properties, that the value's type declares again.
  - One for an empty interface, for `{}` or another empty interface.
  - One for the same values written as another union: `{ ok: true } | { ok: false }` for `{ ok: boolean }`.

  An enum's instance no longer serves a `number`, which can be one that the enum doesn't have.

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

- 832ce5c: **Breaking:** with `moduleResolution: node10`, code that used the functions imported from `typesugar` may now report type errors, as it already does under `bundler` and `nodenext`. `summon`, `implicit`, `derive` and the others had type `any` there, because TypeScript couldn't find the types of `@typesugar/macros/runtime`, and `skipLibCheck` hid the error. They now have their real types. `includeJson` returns `unknown` unless you give it a type argument: `includeJson<Config>("./config.json")`.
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

- 0286567: - **`typeInfo<T>()`, `fieldNames<T>()` and `@reflect` no longer list private members.**
  `#private`, `private` and `protected` members and symbol keys are gone from `fields`, `methods`
  and `fieldNames<T>()`.
  - **`kind` changes for types that are not declarations.** `typeInfo<T>()` gives `"primitive"`,
    `"union"`, `"intersection"`, `"tuple"` or `"function"` where it gave `"type"`, and `"array"` where
    it gave `"interface"`. An enum member is `"enum"`; `typeof` a class or enum is `"type"`. A
    primitive, array, tuple or enum has no fields and no methods, also as part of a union or a brand;
    it listed the standard library's.
  - **`@reflect` on a type alias describes the type the alias names.** An alias of an interface, class
    or enum has that `kind`, a union or intersection lists its fields, and methods are in `methods`.
  - **`@reflect` types a method as the type checker does.** An unannotated return type was `"void"`
    and an unannotated parameter `"unknown"`; a return type `this` is now the class's name; a
    parameter with a default is `optional`; a destructured parameter is named `__0`. An interface's
    methods move from `fields` to `methods`, where nothing says that a method is optional.
  - **`readonly` is the type checker's answer.** It ignored `-readonly`, `Readonly<T>` in a base,
    `as const` and accessors, and was always `false` for `@reflect` on a type alias.
  - A mapped type's member that can't be called is a field; it was missing. An optional one has the
    mapped type's type, not the source's.
  - Long types are written out, without `... 28 more ...`. A type guard's return type is its
    predicate, `x is string`.
  - Static methods are listed, with `isStatic: true`. A declaration's `extends` (names without type
    arguments) and a union's `variants` are in the metadata.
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

### Patch Changes

- 38e7db0: An argument with `await` or `yield` no longer produces code that doesn't parse. With `get: (a) => { const x = a; return x; }`, `inst.get(await id())` became `(() => { const x = (await id()); return x; })()`, where `await` is in a function that isn't `async`. The argument now stays outside that function: `((a) => { const x = a; return x; })(await id())`. The same goes for an operator on a type with an instance, such as `(await a) + (await b)`.

  A method that gives a parameter type arguments (`const g = f<number>`) no longer keeps the parameter's name in the inlined code, where it isn't declared.

- a5e2ce7: `typesugar check` and the editor no longer report TS7006 or TS7031 for a callback given to one of the returned value's own methods in an `ensures:` block (`ensures: { result.every((r) => r > 0); }`). A callback that still has no type once `result` has one is reported from the expanded code.
- 7a13f4a: An `@impl` instance that is declared with `let`, or has a method replaced later (`showN.show = ...`), is no longer inlined from its first definition: `showN.show(1)` calls the method it has by then.
- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- efab3ab: An exported `@typeclass` with instances in its own file, and an exported type with an annotated `@impl` instance, build under `isolatedDeclarations`. Their generated companions (`Area.number`, `Square.Area`) had no type annotation, which was TS9009 and TS9010 from TypeScript. An instance annotated with `typeof x` still needs a written type there.
- b52438e: A name that the same file exports is now found where a macro looks a name up:
  - `/** @impl Eq<Pt> */` on `derived<Eq<Pt>>()` no longer reports that the tag doesn't match when the
    file exports `Pt`. The same goes for an exported alias of it and for a type in an exported namespace.
  - An `@impl Eq<Pt>` instance in an exported namespace, beside its `Pt`, is now used. Until now `summon<Eq<geo.Pt>>()`
    derived another one, and `===` on two of them stayed as it was. Code that relied on that changes, and a second
    instance for the type is now an "Ambiguous" error.
  - `@layer(Out, { requires: [Clock] })` finds the layer of an exported `Clock` whose tag is a `GenericTag<Clock>`.
  - An inherited field's `@defaultValue(NONE)` with `export const NONE` in the same file is no longer
    refused with "can't be copied here".

- d6a7b0b: The contracts prover uses what the function body establishes, and `assert:` blocks state it (PEP-069 Wave 3).
  - With `proveAtCompileTime`, a check can be proven from branches, early exits, checks that ran before it and constants of the file, not only from parameter types. A postcondition is proven at every `return`.
  - New `assert: { ... }` block, in any block of a function: a check at that point, which throws `AssertionError`, or nothing if it is proven there. `mode` strips it together with preconditions.
  - **Breaking:** `assert` is a contract label in every file that imports `@typesugar/contracts/syntax`.
  - **Breaking:** a `requires:` or `ensures:` block inside another statement is a compile error. It was never checked there.
  - A condition without braces (`requires: x > 0;`) is checked when it is the function's only contract. It was silently ignored.
  - A condition with a message, such as `(n > 0, "n must be positive")`, is no longer reported as TS2695, nor `result` in an `ensures:` block as TS2448 when the body declares its own `result`.
  - `comptime(...)` is evaluated once per call, also when a proof needs its value.

- c31f745: What a decorator means is decided by the file's imports. One that a file declares, or imports from its own project or from another package, is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`: it was taken for typesugar's by its name, removed, and often reported as an error. `@derive` can be renamed on import (`import { derive as d } from "typesugar"`), as other macros can. Functions of a project named `resolveLayer` and `layerMake` are no longer taken for typesugar's either.

  For macro authors: `form: "decorator"` on an attribute macro says that it has no JSDoc tag. `deriveNamesOf` moved from `@typesugar/macros` to `@typesugar/core`, and takes the type checker first.

- 8392a4d: A function or method whose body uses syntax typesugar rewrites is called instead of being inlined, specialized or copied into a `forward()` wrapper. That covers a labeled block (`requires:`), a macro call (under any name it is imported by), an extension method, a method of an `@opaque` or `@adt` type such as `Option`, an operator that has an instance, and, in an instance method or advice, a call that leaves out its `= implicit()` argument. The copy kept that syntax as written, so `codec.enc(-5)` skipped its `requires: { n > 0; }`, `p === q` compared references instead of using the `Eq` instance, and extension methods and `Option`'s `map` threw. A skipped specialization is reported as TS9602.
- 5b7624b: Inlining an instance method no longer changes what an argument is. With `two: (x, b) => [bump(b), x]`, `inst.two(b.v, b)` read `b.v` after `bump` had changed it; it is now read first, as in the call. The same goes for a variable the body or a callback assigns, and for an argument used as a default or a computed key in a destructuring pattern. An argument is read first when it can change and the body may call or assign something before it uses the argument. A call of another instance's method doesn't count if that method does neither, so an `Eq` built from other `Eq`s compiles to the same comparison as before.

  A function given as an argument keeps its own `this` and `arguments` when the body calls it inside a `function` or an object's method.

  A method whose loop or `try` is inside a plain block, a labeled statement or a `switch` is no longer inlined, like any other method with a loop. An argument with an effect that is used in or after a `switch` is evaluated once, whichever case runs.

- 9259ad5: An import used only by a JSDoc macro tag no longer stays in the JavaScript when `verbatimModuleSyntax` is on. `import { Clone } from "typesugar"` for `/** @derive(Clone) */` used to leave a runtime import of `typesugar` in the output; the decorator form never did. The same goes for `@tailrec` and other tags, and for every type an `@impl` tag names, as in `/** @impl Eq<Option<Point>[]> */`.

  Under `noUnusedLocals`, `typesugar check` no longer reports an import as unused when an `@impl` or `@instance` tag names it, or when it is the macro a tag applies (`import { tailrec }` with `/** @tailrec */`). It already did this for `@derive`.

  An import that only `import C = Clone` or `export import` refers to now stays; it used to be dropped once a macro from the same import had expanded. When the names left in a trimmed import are all `type` ones, it becomes `import type`, so nothing is imported at run time.

- 1170b92: A labeled block works inside an expression (PEP-066 Wave 2): as an argument, an array element, an operand, a property value, in parentheses, in a template or JSX expression, and after `await`: `render(page, let: { x << load(); } yield: { x })`. The order of evaluation is kept and nothing is left around the value in the output. A `return`, `break`, `continue` or `yield` that would leave such a block is TS9229.

  For macro authors: `enclosingFunction(node)` in `@typesugar/core` finds the function a block is in as the user wrote it.

- 95f305d: `match: switch` and comprehensions are expanded wherever a statement can stand: after `if (c)` or `else` and in a loop with no braces, in a
  `case` clause, and under another label. There the label used to be left alone with no error, so `if (c) match: switch (x) { … }` ran as
  an ordinary `switch` and took the wrong branch, or threw.

  `if (c) seq: { … } yield: { … }` is now an error that asks for braces round both blocks, because the `if` ends before `yield:`.

  `typesugar check` no longer reports "Function lacks ending return statement" (TS2366, TS7030) for a function whose end only an exhaustive
  `match: switch` reaches: in both branches of an `if`, in a `default:`, under another label or in another `match: switch`.
  In a `match: switch` inside another's case, it no longer reports the names that the outer case binds (TS2304) or the label itself ("Duplicate
  label", TS1114).

  It also reports errors that it used to hide. TS2366 is reported when no case may take the value: the `match: switch` has no `default:` and its value
  is declared `any`, or is `unknown`, `object`, a type parameter or a branded string, whose cases typesugar can't check. And where macros are off
  (`"use no typesugar"`), every error in a `match: switch` is reported, since it runs as written.

  A `match: switch` with an `assert:` in it, or in a `@tailrec` function, no longer fails with "Cannot read properties of undefined".

- ff6697f: Files a macro reads are dependencies of the file that calls it. Editing a file read by `includeStr`, `includeBytes`, `includeJson`, `includeText` or comptime's `fs.readFileSync` now re-expands the call. This works in the transform cache (including the disk cache), the bundler plugin's watch list, `typesugar watch` and the editor (once the file is saved), and also when a missing file is created. Before, the old contents stayed until the calling file itself changed. Macro authors record a read with the new `ctx.addDependency(absolutePath)`.
- 786af6e: - `/** @cfgAttr("debug") */` works on functions, classes, interfaces and type aliases. It was
  rejected with "expects exactly one argument". On a variable or an overloaded function it is
  reported.
  - A line break in a `staticAssert` message no longer ends the comment the assertion becomes, so
    the rest of the message can't turn into code.
  - `quote` and its variants print a spliced node against the file it came from. A string or number
    from another file was replaced by unrelated text of the current one.
  - A spliced union, function type or other compound type, and a negative number, keep their
    grouping: `` quoteType(ctx)`${union}[]` `` is an array of the union.
  - `config.when()` accepts a condition in backticks, as `cfg()` does, and its
    argument errors use `cfg()`'s wording.
- c79e079: A tagged template on a member of its tag (`` name.member`...` ``) counts as a use of the macro `name` in three more places: the editor's "Expand macro", inlining and specialization (a function that contains one is called, not copied), and the check that a call meets a `requires:` (what the template holds is left alone).
- 7d66167: Error messages and `typesugar explain` show the forms that stay: JSDoc tags, `seq:` and `par:` blocks, and `layer<…>()` calls.

  `/** @impl Show<Point> */` on a class says that the tag goes on a const. It has never registered a class.

- 5a81048: An incremental check no longer reads and hashes a file that macros read once per source that uses it. It checks the file's size and times, and reads it again only when they changed.

  In the editor, a script that a macro read now counts as changed when its unsaved text changes too, not only once it is saved. In webpack and Rspack, a file that a macro looked for and didn't find is watched as a missing dependency.

- 890c909: A comprehension stored in a `const` can be bound in another comprehension and given callbacks (PEP-066). `got << all`, where `all` is itself a `let:` or `par:` comprehension, no longer fails with "Could not infer type constructor" and TS1214. `typesugar check` and `build` no longer report an implicit `any` (TS7031, TS7006) on the parameters of a callback passed to one, such as `all.then(({ a }) => a + 1)`; they check the callback in the expanded code, where the parameters have types.
- 9053698: A macro's JSDoc tag now runs where it was silently ignored:
  - beside a decorator that is a macro: `/** @derive(Eq) */` above `@invariant(...)`
  - on a function with a contract block (`requires:` or `ensures:`): `@tailrec`, `@pure`, `@effect`, `@compiled`, `@cfgAttr` and `@extension`

  Look for such tags before you upgrade: one that did nothing until now takes effect. `/** @cfgAttr("debug") */` above `@derive(Eq)` removes the class from a build without `debug`, for example. A tag of a macro that the declaration also has as a decorator stays documentation (`@codec` still allows only one).

  `@tailrec` works on a function with `requires:`, as a decorator too: the condition is checked in each step of the loop. With `ensures:` it is an error, because that block is checked after each recursive call returns.

  `@cfgAttr` removes what other macros make of the declaration, such as the instances of its `@derive`. They stayed in the output.

  A function inside the body of `@testCases` has the check of its `requires:` in each test. Only the first test had it.

- bccf1db: A function that has a `using` is specialized, like one with a `const`. It kept its instance argument, and the warning (TS9602) blamed a "mutable variable". An instance method with a `using` in a nested block is no longer inlined: the arguments were evaluated after the block had closed.
- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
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
- Updated dependencies [96ae2ca]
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
- Updated dependencies [8c8a3b6]
- Updated dependencies [ac73e75]
  - @typesugar/core@0.5.0

## 0.4.0

### Minor Changes

- aec0c18: **Breaking:** a derivation applies to a typeclass by its declaration, not its name (PEP-060 item 13, wave 3). `@derive(X)`, `derived<X<T>>()` and `summon`'s derivation resolve `X` through the checker and pick the strategy registered for the declaring package and name, so std's derivations apply to std's typeclasses however they are imported or renamed (`import type { Eq as Equal }` with `@derive(Equal)` gives `Point.Equal`), and not to a typeclass of your own that has the same name. A decorator `@derive(X)` whose `X` names no typeclass in scope is an error that says to import it. Migration: import the typeclass (`import type { Eq } from "typesugar"` is enough), or register a derivation for your own typeclass.

  **Breaking:** `registerGenericDerivation(typeclass, strategy)` takes `{ module, name }` (the package that declares the typeclass and its declared name); a bare name throws with that hint. `getGenericDerivation`/`hasGenericDerivation` take a typeclass reference or key. `GenericDerivation.fieldTypeclass` is a `{ module, name }` key, and the new optional `dependsOn`, `rejectsFunctionFields` and `probeField` replace the derive-order, function-field and field-probe tables keyed by typeclass name. New: `stdTypeclass(name)`, `typeclassKeyOf(ref)` and `derivedTypeclassesOf(...)`. Removed: `withDerivationContext`, `companionPath`, `resolveInstanceInScopeByName`, `hasInstanceInScopeByName`, the transitive-derivation planner and the primitive-companion table; `resolveFieldInstance(ctx, typeclass, fieldType)` takes a typeclass reference and a `ts.Type` and returns `undefined` when no instance is in scope; `tryExpandGenericDerive` takes the resolved typeclass. A strategy's output that reads `TC.<member>` needs `TC` imported as a value in the derive's file (it is no longer imported from `@typesugar/macros` for you).

  **Breaking:** `@typesugar/derive`'s and `typesugar`'s markers (`Eq`, `Ord`, `Clone`, `Debug`, `Hash`, `Default`, `Json`, `TypeGuard`) are also `@typesugar/std`'s typeclasses as types, so `import { derive, Eq } from "@typesugar/derive"` serves `@derive(Eq)` and `Eq<Point>`; `@typesugar/derive` now depends on `@typesugar/std`. `Eq` and the other markers imported from `@typesugar/macros` are not typeclasses and no longer drive `@derive`.

  **Breaking:** `@verifyLaws` infers the law generator from the annotation's typeclass by declaration (std's `Eq`, `Ord`, `Semigroup`, `Monoid`, `Show`; fp's `Functor` … `Alternative`) and no longer guesses the typeclass from the variable's name (`semigroupNumber`); pass the generator explicitly otherwise. `erased<[...]>()` resolves each capability through the checker: `@typesugar/erased`'s `XCapability` or `@typesugar/std`'s `X`, imported; any other name is an error instead of a skipped warning.

  In a host that can't resolve modules (the playground), a typeclass imported from `typesugar` or `@typesugar/derive` is `@typesugar/std`'s (their typeclasses are std's). One imported from `@typesugar/fp` there derives nothing, because fp mixes its own typeclasses with std's: import `Eq`, `Ord` and `Show` from `@typesugar/std` or `typesugar`. A library `.d.ts` derive companion is identified by its own `@impl import("…").X<T>` tag, which names the package that declares the typeclass (`@impl import("@typesugar/std").Eq<Point>`, also for an `Eq` imported from `typesugar`, `@typesugar/derive` or `@typesugar/fp`). A typeclass's home package is searched for instances exported only inside a namespace (`export * as TC from "./instances"`) even when the file imports the package.

  An `@impl` instance's `Type.TC` companion takes the name its tag uses, as `@derive`'s does: with `import type { Add as AddB }`, `@impl AddB<V>` gives `V.AddB`. Instances of two same-named typeclasses from different modules each get a companion when one is renamed, and are no longer reported as ambiguous.

- 7d016b3: **Breaking:** an `@impl`/`@instance` tag's typeclass is the declaration its name resolves to at the instance, never the name it spells (PEP-060 item 13, wave 3). A tag whose typeclass is not a type in scope there is skipped with a warning (and the `@impl` macro generates no `Type.TC` companion for it); a `: TC<T>` annotation or `derived<TC<T>>()` whose `TC` resolves to nothing is not an instance either (TypeScript already reports the unknown type). Migration: import (or `import type`) the typeclass the tag names; a library whose tag type would otherwise be used only in the tag (declaration emit drops such an import) writes it by module, `@impl import("@typesugar/std").Destructure<…>`. A `@derive` companion's generated tag does the same when the derive's file imports the typeclass (`/** @impl import("@typesugar/std").Eq<Point> */`), so a library's `.d.ts` built with this release keeps its companions as instances; rebuild a library's declarations to pick it up. In a host that can't resolve modules (the playground), an import from an unresolved package names `(package, name)`. `resolveTypeclassNameAt` takes an optional program for `import("…")` names, `ScannedInstance` gains `typeclassModule`, and `ScannerCheckerFailure` a `kind`. Module specifiers are resolved through the host the program was created with (`resolveModuleInProgram`), not `ts.sys`.

  **Breaking:** `@typesugar/std` declares `Show` (`show(a)`, a method) with primitive instances, `makeShow`, `showArray` and a `@typesugar/std/syntax/show` marker. `@typesugar/fp` re-exports std's `Show`, `Semigroup` and `Monoid` instead of declaring its own, so `Monoid.empty` is a method: write `empty: () => x` in instances and call `M.empty()`. fp's primitive `Show` instances, `showArray`, `makeShow`, `semigroupString`/`monoidString` are std's, and `semigroupSum`/`monoidSum` are std's `semigroupNumber`/`monoidNumber`. fp's `SumWriterMonoid` is std's `monoidNumber` too. fp's alternatives (`semigroupProduct`, `monoidProduct`, `ProductWriterMonoid`, `semigroupAll`/`monoidAll`, `semigroupAny`/`monoidAny`) are checked with `satisfies` instead of annotated, so they are dictionaries to pass explicitly, not instances that would make `summon<Monoid<number>>()` ambiguous. `typesugar`'s `Show` type is std's. `@typesugar/macros`' primitive dictionaries (`showNumber`, `eqNumber`, …) and fusion's `LazyPipeline` dictionaries are no longer `@impl` instances (their tags named typeclasses those packages don't declare); std's instances serve those types.

### Patch Changes

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0

## 0.3.0

### Minor Changes

- fd99d44: Extension methods, specialization instances and Result algebras are found by declaration, not by name (PEP-060 D2).
  - `@extension` methods are import-scoped: a file gets one by importing the function (a renamed import renames the method: `import { clamp as clip }` → `(42).clip(0, 10)` is `clip(42, 0, 10)`), by importing an object with the `@extension` tag (PEP-064), or by declaring it itself with `@extension`. Same-file declarations are read from the declaration and checked by symbol identity at the call, and the receiver is matched by the first parameter's type, not by a type-name string. Nothing is registered process-wide, and compiled output no longer carries `__typesugar_registerExtension` calls. `registerExtensions()` / `registerExtension()` (deprecated) work only in the file that calls them, for a value declared there.
  - Specialization instance methods are cached by the instance's declaration only.
  - Result algebras and sources are registered under the declarations they target, so two with the same `name` no longer replace each other.
  - A reference a macro emits at a call site means the declaration it was resolved to, even where a parameter or local of the same name shadows it there: an `= implicit()` fill-in, `summon<TC<T>>()`, and `extend(x).m()` (to a typeclass instance or an `@extension` function) use a protected alias in that case (an aliased import for an imported binding, a module-level `const __name_tsN__ = name;` after a same-file declaration). Before, the shadowing local was passed or called. New `MacroContext.referenceModuleBinding(name, at)` builds such references.
  - `registerExtension()` / `registerExtensions()` are typesugar's macros only when the callee resolves to typesugar's export (renamed imports included). Another library's function of that name is called as written; before, it was erased and its import dropped.

  **Breaking:** removes `standaloneExtensionRegistry`, `registerStandaloneExtensionEntry`, `findStandaloneExtension(s)`, `getStandaloneExtensionsForType`, `getAllStandaloneExtensions`, `withStandaloneExtensionFile`, `clearStandaloneExtensionsForFile`, `StandaloneExtensionEntry` (core and macros), `createRegistrationCall` and `isRegistryExtensionCalleeBound` (macros), and `getInstanceMethods`, `isRegisteredInstance`, `getRegisteredInstanceNames` and `getInstanceOrIntrinsicMethods` (macros). `registerInstanceMethodsFromAST(declaration, brand, methods)` now takes the declaration first and no name or program. An unmarked same-file function named after a method is no longer an extension. Re-registering a Result algebra now replaces only one with the same target declarations.

- 4226c9b: Derivation and typeclass companions no longer go through tables keyed by a bare type or typeclass name (PEP-060 item 6). A derived instance reads its type's fields from that type's declaration, so a same-named type in another module that derives `Generic` no longer changes the fields it compares, and transform order no longer matters. A `@typeclass` companion (`Eq.number`) now carries the instances declared in its own file, found by type identity (aliases included), instead of a `globalThis.__typesugar_companions` table filled by name at run time. Two modules that each declare a typeclass `Eq` keep separate companions.

  **Breaking:** removed from `@typesugar/macros` (and the `@typesugar/derive` re-exports):
  - `registerGeneric`, `getGeneric`, `registerGenericMeta`, `getGenericMeta` and `canDeriveViaGeneric`. `deriveShowViaGeneric(generic, typeName, fieldShows, fieldNames)` and `deriveEqViaGeneric(generic, fieldEqs, fieldNames?)` now take the `Generic` instance itself (for example the `genericPoint` that `@derive(Generic)` generates) as their first argument.
  - `registerInstanceWithMeta`. Declare the instance as `export const eqX: Eq<X> = ...` in the file that declares the `@typeclass`, and the companion picks it up.
  - `kindParamRegistry` and `KindParamInfo`, which nothing read.
  - The coverage module: `registerPrimitive`, `hasPrimitive`, `getPrimitivesFor`, `checkCoverage`, `validateCoverageOrError`, `configureCoverage`, `getCoverageConfig` and their types. The pipeline never called it; derivation checks field instances itself.

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 56218cb: `@opaque` and `@adt` method sugar is now found from the value's type, resolved through the checker to the declaration that made it opaque (PEP-060 D2). Two packages that each declare an `@opaque Option` no longer collide, an alias or renamed import of an opaque type rewrites, a file that never imports the type name rewrites, and the output no longer depends on which file is transformed first.

  Companion functions are imported by a specifier that module resolution confirms, never one guessed from the file path: the consumer's own import of the declaring file, a relative path for a project source (a user's `packages/app/src/opt.ts` was imported as the nonexistent `@typesugar/app/opt`), or the subpath another package's `exports` map resolves to it. Types declared in dotted namespaces (`namespace A.B`) are indexed again, and an `@opaque` declaration that ends up unindexed is reported as a warning. A published `.d.ts` bundled into one file with an `export { ... }` list (rollup-plugin-dts) now gets its companions and constructors, renamed exports included, and a renamed constructor import (`import { Some as Just }`) is erased. An `@adt` null variant (`Empty` in `@adt { Empty: null }`) imported into another file, by a value, renamed or type-only import, is erased to `null` there; it used to stay a bare `Empty`. If building the index throws, the partial result is not cached and the next lookup retries.

  **Breaking:** the name-keyed type-rewrite registry is removed from `@typesugar/core`: `registerTypeRewrite`, `getTypeRewrite`, `findTypeRewrite`, `getTypeRewriteBySymbol`, `hasTypeRewrite`, `getAllTypeRewrites`, `getTypeRewritesByModule`, `clearTypeRewrites` and `typeRewriteEntryCoversFile`. Use `getTypeRewriteForType(program, type)` / `getTypeRewriteForSymbol(program, symbol)` to look a rewrite up, and `registerTypeRewriteProvider(provider)` to derive rewrites for your own declarations. `TypeRewriteEntry.declarationFile` is now required. `@typesugar/macros` replaces `registerOpaqueInterface` with `deriveOpaqueInterfaceRewrite`, adds `deriveAdtTypeRewrite`, and removes `resolveSourceModule` (an entry's `sourceModule` from a project source is now the declaring file's path, resolved per consumer). `@typesugar/core` adds `getModuleExportSymbols` and `hasTypeRewriteProviders`. `@typesugar/transformer-core` removes `discoverOpaqueTypesFromImports`, `resetDtsDiscovery`, `DtsFileAccess` and `registerProgramOpaqueTypes`; call `ensureTypeRewriteProviders()` before consulting the index outside the transformer.

- 11bee67: **Breaking:** syntax activation and operator, method and do-notation dispatch identify a typeclass by its declaration, not its name (PEP-060 item 13, wave 2). A marker's `@syntax-operators`/`@syntax-methods <TC>` tag is resolved in the marker module, so the module must declare, import or re-export the typeclass; a tag that resolves to nothing activates nothing and the importing file gets a warning. Migration: add `export type { TC } from "<where TC is declared>"` to the marker module (std's and fp's markers do). The typeclass index no longer merges two typeclasses that share a name (`TypeclassOpInfo.conflictedOps` is gone), and `OperatorCandidate`/`MethodCandidate` carry `typeclass: TypeclassRef`. `ResolutionScope`'s activation methods take a `TypeclassRef`. `registerSyntaxMarkerFallback` entries and the typeclass index's built-in seeds name a typeclass as `{ module, name }`, and `findSyntaxMarkerSpecifiers` takes one for operators and methods; these apply only to the declaration of that module and name, and only where the checker can't resolve the marker import (the playground). `let:`/`par:` use instances of std's `FlatMap`/`ParCombine` and `match` uses std's `Destructure`: an instance of a different typeclass with the same name (one declared in your own module) no longer serves them, while a renamed import of std's does. `resolveDoNotationInstance` takes the typeclass (`STD_FLATMAP`, `STD_PAR_COMBINE`). std now declares `Default` and `TypeGuard` as typeclasses, for their markers to re-export. The identity helpers (`TypeclassRef`, `sameTypeclassRef`, `TypeclassRefSet`, `followTypeclassSymbol`, `typeclassModuleOf`) moved to `@typesugar/core`; macros re-exports them. A marker's tag name is looked up in the module's exports before its scope, and a name that means only a default-lib global (lib.dom's `Range`) activates nothing, with the warning. A tag on an `export … from` statement still activates in source but warns, because `.d.ts` bundlers drop comments on export statements (put it on an exported `const`). A typeclass's module is read from package.json through the host the program was created with (`registerProgramHost`, called by the transformer), cached per program, and from the `node_modules/<package>` path where there is no file system. `sameTypeclassRef` compares a `{ module, name }` reference with a declaration's module, as `isSameTypeclass` does, and treats one package's ESM and CommonJS declaration files (`index.d.ts`, `index.d.cts`) of a typeclass as the same typeclass. std's do-notation fallback table (`resolveStdDoFallback`, which now takes the macro context) is consulted only for a marker import the checker can't resolve, like the syntax marker fallback.
- b2d8aa4: **Breaking:** typeclass instances are matched by the typeclass's declaration, not its name (PEP-060 item 13, wave 1). The instance scanner records each instance's typeclass from its `: TC<T>` annotation, `derived<TC<T>>()` call, `@impl TC<T>` tag (resolved in scope at the declaration) or `@derive` annotation, and `summon`, `= implicit()`, `derived` and a derivation's field lookups compare that declaration. An instance of another module's same-named typeclass no longer satisfies a lookup (it used to, and two of them made it ambiguous); a renamed import (`Eq as Equal`) or a re-export is the same typeclass. Implicit propagation is matched by the typeclass and the type through the checker instead of the text `"Eq<A>"`, so a parameter written `Equal<T>` now reaches a callee that asks for `Eq<T>` of the same module; where a local shadows the parameter's name at the nested call, the parameter is not passed (a warning, and the instance is resolved from scope). Specialization reads the parameter a propagated fill-in names instead of resolving the name at the call. `ImplicitScope` is now `{ entries }` (each with the typeclass, the type and the parameter), and `buildImplicitScopeFromDecl` takes the type checker. An instance whose typeclass can't be resolved (an `@impl` tag naming a type not in scope) still matches by name until a later wave. Implicit propagation compares the parameter's type with the requested one by identity, so an enclosing `Eq<number>` is not passed where `Eq<Color>` (an enum) or `Eq<Point>` (for a same-shaped `Vec2` parameter) is asked for. An `@impl` tag's typeclass name that resolves only to a default-lib global (lib.dom's `Range`) counts as unresolved.

### Patch Changes

- fbd2c2e: PEP-068: a library can declare its lazy `pipe` steps with `defineLazyPipe` (from `@typesugar/fusion/macros`), and typesugar compiles each `pipe` call into one loop with the library's semantics (`"remeda"` implemented). A declaration's package now comes from its `package.json` name (outside `node_modules`), not from a `packages/<name>` path segment, so a monorepo's `packages/core` is no longer taken for `@typesugar/core`. `fused()` recognises `lazy()` through the checker (renamed and namespace imports fuse; a local function called `lazy` does not). `take(n)`/`drop(n)` count like `slice` compiled or not (`take(NaN)` takes nothing, `take(2.5)` takes 2). New in `@typesugar/core`: `packageNameOfFile`, `declaredExportOf`. A package's own files importing it by its own name (Node's self-reference, or a tsconfig `paths` entry onto its source) now load its macros as project code, without approval.
- 7b0d998: State a package's `./macros` entry writes is now shared by the CommonJS and ESM builds. A `./macros` entry is loaded with `require()`, so it registered into the CommonJS copy of `@typesugar/core`/`@typesugar/macros` while the transformer read the ESM copy: Result sources and algebras (including fp's Option/Either algebras), generic derivations, syntax-marker fallbacks, diagnostic suppression rules and type rewrite providers registered that way were never seen. They now live on `globalThis`, as the macro registry and instance scanner already did, along with the loaded configuration, the suppression audit mode, the import-suggestion export index, `derived<…>()` outcomes, the resolution scope tracker, and the state the derivation strategies read (so a strategy works whichever build calls it). The built-in derivations are registered by whichever build loads first. New helper: `sharedAcrossBuilds(key, create)` in `@typesugar/core`. Only the built-in derivations write the derivation disk cache.
- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
  - @typesugar/core@0.3.0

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

- f086b8b: Decorators and JSDoc tags go through one attribute-macro dispatcher
  (`expandAttributeSources`, transformer-core `attribute-dispatch.ts`), so a JSDoc tag now behaves
  exactly like the decorator it stands for:
  - tags expand in `expandAfter` order, not written order;
  - each expansion runs in its own hygiene scope and shows in the expansion view;
  - `@derive` reads the declaration as written, even after an earlier tag rewrote it;
  - a `// @ts-no-typesugar <feature>` comment on the declaration's line covers its tags;
  - a failing macro is reported as `@name macro expansion failed: …` at the tag and leaves a throwing
    stub in the output, as a decorator does (it used to say "this may be transient — try saving
    again");
  - extra statements a macro returns are visited, so macros inside them expand.

  **Breaking:** instance lookup by name follows `===` sugar's rule everywhere: two instances at the same level
  (two local ones, or two imported modules that both export one) are an error naming both, and
  nothing else is reported for that use. An instance some import exports ranks above another module's
  non-exported one. A
  `let:`/`par:` comprehension and `implicit()`'s by-name fallback used to take the first one in
  import order. `@derive` planning still treats either as "the type already has an instance".

- 3400d8c: **Breaking:** derived `Clone` is field-wise, like Rust's `#[derive(Clone)]`,
  instead of a shallow copy. Each field is cloned through its own `Clone`, so
  mutating a clone no longer changes the original:
  - primitives and functions are copied as they are; arrays, readonly arrays
    and tuples element by element (`a.xs.slice()`, `a.rows.map(e => e.slice())`);
    `Date`, `Map`, `Set`, `RegExp` and typed arrays into new ones;
  - a field whose type has a `Clone` instance in scope (an `@impl`, or a
    `@derive(Clone)` companion) goes through that instance;
  - any other object type, and a discriminated union (per variant, with a
    `switch`), is cloned structurally by the same rules, inlined; a type that
    contains itself gets a local helper, so derivation never loops;
  - `any`, `unknown`, `object` and type parameters are copied by reference
    (there is no type to clone by; a `Clone<any>` instance in scope is used),
    and so is a class with no `Clone` instance, with a warning.

  The copy is still a spread of the original with the cloned fields set on top,
  so an absent optional field stays absent and undeclared properties are kept.
  Before, `summon<Clone<T>>()` and `@derive(Clone)` produced `({ ...a })`, whose
  nested arrays and objects were shared with the original. Code that relied on
  that sharing must now share explicitly.

  This also includes two fixes from the same branch: a derived `Clone` no longer
  adds `undefined` keys for absent optional fields or drops undeclared
  properties (it listed the declared fields), and `@derive(Clone)` /
  `summon<Clone<T>>()` on a discriminated union no longer fails with TS9106.

  `summon<TC<T>>()` with no instance in scope now derives for the type `T`
  names, so for `interface Feature<G = Geometry, P = Props>` the fields are
  `Geometry` and `Props`, not the type parameters `G` and `P`.

  Found by the Turf case study (Stage 1, findings F8 and F9): a derived `Clone`
  for the `@types/geojson` shapes now passes all 46 of `turf-clone`'s
  assertions.

- f3c8949: Specialize `= implicit()` calls; remove the NewtypeAssignment suppression rule
  - **`@typesugar/transformer-core`** (behaviour change): a call completed by
    `= implicit()` is now auto-specialized exactly like the explicit call.
    `sortWith([3, 1, 2])` with `ord: Ord<T> = implicit()` compiles to a hoisted
    `__typesugar___sortWith_number_0__([3, 1, 2])` with the comparator inlined,
    not to `sortWith([3, 1, 2], numberOrd)`. It falls back to dictionary passing
    in the same cases an explicit call does, and `// @no-specialize` works on it.
    This reverses the PEP-056 choice to keep implicit calls as plain dictionary
    passing.
    - New fallback (explicit and implicit calls): a function whose body calls
      another `= implicit()` function without passing the instance is no longer
      specialized. It warns TS9602 and keeps dictionary passing. Before, the
      hoisted copy dropped the propagated instance and threw "implicit()
      requires the typesugar transformer" at runtime.
  - **`@typesugar/macros`** (breaking): removed the `createNewtypeAssignmentRule`
    export and the `NewtypeAssignment` rule from
    `registerAllDiagnosticSuppressionRules` / `ALL_DIAGNOSTIC_SUPPRESSION_RULE_NAMES`.
    `@typesugar/type-system`'s `UnwrapNewtype` reads a phantom base slot, so
    `wrap<T>()` and the newtype constructors type-check without any suppression.
    Code that declares its own `Newtype`/`UnwrapNewtype` with the old
    `T extends Newtype<infer Base, string>` shape will now see that TS2345.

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

- ffd9d40: Operators on a type parameter dispatch to the dictionary in scope. In generic code
  (`function f<A>(c: Numeric<A>, a: A, b: A) { return a + b; }`) the operator used to stay
  JavaScript's own, and a specialization of the function copied that native body for the concrete
  instance, so `f(numericPoint, p, q)` returned a string or `NaN` with no build error. It now
  compiles to `c.add(a, b)`, finding the dictionary as a parameter (also of an enclosing function),
  an `= implicit()` parameter or a `const` above it, through type aliases; specialization inlines
  the instance for it; and `typesugar check` drops TypeScript's operand errors there (TS2365,
  TS2362, TS2363) and types the result as `A`.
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

- 331ff21: Return-type-driven specialization matches Result types by declaration, not by
  name (PEP-062 row 10). It used to take any type named `Result`, `Either` or
  `Validation` as a source and rewrite any call named `ok`, `err`, `Result.ok` or
  `R.ok` in its body, so a library's own `Result` (a class with static `ok`/`err`,
  for example) was rewritten. A renamed import of the constructors
  (`import { ok as succeed }`) was missed, and a union target such as fp's
  `Either` (`Left | Right`) was never matched.
  - `ResultAlgebra.targetTypes` is now a list of `DeclarationRef`s
    (`{ module, name }` or `{ global }`) instead of type names. fp's algebras target
    `@typesugar/fp`'s `Option` and `Either`, and std's targets the global `Promise`.
    Alias imports and type aliases of a registered type
    (`type Res<A> = Either<string, A>`) are followed.
  - New `registerResultSource`/`getResultSources` register the Result types
    that may be rewritten and their `ok`/`err` constructors. A Result type that
    isn't registered is never rewritten. typesugar registers none itself.
  - `getResultAlgebra(typeName)` is replaced by `getResultAlgebras()`.
  - transformer-core: `specializeForResultAlgebra` and `rewriteResultCalls` take
    the `ResultSource`, and `getTypeName` is removed.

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

- 9bcb9d8: More places that caught a type-checker failure and quietly degraded now say so with a warning:
  `@impl`'s test for a type-level function (the type was silently treated as a data type), the check
  of whether a `@derive` companion is assigned before a use above its declaration (the use was
  silently taken as running first), the scan of an instance method's body before it is inlined (the
  method was silently called through its instance), and the check of what is read before an inlined
  call whose effects might be hoisted.
- 0e0fe90: The rest of the places that caught a type-checker failure and quietly degraded now say so with one
  warning: `@reflect`'s metadata (a field's type was silently "unknown", or every field was left out),
  matching an instance against a type's default type arguments (the instance was silently not found),
  following an imported instance's alias before inlining it, and specialization's symbol comparisons,
  primitive-instance test, body lookup and return-type-driven specialization (the call was silently not
  specialized). A repeat of the same failure is not warned again. A specialized call whose callee has no
  symbol is no longer cached under the callee's name, which two different functions of that name could
  share.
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

- fae35e9: `typesugar check` and `typesugar build` no longer fail on do-notation. They type-check the
  code as written, where a `let:`/`par:` comprehension is not valid TypeScript, and reported
  TS1214 on the `let`/`yield` labels, TS2304 on every bound name and TS2363 on every `a << e`
  (TS2869 on `a << e ?? fallback`), in every position; `build` exited 1 although its output was
  right. A new ComprehensionBlock rule hides exactly what the syntax causes, in files that
  activate the labels: the labels, a bind's `<<`, a bound name where the expansion declares it
  (and, when it also names an outer declaration such as the DOM's `name`, the errors from that
  declaration's type), and the expression-position preprocessor's `__letyield_N` tag, which
  `typesugar watch` reported. An unknown name, a wrong argument, or a bound name used where it
  isn't bound is still reported. A use of a bound name (`user.nme`) is type-checked only by the
  editor and `typesugar check --strict`, which check the expansion.
- a7158b3: An imported function's `.call`/`.bind`/`.apply` (a member every function has from the standard
  library) is never taken as an extension method on TypeScript 6 either: default-lib files were
  recognised by their `/// <reference no-default-lib="true"/>`, which TypeScript 6's lib files no
  longer carry, so `o.call(1)` became `helper.call(o, 1)`. They are now recognised by the program.
- ec2188f: Derived instances treat a branded primitive field (`number & { readonly __brand: "ProductId" }`,
  a `Newtype<number, "UserId">`, `string & {}`) as the primitive it is. Derived `Eq` rejected such a
  field ("Cannot derive Eq for 'Product'", TS9106, with "ProductId lacks Eq" in the trace), and
  derived `Clone` copied it with an object spread (`id: { ...a.id }`), which turns a number into `{}`.
  Now `Eq` compares it with `===` and `Clone` keeps the value.
- 81f31db: The derive markers are also their typeclasses' types
  - `Eq`, `Ord`, `Clone`, `Debug`, `Hash`, `Json`, `Semigroup` and `Monoid` from
    `typesugar` are now both the derive marker (a value, as before) and the
    `@typesugar/std` typeclass of that name (a type alias of the interface, not a
    copy); `Show` is `@typesugar/fp`'s `Show`. One import serves `@derive(Clone)`
    and `summon<Clone<Point>>()`. Before, the marker was only a value, so plain
    TypeScript reported TS2749 on `summon<Clone<Point>>()` and typed it as `any`,
    and `const copy = summon<Clone<Point>>().clone(p); copy === p` stayed
    reference equality unless `copy` was annotated. `typesugar` now depends on
    `@typesugar/std` and `@typesugar/fp` for these types; its runtime entry still
    loads neither (the aliases are type-only). `Default` and `TypeGuard` have no
    typeclass interface yet and stay values only.
  - `summon<TC<T>>()` and `derived<TC<T>>()` find the typeclass `TC` names
    through the checker (imports, renames, forwarding type aliases) instead of by
    its spelling, so `import { Clone as Copyable } from "typesugar"` and
    `summon<Copyable<Point>>()` resolve `Point`'s `Clone` instance.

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

- 34850dc: `typesugar check` and `typesugar build` accept a direct call to a derived companion
  (`Point.Eq.equals(a, b)`, `Point.Debug.debug(p)`), the form the derive guide documents. They report
  the diagnostics of the program before expansion, where the companion doesn't exist yet, and failed
  with TS2339 ("Property 'Eq' does not exist on type 'typeof Point'") for a class and TS2693
  ("'Point' only refers to a type") for an interface or type alias. A new diagnostic suppression rule,
  `DerivedCompanionAccess`, suppresses these when the receiver's declaration derives the accessed
  typeclass; `Point.Ord` on a type that derives only `Eq` is still an error.
- 291dc90: A type whose derives only generate its companion (`/** @derive(Eq, Clone) */ export interface Vec`)
  can be re-exported by name. `typesugar build` dropped `export { Vec } from "./vec.js"` (and
  `import { Vec } from "./vec.js"; export { Vec };`) from the JavaScript, because `Vec` is only an
  interface in the source, while the `.d.ts` still exported it; a consumer's `a === b`
  (`Vec.Eq.equals(a, b)`) then failed with "does not provide an export named 'Vec'". The emit now
  keeps a re-export whose target, followed through every alias, is a type a derive makes a value.

  Under `verbatimModuleSyntax` and `isolatedModules`, `typesugar check` and `build` no longer report
  TS1484 on `import { Vec }` or TS1205 on `export { Vec } from` for such a type (`export type`, the fix
  TypeScript suggests, would leave the companion out of the JavaScript), and `typeof Vec.Eq` in a type
  position is no longer TS2693. A type without derives is still reported.

  An exhaustive destructuring `match: switch` at the end of a function, whose every case returns or
  throws, is no longer TS2366 ("Function lacks ending return statement") or TS7030 in `typesugar
check` / `build`. A switch a `break` can leave, or whose last case falls off the end, still is.

- 5f9af12: A `derived<TC<T>>()` const whose derivation failed is no longer used as an instance by the
  by-name scope walk either: `= implicit()`'s by-name fallback emitted `same(x, x, eqInner)` with
  `eqInner` the un-expanded stub (only the type-based resolver dropped it). Companion-path
  extraction and do-notation instance lookup go through the same walk. `findInstanceInScopeByName`,
  `findEmittableInstanceByName`, `resolveDoNotationInstance` and `InstanceExtractionContext` now
  take a full `MacroContext`.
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
- 7340c04: Extractor patterns come from `Destructure` instances. `Name(...)` in a
  pattern (fluent `match()` or a `match:` switch) resolves a
  `Destructure<typeof Name, Input, Output>` instance by `Name`'s symbol, from the
  current file, the modules it imports, or the module that declares `Name`. An
  instance with a `@destructure` descriptor (`not-null -> self`,
  `kind = "circle" -> r`, `always -> x, y`, ...) is inlined: the test and the
  field reads, no call. Without one, its `extract` is called once and the result
  destructured. A name with no instance is still an `instanceof` pattern.

  **Breaking (internal):** `registerProductExtractor`, `registerCustomExtractor`
  and `clearRegisteredExtractors` are removed (nothing outside tests used them);
  declare a `Destructure` instance instead. `@impl` on a multi-parameter
  typeclass no longer warns that it can't generate a companion.

- 8f533b0: Do-notation finds a `FlatMap`/`ParCombine` instance by the first bind's type when no instance carries its printed name. With `@impl FlatMap<Result>` for a union `Result = Ok | Err`, a bind typed `Ok<…>`, `Err<…>` or an alias of `Result` used to fail with TS9225 ("No FlatMap instance for 'Ok'"); it now resolves when every class or interface the bind's type is made of is part of the instance's type. Name matches still take precedence.

  `typesugar check` and the language service no longer report TS2348 ("Value of type 'typeof X' is not callable") for a class used as an extractor pattern (`.case(Ok(v))`, `case Ok(v):`); the expansion never calls it. The error is still reported outside patterns, including in an arm's result.

- 7d84596: Docs and comments brought in line with the extractor typing, covering-match,
  marker-type and scoping fixes: the fp README's `Some`/`None` output (the
  assertion, no `MatchError`), the std and macros READMEs on when a match has no
  throw, the umbrella README on markers being types, the reserved TS9702 (no
  "automatic"/"explicit" modes in 1.0), and core's prelude, resolution-scope and
  `ResolutionConfig` comments (the mode and prelude are not read).
- 592d66b: An enum value resolves the enum's own instance before the primitive's: `Color.Green.show()`,
  `c.show()` on a `c: Color` narrowed to one member, and `show(c)` through `= implicit()` used
  `@impl Show<number>` beside an `@impl Show<Color>`, because an enum member's type is mutually
  assignable with `number` and was matched before being widened to its enum. Resolution now looks
  for an instance declared for the enum itself (by symbol) first, in every scope, and falls back to
  the primitive's only when the enum has none. `@impl Show<Color>` on an enum generates no
  `Color.Show` companion and no longer warns "'Color' is not declared in this file": a companion
  merged into the enum object overwrote a same-named member (`Op.Eq` beside `@impl Eq<Op>`) and
  appeared in `Object.values(Status)`. The instance resolves by its declared type without one. An
  enum member passed where an instance is expected (`log(Op.Eq)`) is no longer taken for the
  `Eq<Op>` instance by its dotted name.
- eb77b03: `extend(value).method(args)` falls back to the ordinary method-call rewrite when no typeclass
  instance or registered extension matches: it used to emit a new `value.method(args)` node that the
  visitor never rewrote, so `extend(150).clamp(0, 100)` with std's import-scoped `clamp` became
  `150..clamp(0, 100)` and threw at run time. On an unconstrained type parameter it is now an error
  that says to take the instance as a parameter (`S: Show<T> = implicit()`), instead of a silent
  `x.show()`. `const e = extend(x)` stays an error by design (extend() compiles to a direct call, so
  there is no wrapper value), and its message now names the value and method and says what to write
  instead. Import-scoped extensions are also found for a call a macro rebuilt with `factory.update*`.
- c60519f: An import used only through extension calls (`import { clamp }` for `n.clamp(0, 100)`, or a
  `/** @extension */` object import) is no longer reported unused under `noUnusedLocals` (new
  ExtensionImport suppression rule; a declaration split between a JSDoc `@derive` tag and
  extension calls is covered too). An `@extension` tag on an import that enables nothing gets a
  warning (PEP-064 Wave 2).
- 4ca9f31: A `"use extension"` file's self-registration calls type-check under `noImplicitAny`. They were
  emitted as `globalThis.__typesugar_registerExtension?.(...)`, which is TS7017 where the hook is
  declared nowhere, so `typesugar check --strict` reported every exported extension of
  `@typesugar/std` and `@typesugar/graph`. They are now `(globalThis as any).__typesugar_registerExtension?.(...)`,
  like the companion registry's calls.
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

- 413f98f: Extension-method chains through generic functions, found porting remeda:
  - `users.sortBy(f).groupBy(g)` is rewritten to `groupBy(sortBy(users, f), g)`. The chained call
    used to be left as written, a TypeError at run time that `typesugar check` did not report,
    when the inner function's return type is a mapped or conditional type over its type parameters
    (remeda's `ReorderedArray<T>`, `Chunk<T, N>`), also through a variable it initialises. Only
    overloads that take the rewritten call's argument count are considered, so a purried
    data-last overload is no longer taken for the data-first one. A chained call that still cannot
    be rewritten is now an error when the receiver's inferred type has no such method; not when
    that type says nothing about its members (`unknown`, `{}`, as for remeda's `First<T>`).
  - `typesugar check` no longer reports TS2551 ("Did you mean 'sort'?") for an extension call whose
    name is close to a member of the receiver (`xs.sortBy(...)` on an array), nor TS7006 for a
    callback inside an array or object literal argument (`xs.sortBy([(u) => u.score, "desc"])`).
  - Under `noUnusedLocals`, `typesugar check`, `build` and `watch` no longer report an import used
    only through method syntax as unused (TS6133/TS6192); a declaration with some bindings used
    that way reports only the others.

- bec2d2b: An inlined operator chain no longer moves a side effect in front of an earlier read. In
  `pv + (bump() + bump())`, the two `bump()` calls were bound to `const`s before the statement
  while `pv` was read in it, after them, so a `bump()` that reassigned `pv` changed the result
  (`{ x: 1000, y: 1000 }` instead of `{ x: 1, y: 10 }`; likewise `this.pos + (this.step() +
this.step())`). An operand with side effects is now hoisted only when nothing in the statement
  is evaluated before it except literals, `this` and `const` names (checked through the type
  checker); otherwise that level is applied as a function call in place. Hoisted `const`s also
  go after the statement's leading comments now, with a JSDoc comment staying on the statement.
- fbf4ef1: `@impl TC<T>` for a type declared in another file or package no longer warns "no 'T.TC'
  companion generated". It is how every instance for a type you don't own is written (effect's
  `@impl FlatMap<Effect>`, fusion's `@impl Functor<LazyPipeline>`), nothing at the `@impl` can
  change it, and a `T.TC` written anywhere is a TypeScript error where it is written. The warnings
  that the `@impl` can act on stay: a class declared after the instance, a const or ambient enum,
  a type that is not a plain name.
- 8b4060d: Diagnostics suggest `/** @impl Typeclass<Type> */` for a hand-written instance. The
  "no instance" help used to say "provide @instance Eq<Color>", and a bare `@impl` said
  `@impl("Type")` / `@impl(Typeclass, Type)`: decorator forms, which TypeScript rejects
  on a `const`.
- 75f1968: `@impl` on an unannotated HKT instance keeps the instance's own type. It used to annotate the
  const with the typeclass's expanded type, which dropped every member the typeclass doesn't declare
  (`_tag`, `orElse` on `@typesugar/fp`'s `flatMapOption`) from its type and from the `.d.ts` emitted
  from the expansion, and made `typesugar check --strict` report them as excess properties. The
  initializer now `satisfies` the expanded type intersected with an index signature: an extra member
  is allowed, a missing or misspelled one is still an error at the instance (`check`, `build` and
  the editor report it),
  unannotated method parameters are still typed from the typeclass, and so is `this` in an
  object-literal method (`this.map(...)`). An instance for a type-level function with its own parameter (`@impl
FlatMap<EitherF>`, where `EitherF<E>` fixes `E`) or for a type with more than one unfixed parameter
  gets no expanded type, instead of a wrong one (`EitherF<A>`, `Either<A>`).
- e016c8d: An `@impl` tag naming a type through a namespace import,
  `/** @impl Eq<geo.Point> */ export const eqGeo = derived<Eq<geo.Point>>();`
  with `import * as geo from "./geo"`, was an error saying the tag should be
  `@impl Eq<geo.Point>`: the tag's name was looked up whole in scope. A
  qualified name is now resolved through the checker, segment by segment.
- 624d80a: `implicit()` with literal arguments, `max(3, 7)` for
  `max<A>(a: A, b: A, O: Ord<A> = implicit())`, was TS9001 "No instance found
  for `Ord<3 | 7>`" (with help to `@derive(Ord)` on `3 | 7`). The instance is
  now looked up for the literal type's base type (`Ord<number>`), widened by
  the checker, as method syntax already does for a literal receiver.
- 810c4d8: An imported function is an extension for `recv.method(args)` only when it can take the rewritten call: the receiver plus the call's arguments (any number with a spread argument). Found porting remeda: a generic first parameter accepts almost any receiver, so remeda's one-parameter `isArray<T>(data: ArrayLike<unknown> | T)` matched `Array.isArray(c)`, and for a method the receiver lacks the same mismatch could pick an import that can't take the call over one that can, or report a false ambiguity between them. The rewrite, the `ExtensionMethodCall` diagnostic rule and the unused-import check share the check, so `typesugar check` keeps the TS2339 of a call no import can take.
- e0ba26b: An imported typeclass instance is an extension provider only for its own type: with a numeric
  enum `Color` and `import { showColor }` (an `@impl Show<Color>`), `n.show()` on `n: number`
  became `showColor.show(n)`, because `number` is assignable to `Color`. The receiver must now be
  the instance's type by identity (literal receivers such as `Color.Red` are widened first); other
  imported objects are unaffected. `InstanceScanner.scanValueDeclaration` reads one value
  declaration as an instance, and `isTypeclassDeclared` is exported.
- 4b0d84d: An `@impl` instance's method is inlined into another module only where every name its body uses
  resolves there to the same declaration. `ordNumber.eqv(NaN, NaN)` in a file that imports only
  `ordNumber` compiled to `compareNumber(NaN, NaN) === EQ`, a ReferenceError at run time, because
  `@impl` registered its methods without the symbols their names resolve to and the call site
  accepted any name that resolved to nothing. Such a call now goes through the instance and warns
  TS9602 naming the identifier. A type name in an inlined body that doesn't resolve to the same type
  at the call site is written through an import type, and the method's own type parameter as the call
  instantiates it, so the expansion type-checks under `typesugar check --strict`.
- 76af80e: An inlined instance-method call no longer narrows its argument to `never`.
  `destructureCons.extract(Nil)` inlined as `(Nil != null ? [Nil.head, Nil.tail] : undefined)`, and
  with `Nil: null` the test narrowed `Nil` to `never`, so `typesugar check --strict` reported
  `Nil.head`. A call whose argument the checker finds narrower than its parameter, and whose body
  reads that parameter more than once, now goes through the instance; one that reads it once is
  inlined as before.
- ac891d1: An inlined `@impl` method no longer writes `any` for a type the call site can't name.
  `mkP.make(1)`, where the call site doesn't import `P`, inlined as `({ x: 1 }) as any`, so the
  emitted `.d.ts` said `p: any` (the source says `P`) and the expanded type check saw nothing. Such
  a type is now written through an import type (`import("./ord.js").P`), and the method's own type
  parameter as the call instantiates it (`o as unknown as number`); one that can't be named at the
  call site (a type private to the instance's module) keeps the call going through the instance. An argument narrower than its parameter (`extract(Nil)`) that
  the body reads more than once is no longer asserted as `any` either: that call goes through the
  instance.
- c7fb29f: Instance resolution prefers the instance declared for the type itself over one for a type of the
  same structure. Two classes with the same fields (`class UserId { constructor(public value: string) {} }`
  and an `Email` of the same shape) are assignable to each other, so with both `@derive(Eq)`'d,
  `===` on two `UserId`s, `summon<Eq<UserId>>()` and `implicit()` failed with "Ambiguous Eq instance
  for type 'UserId': UserId.Eq, Email.Eq". The tie is now broken by symbol identity; a structural
  match still resolves a type that has no instance of its own.
- 508c7d3: The instance scanner no longer swallows a type-checker failure: a module whose exports can't be
  read, a re-export whose alias can't be followed, an instance type that can't be resolved (matched
  by name only), a `@derive`'d type's companions and a type an `@impl` tag names are each reported
  once as a warning (at the use site's file when the failure is in another file).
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

- 6659c44: An operator, `summon` or `implicit()` above its type's `@derive` declaration
  in the same file didn't find the companion: the local scope only saw it once
  the derive had expanded. `function f(a: P, b: P) { return a === b; }` before
  `/** @derive(Eq) */ interface P` was a TS9001 pointing at a derive that had
  succeeded (and `summon<Eq<P>>()` derived a second instance in place, TS9009).
  The local scope now reads the file's `@derive` annotations as the import scan
  reads another file's, so both orders compile to `P.Eq`, when the use is inside
  a function that can only run later: one bound to a name (a function
  declaration, `const f = () => ...`, a class member) that nothing above the
  declaration calls, except another such function. A use that can run before
  the companion is assigned (module top level, an immediately invoked function,
  a callback passed to a call at top level such as `xs.filter(v => v === q)`, a
  function called above the declaration, and a class's definition-time code:
  a static initializer or static block, a computed member name, a decorator,
  or a member a decorator receives) is still TS9001, saying so and to move the
  declaration up; it is never rewritten to a `P.Eq` that would throw. A
  reference to a class at definition time (from its own static parts, `this`
  in them included, or from code above the declaration) runs only what it
  runs: `new C()` runs the constructor and instance initializers, `C.m()` or
  `new C().m()` runs `m`, a member referred to directly may be called, and the
  class or an instance handed to other code may have any member called; so
  `static shared = new C()` or `static kind = C.name` leaves `C`'s methods
  rewritten, while `static early = new C().same(a, b)` makes `same` TS9001.
- f4ffc81: `typesugar check`/`build`: a fluent `match()` pattern name that shadows an outer declaration is
  no longer checked as that declaration. In `function len(s: Seg) { return
match(s).case({ kind: "line", len }).then(len + 1)… }`, TypeScript checked `len + 1` against
  the function `len` before expansion and reported TS2365, though the arm's `len` is the
  `number` the pattern binds. The MacroCallChain rule now hides the errors that come from the
  outer declaration's type for a name the arm binds (as ComprehensionBlock does for
  do-notation), on the name, a member/call chain starting at it, or a binary expression it is
  an operand of. The chain's expansion is still type-checked, so a wrong use of the binding
  (`len.toUpperCase()`) is reported at the line you wrote.
- b893cb6: The fluent `match()` chain has real types for tools that type-check unexpanded
  source (plain `tsc`, tsup's own `.d.ts` step, typescript-eslint, typedoc). It
  was typed `never`, so every fluent match failed there with "Property 'case'
  does not exist on type 'never'". Now `match(x)` is a `FluentMatch<T>`: literal
  arms and `.else()` type-check, and the value is the union of the arm results.
  A chain that ends in `.then()` is `R & FluentMatch<…>`, with `null` and
  `undefined` results kept beside the intersection; continuing a chain after
  such an arm is "possibly null" to plain `tsc`, and typesugar's own checks
  (`MacroCallChain`) suppress that error on the chain's receiver. Names bound
  by patterns are still undeclared to plain `tsc`. `FluentMatch`,
  `FluentMatchCase` and `FluentMatchArms` are exported from `@typesugar/std`.
- 914817e: `typesugar check`/`build`: a fluent `match()` whose arm result uses a pattern name that shadows
  an outer declaration no longer fails on the chain's result type. With the default lib, in
  `function label(u: U): string { return match(u).case({ kind: "user", name }).then(name)… }`,
  `name` was typed, as written, from DOM's `name: void`, and the `return` was TS2322 (likewise a
  local function `len` in `.then(len)`, and `const v: number[] = xs.map((x) => match(…)…)`). The
  MacroCallChain rule now hides that assignability error, and the expanded check reports it where
  it was if the expansion's type is wrong too. The expanded check now also covers where a chain's
  value meets a declared type (`return`, a typed declaration, an argument), so a wrong result type
  built from pattern names (`.then(nm)` returning a `string` from a `number` function) is reported;
  before, it went unchecked. An error on a `return` the expansion rebuilt is reported at that
  `return`, not at the enclosing function's first line.
- be347df: `match: switch` case labels are literals, constants or patterns. A label the switch form didn't recognise used to compile, with no error, as a value compared with `===`, and the names in it threw `ReferenceError` at run time: an attempted guard (`case { kind: "rect", w, h } && w === h:`) or a type test (`case String(s):`). Anything else is now a compile error that names the fix; a call is a pattern only when its callee has an extractor. `typesugar check` no longer reports false errors on pattern cases: TS2678 "not comparable" on a pattern that lacks some of the variant's fields (`case { kind: "rect", w }:`), and errors from an outer declaration whose name a pattern also binds. A pattern that binds the scrutinee's own name (`match: switch (s) { case { kind: "a", s }: ... }`) no longer throws `ReferenceError`: the scrutinee is read from a `const` first.
- e97d2d1: `match: switch` has guards: `case P && cond:`. When the condition is false the switch tries the next case, and the condition can use the names `P` binds (they are read from the scrutinee, `w` → `s.w`). `case _ && cond:` is a condition alone, which is how a value computed at run time is compared (`case _ && n === twice(m):`). The condition is tested for truthiness, as `.if()` does (`case { name } && name:` matches a non-empty name). A guarded case covers nothing for exhaustiveness, as `.if()` in the fluent form. `typesugar check` reports a type error in a guard at the guard, and nothing about the label as written; the ESLint processor drops `no-constant-binary-expression` on a guarded label's pattern.
- 1d81282: `match: switch` tests below the top level: a literal, an extractor, a type test or a regex in a nested position (`{ kind: "a", inner: { tag: "x" } }`, `{ kind: "slot", value: Some(v) }`, `Some(0)`) is now a test instead of an error, reading nested values with `?.` so a missing optional parent fails the case. Object and array shapes with none of those inside still destructure; `[x, y, ...[]]` opts into an exact array length. Type tests (`String(s)`, `Date(d)`, a class without a `Destructure` instance) and regexes (`case /^a/:`) work at the top level, binding the narrowed value. `typesugar check` no longer reports TS2678 on a regex case label.
- 05dbbcb: `typesugar build` hid a TS2339 that `typesugar check` reported, for a method
  call the transformer then left as written (a TypeError at run time):
  `import "@typesugar/std/syntax/eq"; const m: number = 7; m.equals(7)` with no
  `Eq<number>` instance imported was suppressed because a built-in intrinsic
  existed, and `p.equals(q)` on a `@derive(Eq)` type was suppressed in a file
  that never activated Eq method syntax. The suppression now decides as the
  rewrite does: method syntax active in the file (an activation import or the
  typeclass defined there), and for a primitive receiver an instance resolved
  from scope (literals widened by the checker).
- dade880: An `@opaque` type declared in one file of a project is erased in every other file whichever is
  transformed first. Its rewrite used to be registered only when the declaring file was transformed,
  so `typesugar expand use.ts`, the language service or a bundler that reached the consumer first left
  `a.map(f)` a method call on what is really `A | null`. Every `@opaque` interface of the program is now
  registered before the first file is transformed (where the macro would run: the tag starts a line and
  the file imports typesugar). The companion functions are imported the way the consumer imports the
  declaring file (`./opt.js`), or by a relative path, not by the declaring file's absolute `.ts` path.
- d0392e0: `typesugar check` and `typesugar build` no longer fail on a rewritten `*`, `/`, `-` (or `%`, `**`):
  TypeScript reports `a * b` on two objects as TS2362/TS2363, which the OperatorOverload filter
  (TS2365 only) never covered, so the operators guide's headline example (`a * b; a / b; a - b` on
  rationals) exited 1 although the emitted `numericRational.mul(a, b)` is correct. Those are now
  dropped exactly where the operator is rewritten, decided as the rewrite decides it (shared
  `operator-chain-types`: both operands typed as rewritten, one instance from scope, a right operand
  that fits). A new RewrittenOperatorResult filter drops the knock-on TS2345/TS2322 when a rewritten
  operator's value (or an unannotated same-file `const` bound to one) is passed or assigned where its
  rewritten type fits (`rationalToString(product)`). The rewrite also treats such a const as an
  operand of its rewritten type: `const p = a * b; p + c` was left as JavaScript's `+`.
- babbb30: Chained typeclass operators are rewritten: `a + b + c` on rationals compiled
  to `numericRational.add(a, b) + c`, a string concatenation
  (`"[object Object]..."`), because TypeScript types `a + b` on objects as an
  error and the outer `+` saw no instance. An operator whose method returns the
  typeclass's own type parameter (`add(a: A, b: A): A`, recorded in the op
  index as `resultIsSelf`) now gives its expression that type, so
  `a + b + c` is `add(add(a, b), c)` and `a + b < c` is
  `lessThan(add(a, b), c)`. A method returning anything else ends the chain. Either operand can be such an expression,
  so `a + b * c` is `add(a, mul(b, c))` and `a - (b - c)` is `sub(a, sub(b, c))` (the right operand
  was typed by TypeScript, `number`, and reported as "right operand must also be"), and the chain is
  typed with an explicit stack, not recursion, whichever way it nests.
- 4f6ad83: PEP-034: Unified SFINAE registration and shared IDE infrastructure
  - Unified all SFINAE rule registration into `registerAllSfinaeRules()` to prevent drift between IDE paths
  - New `@typesugar/lsp-common` package with shared position mapping, AST helpers, and macro code actions
  - Added `getApplicableRefactors` and `getCompletionEntryDetails` to the TS plugin language service
  - Diagnostic parity test suite exercising all 6 SFINAE rules
  - Zed extension workspace detection (only starts LSP for typesugar projects)

- 928566a: PEP-049 Wave 4 (test debt):
  - `@typesugar/std`: rename the boolean extension `then(b, fn)` → `andThen(b, fn)`
    (and the matching `Boolean` global augmentation). A top-level ESM export named
    `then` makes the module namespace a thenable, so `await import()` of
    `extensions/boolean` rejected with `undefined` — the module was effectively
    un-dynamically-importable. Use `b.andThen(() => …)` for the lazy
    conditional; `thenSome`/`elseSome`/`fold` are unchanged.
  - `@typesugar/macros`: fix `@hkt` `_` detection inside object type literals.
    `type ObjF = { value: _ }` is now correctly recognized as Tier 3 and expands
    to `this["__kind__"]` (previously the `_` inside a `TypeLiteral`
    `PropertySignature` was skipped and the alias mis-classified as Tier 2).

- 48b621b: PEP-052 Wave 5: `Show` method-sugar activation, and a latent
  `resolveTypeString` bug fix.
  - NEW: `Show`'s interface now carries `@typeclass`, and a new
    `@typesugar/fp/syntax/show` marker (`@syntax-methods Show`) activates
    `.show()` method sugar — mirroring how Eq/Ord's method syntax is gated.
    `Show` has no operator form, so there is only one activation tier.
  - FIXED: `resolveTypeString` (used by the instance scanner to resolve
    `@impl <TC><Type>` type strings) silently resolved the `symbol`/`unknown`/
    `object` keyword types to `any` on some `ts.TypeChecker` configurations
    (an unbound synthetic node quirk), which — because `any` is bidirectionally
    assignable to/from everything — could make two unrelated instances
    (e.g. `@impl Show<symbol>` and `@impl Show<number>`) spuriously report as
    "ambiguous" for every other type. Every keyword type string now resolves
    through the checker's internal intrinsic getter (`getESSymbolType`,
    `getUnknownType`, `getNonPrimitiveType`, etc.) instead of an unbound
    synthetic node, and the fallback path is hardened so any keyword resolving
    to `any` (other than `any` itself) is treated as unresolvable rather than
    silently wrong.
  - FIXED: `@typesugar/fp`'s `package.json` had `"sideEffects": false`, which
    could let an aggressive bundler drop the new marker's bare side-effect
    import. Flipped to `true`, matching `@typesugar/std`'s existing markers.

- 57d76a1: PEP-052 Wave 7: primitive typeclass intrinsics (`eqNumber.equals` → `===`,
  etc.) are no longer hand-written source strings — they're reflected from
  `primitives.ts`'s real, live implementations, so the two can never drift
  apart again.
  - FIXED: two real bugs found while auditing the hand-written strings against
    `primitives.ts`'s actual bodies. `showString.show` used an unescaped
    template literal instead of `JSON.stringify`, producing broken output for
    any string containing a quote or backslash. `ordString.compare` used
    `.localeCompare`, which is locale/ICU-dependent and non-deterministic
    across environments, instead of a plain lexicographic comparison.
  - CHANGED: `hashNumber`/`hashBigint` no longer inline to a crude stand-in
    (`a | 0`, a lossy bitmask) at compile time — their real implementations
    (NaN/Infinity-aware, guaranteed-unsigned hashes) call another primitive as
    a helper, which is only safe at runtime, not when inlined verbatim into a
    caller that doesn't have that helper in scope; a registration-time safety
    check now correctly declines to inline these, falling through to a real
    function call instead. `hashString` (self-contained) still inlines-eligible
    at registration but isn't inlined either, for the orthogonal reason its
    loop body is too complex for the existing inlining pass. Runtime behavior
    when not inlined was already correct; only the compile-time inlining
    optimization for these is affected.
  - REMOVED: `DictMethod.source` and `inlineMethod`'s string-parsing fallback
    — every registered method is now a real AST node.

- ab72bde: PEP-058 Wave 1: declare `engines.node >=20` on all published packages and enable npm provenance attestations in the release pipeline.
- 2fb4b62: Fix: `summonAll` is now importable. It is a registered macro that declares
  `module: "typesugar"` and is documented as public API, but it shipped with no
  runtime stub and no facade export — so `import { summonAll } from "typesugar"`
  failed to type-check and the feature was unusable.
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

- e0694af: `assert(p === q)` on a type with an `Eq` operator printed an empty diagram
  (`__powerAssertFail("p === q", [], …)`): the operator rewrite passes copies of
  the operands, which have no source position, so nothing was recorded. A copy
  is now drawn at the column of the source expression it copies, so the diagram
  shows `p` and `q`. That includes an in-file instance whose method is inlined
  (`p.x === q.x`): an inlined argument keeps its link to the caller's source
  node when that node is in the file being transformed.
- 3e05585: A receiver's own method now always wins over a same-named import, as the extension-methods guide's resolution order says. An imported bare function used to override it, so `import { match } from "@typesugar/std"` (or from ts-pattern) turned every neverthrow `result.match(onOk, onErr)` in the file into `match(result, onOk, onErr)`, which was left unbound once the macro's import was elided. An import still stands in for a member that can't be called (a `step: number` field).

  On a value with no such member, `value.name(...)` is no longer dispatched to an imported `name` macro by name with the method call as its argument (which failed with "Fluent match chain does not root in a call expression"). It is an extension call, `name(value, ...)`, and when `name` is a macro that call now expands like any other call to it.

  An optional method (`fold?(...)`, which is `F | undefined` under `strictNullChecks`) and a member typed as a union of function types also count as the receiver's own method. When a macro is reached only through the method form, its import is now removed from the output, as it is for a direct call.

- 95b6631: `typeInfo<Box<number>>()` reports an optional parameter written in terms of the type's parameter
  instantiated: `set(v?: T)`'s `v` is `"number"`, not `"T"` (an optional field `label?: T` is
  `"number"` too, without the `undefined` its optionality adds). `fieldNames<T>()` lists the fields
  `typeInfo<T>().fields` lists, without the type's methods (`fieldNames<Box<number>>()` was
  `["label", "value", "set", "get"]`). A method whose signature the type checker fails on is left out
  of `typeInfo<T>().methods` with a warning naming it, instead of silently.
- f471698: `typeInfo<T>()` drops the `undefined` an optional field or parameter's optionality adds from any
  union, not only when one other type is left: `typeInfo<Box<boolean>>()` reported `label?: T` as
  `"boolean | undefined"` and `Box<string | number>`'s as `"string | number | undefined"`, where the
  non-generic forms are `"boolean"` and `"string | number"`. An `undefined` the declaration writes
  itself (`maybe?: T | undefined`) is kept.
- 5da6803: `typeInfo<T>()` is typed as `TypeInfo`, the shape the macro emits: its runtime stub declared
  `{ name; fields: { name; type }[] }`, so `info.kind` and `field.optional` were type errors. An
  optional field's `type` is its declared type (`age?: number` is `"number"`, with
  `optional: true`), as the guide shows, not the `"number | undefined"` the checker gives an optional
  property under `strictNullChecks`; a field of a generic declaration (`value?: T`) still shows its
  instantiated type. The reflect examples run again (`validator<T>()` returns
  `{ success, value } | { success: false, errors }`).
- 51a72ca: `typesugar check` no longer hides real errors next to a rewritten operator. A
  `DiagnosticSuppressionRule` can now report `replacementDiagnostics` in place of a diagnostic it
  suppresses (identical ones are reported once; if computing them throws, the original is kept).
  `RewrittenOperatorResult` uses it to re-check the arguments after a rewritten `a * b`, since tsc
  reports only a call's first failing argument: `g(a * b, 5)` with a `string` parameter is now
  an error at `5`. `OperatorOverload` uses it to report a rewritten value used as a number, which
  TypeScript (typing `a * b` as `number`) accepts and which threw at run time:
  `(a * b).toFixed(2)` (TS2339), `const n: number = a * b` (TS2322, also for `+`), a `number`
  argument (TS2345), and `a * b > 0` when `>` isn't rewritten (TS2365).
- 616d213: `typesugar check` judges an overloaded call by all its overloads when an argument is a rewritten
  operator. TypeScript resolves `f(a * b)` against the overload that takes the `number` it sees,
  so with `f(x: number): string; f(x: Rational): Rational` check invented a TS2345 ("Rational is
  not assignable to number") and kept TypeScript's TS2322 for the `string` result, although the
  compiled `f(numericRational.mul(a, b))` is the `Rational` overload. Now a call some overload
  takes with its arguments as rewritten has no error (and has that overload's return type), a call
  none takes is TS2769 "No overload matches this call", and the re-check of the arguments after a
  rewritten one does the same.
- dca9c00: A type-checker failure while looking for a same-file `@derive` companion (a use above the
  declaration) is now a warning naming the declaration it skipped, instead of being swallowed.
- d7b3911: - `summon<Eq<X>>()` no longer resolves to a same-file `derived<Eq<X>>()` const
  whose derivation failed (it emitted `const s = m` with `m` the un-expanded
  stub). A failed `derived<...>()` is not an instance, wherever it is declared
  relative to the use.
  - Deriving finds the type by identity: the symbol the type reference resolves
    to, not a lookup of its name at the top of the file, so `summon<Eq<Point>>()`
    in a function with its own `interface Point` (or `Range`, beside the DOM's)
    derives that type, and `derived<Eq<geo.Point>>()` through a namespace import
    works.
  - One instance reached through two import bindings (`import { Vec }` from one
    module, `import { Vec as V2 }` from another that re-exports it) is one
    instance, not "Ambiguous Eq instance for type 'Vec': Vec.Eq, Vec.Eq".
- e40c7e3: `typesugar check` hides a TypeScript error only where the build rewrites the code:
  - The ExtensionMethodCall rule calls the transformer's own import-provider decision
    (`findImportedExtensionMatches`, now in `@typesugar/macros`) instead of its own copy, which
    lacked the checks for an unopted module namespace, a default-lib member (`.call`, `.bind`), a
    `declare global` stub and a typeclass instance for another type, and hid TS2339 on calls the
    build left as written (a TypeError at run time).
  - A union instance (`@impl Describe<Shape>`, `type Shape = Circle | Square`) serves a receiver
    narrowed to its members (`if (t.kind === "circle") t.describe()`); the call was left as written.
  - The OperatorOverload rule's TS2365 check is the rewrite's decision (`operatorRewriteResult`): a
    const bound to a rewritten operator (`const p = a * b; p + a`) and a narrowed operand of a
    union instance are no longer reported, and a primitive is decided by the type's flags, not its
    printed name. The rewrite and the filter try the same declared types for a narrowed operand.

- 0c9202a: `summon` and `implicit()` find a typeclass's own instances when the file
  reaches the typeclass through a re-export: `import type { Ord, Eq } from
"typesugar"` names `@typesugar/std`'s `Ord`, and `summon<Ord<number>>()` was
  TS9001 because the file doesn't import `@typesugar/std`, where `ordNumber`
  is. The package that declares the typeclass is now searched last, as if the
  file imported it, and the instance is imported from it. `implicit()` compares
  the typeclass by identity too (a renamed import, `Eq as Equal`, works).

  The TS9001 help no longer tells you to add `@derive(Eq)` to a primitive (it
  says the instance has to come from a module) or to import a typeclass the
  file already imports.

- 5cc34d9: With `import type { Show } from "typesugar"` (which is `@typesugar/fp`'s
  `Show`), `summon<Show<number>>()` and `implicit()` were TS9001: the search of
  the typeclass's own package scanned its root exports, and fp exports its
  instances only inside a namespace (`TC.ShowOps.showNumber`). That search now
  also enters the package's namespace re-exports (by symbol, up to three deep)
  when the root has no match, and imports the namespace (`TC`). The TS9001 help
  for a primitive no longer says only `@typesugar/std`'s typeclasses come with
  instances.
- 8204470: Fixes found with instances for types you don't own (Turf case study):
  - An instance whose method calls a macro (a recursive `clone: (t) => ({ ...t,
children: t.children.map((c) => summon<Clone<Tree>>().clone(c)) })`) was
    inlined at call sites from its unexpanded source, leaving the raw `summon`
    call in the output ("summon is not a function" at run time). Such a method
    is no longer inlined; it is called through its dictionary.
  - `implicit()` auto-specialization emitted the specialized copy's parameters
    without types (`a => ...`), so the expanded TypeScript failed
    `noImplicitAny`. An annotation that names a type parameter now gets the
    call's type (`(a: Feature): Feature => ...`), and each instantiation gets
    its own copy. The specialization cache is also keyed by a stable function
    identity, not the checker's lazily assigned `symbol.id`, which could change
    between two calls of one function (or be 0 for two different ones).
  - Derived `Eq` rejected a field typed with an alias of an array or tuple
    (`Position`, `BBox` from `@types/geojson`, F12), because the field check
    read the type's text. The check now runs the same code that generates the
    comparison, which compares arrays, tuples and unions of them element by
    element; a nullable field's exact instance (`Eq<GeoJsonProperties>`) is
    used when one is in scope; and a sum type's variant fields are compared
    through locals of the variant's type, so each comparison is type-checked.
  - A union-typed field with a `Clone` instance in scope (`derived<Clone<Geometry>>()`)
    is cloned through it instead of being re-derived inline.
  - Deriving for a type exported from the same file (`export class Box<T>`)
    found no type to derive from.

- c1e797e: `typeInfo<T>()` reports methods. `TypeInfo` declares `methods`, but the emitted literal had none,
  so `typeInfo<Calculator>().methods` was `undefined` and the methods were listed as fields. A
  class's methods and an interface's method signatures now go to `methods`, with each parameter's
  name, type and optionality and the return type as the type checker gives them (as the `@reflect`
  class metadata already does); a function-valued property stays a field.
- 6edd688: `validator<T>()` validates a primitive or literal `T`

  `validator<string | number>()` emitted an object validator: it failed any value
  that was not an object ("Expected object, got string") and then checked the
  apparent members `toString`, `valueOf` and `toLocaleString`, so it rejected
  every value the type allows. A `T` whose members are all primitives or
  literals (`string | number`, `"a" | "b"`, `boolean | undefined`, an enum) is
  now checked as a whole, failing with `Expected string | number, got object`.
  Object types are validated as before.

- 615d4c1: A chain of inlined typeclass operators (`a + b + c + d` on a product type) is one expression:
  `({ x: ((a.x + b.x) + c.x) + d.x, y: ... })`. Beyond the first level, each level used to be applied
  as an IIFE over the previous level's object (`((a, b) => ({ ... }))(({ ... }), c)`), because the
  inliner can't substitute an object literal its body reads twice. It now reads each property's
  initializer where the body reads `p.x`. A value read more than once (a rational's denominator)
  or an operand with side effects is bound to a `const` just before the statement when the chain
  is evaluated first in it; elsewhere that level stays a function call. Operands are still
  evaluated once, in order.
- Updated dependencies [e92220f]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [f8dcade]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [c5ebf64]
- Updated dependencies [d79d995]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7d84596]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [810833a]
- Updated dependencies [0435dc6]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [c9a1e3e]
- Updated dependencies [810c4d8]
- Updated dependencies [4b0d84d]
- Updated dependencies [977888e]
- Updated dependencies [283fe78]
- Updated dependencies [eb6e5a8]
- Updated dependencies [0780883]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [a591082]
- Updated dependencies [2b2fda8]
- Updated dependencies [4f6ad83]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [563e46b]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [93ea406]
- Updated dependencies [51a72ca]
- Updated dependencies [cf7c08b]
- Updated dependencies [2f1744b]
  - @typesugar/core@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
