# @typesugar/transformer

## 0.6.0

### Minor Changes

- abe0381: The cache of expanded files (`diskCache`, `typesugar run`) notices every change that a file's expansion rested on. It used to give old output after, among others: another value of an environment variable that `comptime` or `cfg()` reads, an edit to the typesugar config, a new file that adds to a global type, a rebuilt macro of a linked package, `pnpm patch`, and an update of a package that only another package imports.

  A file whose macros read the clock or a random number is expanded on every run, because its result can't be compared: `comptime(() => new Date().toISOString())` is now the time of this run. During one run it keeps one value. webpack and Rspack don't keep such a file in their own caches.

  New for macro authors: `ctx.doNotCache("the time")` says the same for a macro that reads such a value with its own code. `ctx.addDependency` is still the way to report a file.

  `docs/PERFORMANCE.md` names the two kinds of change that can't be noticed: what a macro reads with its own code without saying so, and a file in `node_modules` that was edited after the install.

  A `TransformCacheEntry` of `@typesugar/transformer` is now `{ result, record }`: its `contentHash` and `dependencies` are in the record.

- 09dfd19: In a project on TypeScript 7.1 or later, the project's own TypeScript checks the expanded code and writes the JavaScript and `.d.ts` files, for `typesugar check`, `build` and `watch`, for `emitDeclarations()`, and for the bundler plugin's `strict` check. Macros still run on typesugar's TypeScript 6.

  There, these always make the check that `--check=expanded` makes: errors that only the source as written has are no longer hidden by rules, and errors in the expansion that the default check missed are reported. Projects on TypeScript 6 or 7.0 are checked as before. A file with no macro can now use syntax TypeScript 6 doesn't know, such as `import source`.

  The expanded check also reports an import that leads nowhere when a macro removed the import from its output.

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
- a99f320: `typesugar run` keeps the expanded files in `.typesugar-cache/transforms` and uses them on the next run, without `--cache`. A small script takes 0.3 s the second time instead of 0.8 s. `--no-cache` turns it off, and `--cache <dir>` keeps the files somewhere else.

  The files hold every value that `comptime` read, so the folder has a `.gitignore` that keeps it out of git and npm packages. An entry that no run has used for 30 days is removed. With `--cache <dir>`, a folder that has other files in it is yours to ignore. Don't save it in CI if `comptime` reads a secret there: the [guide](https://github.com/typesugar/typesugar/blob/main/docs/PERFORMANCE.md#in-ci) has the details, and a step for GitHub Actions.

  For `diskCache` in the bundler plugins too: builds at the same time can share the folder, where one used to drop what the others had kept. A damaged entry counts as none, where some stopped the build. The `manifest.json` is gone, and with it `DiskTransformCache`'s `save()` and `size`.

  Also fixed: `typesugar run` of one script several times at once could fail with `Cannot find module`, and a run that was killed could leave the expanded script beside its source.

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

- 33557f9: `typesugar check` and the other commands print all of a long output into a pipe that is read slowly. On macOS and Linux the end was lost, with the last errors and their number. And `check` and `build` are faster for a file with many errors: 3,000 in one file took 16 s, and take 2 s.
- 044ed5c: In a project with `"module": "commonjs"` and bundler resolution, its default, methods of an `@opaque` type from a package (`Option`'s `.map()`, for example) are erased again. They were left in the output without an error, and the program failed at run time. With `"moduleResolution": "node10"` each call is an error (TS9228).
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

- 97431a6: `typesugar build` no longer breaks a program that imports a `const enum`. It kept `import { Kind } from "./kinds.js"`, though TypeScript writes the enum's values in place and nothing of the enum is there at run time, so an ES module failed to load ("does not provide an export named 'Kind'"). The import is now left out where `tsc` leaves it out, and stays where `tsc` keeps it, as with `isolatedModules`.
- 660dbac: Calling another file's function through a namespace, `lib.shown(x, eqNumber)` with `import * as lib` or `Inner.shown(x, eqNumber)` with an imported `export namespace Inner`, could give JavaScript that didn't parse, or that had other strings and numbers than the source, with no error. Such a call now passes the instance, as a call of any imported function does. `typesugar expand` says so (TS9602).
- 6c9cd59: `typesugar check --check=expanded` no longer reports an error for a specialized copy in three cases where the copy runs correctly:
  - A method that says it is a type guard narrows its argument in the copy too (`if (M.is(x)) r.push(x)`). Its code stays in a small function there, except for `typeof v === "string"` and `v instanceof Date`.
  - The result of a method whose code is a literal can be compared with another literal: `const l = 0 as number; if (l === 1)`.
  - A function that declares a type with the name of the call's type is no longer copied. TS9602 says why.

- 43bbf0d: A type with `@derive` can be a default export, and can be in a namespace. Both could build without an error and then fail when the program ran.
  - **Default exports.** `export default Point`, for an interface or a type alias with a derive, was left out of the JavaScript, so `import Point from "./point.js"` failed to load. It is now there, also when it stands above the type, and in `typesugar run`. So are `export default interface Point`, `export default class Point`, `export default Shop.Item` and, in CommonJS, `export = Point`. In `typesugar build`, a default export of an imported type without a derive no longer keeps the import, which failed to load.
  - **Namespaces.** Outside `namespace Shop`, the instance of `Shop.Item` was written as `Item.Eq`, which doesn't exist there. It is now `Shop.Item.Eq`, for an operator too, also in another block of the namespace and in another file. A file that has a `Shop.Item` without importing `Shop`, from a function it calls, gets the import for a method, `extend` or `= implicit()`, and not for an operator. If the namespace or the module doesn't export the type, the error names what to export. A namespace with only types in the source is emitted when a derive gives it a value. `import Item = Shop.Item` and `export import Item = Shop.Item` work too.
  - **A derive in a `declare namespace`** makes nothing, because nothing of it is there at run time.

- a213a95: `typesugar build` also warns that `removeComments` drops the `@impl` tags of a package's instances (TS9013) when the
  project's own TypeScript 7.1 writes the declarations.
- dd963aa: The editor plugin opens a project faster: it knows all of the project's files from the start, where it used to add them one at a time and check the types anew for each. An edit of a file that many others import is also cheaper there: the types are checked anew once, not once for each of those files. So is an install: the types are checked anew once after it, and some changes of packages that were missed before are now seen.

  Macros in the editor now also see a declaration that no file imports, such as a `declare const` in one of the project's `.d.ts` files. It counts as soon as it is typed, also in a file that was empty or a module before.

- 7a99794: More errors in a file that a macro changed are at their place in the source.
  - **`typesugar build`** gives an error of a declaration (TS4060, TS4094) at its line in the source. It gave the line of the expansion.
  - **`check --strict`** gives an error about `a` in `a.equals(b)` or `a + b` at `a`. It could be at `b`, or at another name on the line. The editor can now rename `a` there, and go to its definition.
  - **`check --strict` with `noUnusedLocals`** reports one unused name of several (`import { used, unused }`, `const used = 1, unused = 2`) at that name, and no longer says that all of them are unused. An import that only the tag of a failed `@derive` names isn't reported beside the failure. An unused import is reported where a tag names another type of its name, such as `@impl Show<Item>` in a namespace with an `Item` of its own.

- 7038d55: An imported generic function can be called as a method on a value that fits its first parameter by its members. This used to need an array, or a value of the very interface or class that the parameter names. With `first<A>(self: Iterable<A>)`, `new Set([1]).first()`, `"abc".first()` and the same call on a class with a `[Symbol.iterator]` were the error TS2339, although `first(value)` was right.

  A function that now fits can also change what an existing call means:
  - With `total(self: readonly A[])` in one namespace import and `total(self: Iterable<A>)` in another, `[1].total()` is now the error that the method is ambiguous. Call the one you mean: `Arr.total([1])`.
  - An imported `equals<A>(self: { x: A }, …)` now comes before the `equals` of `@derive(Eq)` for a class with an `x`, as an imported `equals(self: { x: number }, …)` did already.
  - A generic function of the file itself comes before an imported one, as every function of the file does. With `/** @extension */ function first<A>(self: Iterable<A>)` in the file, `"abc".first()` runs that one, where 0.5 called an imported `first(self: string)`. TS9054 says where.

- 6e4e51d: Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

  With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

  An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

  For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.

- 643ed99: `typesugar watch` and the bundler plugins expand a file again when a module that only an `@impl import("…").T<X>` tag
  names has changed, whether the tag is in that file or in one it imports. Before, the instance kept the typeclass's old
  members, and an error about a new one wasn't reported.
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

- 44d10ad: With `noUnusedLocals`, `--check=expanded` and the bundler plugin's `strict` option no longer report an import that a macro added: `export const toUser = assert<User>();` gave `TS6133: 'ValidationFailedError' is declared but its value is never read`.
- 51a402e: The check of the expanded code (`check --strict`, `--check=expanded`, and `check` and `build` with TypeScript 7.1) and the
  declarations read a call of an instance's method as you wrote it. The body that takes its place is only in the
  JavaScript. It could have another type than the method, or be an error by itself:
  - `S.formatter(n)()` was "Expected 1 arguments" (TS2554) where the method returns `(width?: number) => string` and its
    code `(width) => …`.
  - `E.equals(OK, GONE)` was "no overlap" (TS2367), for two constants.
  - A parameter that only the method gives a type to had none (TS7006).

  In a JavaScript file, which can't hold types, that check doesn't report a generated parameter without one.

- 21a5737: A method that is declared on a built-in type, as `@typesugar/std/globals` declares `clamp`, is an error when it is called on what a comprehension gives: `list.length.clamp(0, 9)` after `const list = seq: { ... }`. TypeScript accepts the call, so `check` and `build` said nothing, also with `--strict`, and it failed at run time. Give `list` a type annotation, or write `clamp(list.length, 0, 9)`.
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

- 25c9044: A `wrap`, `unwrap`, `newtypeCtor`, `packExists`, `useExists` or `unsafeRefine` call has the type of the call as you wrote it, in the type check of the expanded code and in the `.d.ts` files. Until now both had the type of what the call compiles to:
  - `export const id = wrap<UserId>(42)` was `export declare const id = 42;` in the `.d.ts`, and `newtypeCtor<UserId>()` was `(v: any) => any`, so a package's users could pass any number, or anything at all. Rebuild a package that exports such values.
  - `wrap<UserId>(n)` in an `@impl` instance or in a `match` was "Type 'number' is not assignable to type 'UserId'" (TS2322), in `check` and `build`.

  The same goes for `validate`, `is`, `assert` and `assertType` of `@typesugar/validate`: `export const checkUser = validate<User>()` was declared as a function that returns `{ value: User } | { error: any }`, and is now one that returns a `ValidatedNel`. The package exports that type now, so a `.d.ts` can name it in a project that doesn't have `@typesugar/fp` itself (TS2883).

  `wrap`, `unwrap` and `unsafeRefine` still compile to their argument, now with the parentheses it needs. Without them, `return unwrap(` with a comment on the line below returned `undefined`, and `-unsafeRefine<Port>(-1)`, `unwrap("p" in o)` at the start of a `for`, and `unwrap(class {});` didn't parse.

  In CommonJS output, an exported function that a macro's call gives has the name of its variable: `export const f = Some(() => 1)` left `f` without one.

- 916080b: Under `"moduleResolution": "node10"`, a call of a method that an `@opaque` type from a package has (`Option`'s `.map()`, for example) is an error in every check and build, TS9228. It was left in the output without one, and threw at run time: that setting doesn't read a package's `exports`, so unless the main entry exports the method's function, typesugar finds no module to import it from. The error names the settings that work for a CommonJS project: `nodenext` or `node16`, or `bundler` with `"module": "commonjs"` from TypeScript 6 on.
- e5761c2: A call of an `@opaque` type's method works when no file of the project imports the package that declares the type, as when another package returns the value. It becomes a call of the type's function, imported from that package, or by a relative path from a `.d.ts` of the project. It was left as written, which fails when it runs.

  The import is chosen for each file that makes such a call. One could import another copy of the package than the value came from, or a name that leads nowhere from that file. A result kept by `typesugar run` or a bundler is made again when an install changes where the import leads.

  When there is no function to call, the call is an error, TS9228, that says why and what to do. Either the file can't import it (add the package to the dependencies, install one copy of it, or export the function from one of its entries), or the value is of a union that no single function takes. For a package that is linked into `node_modules` the first was TS9999.

- 8b0ab20: `typesugar check` and the editor no longer report "Type 'number' is not assignable to type 'Rational'" (TS2322) on a rewritten `a * b`, `a - b` or `a / b` that is a field of an object, the body of an arrow function, an array element, a class field, a default (of a parameter or in destructuring), a JSX attribute or child, a `yield`, a branch of `? :` or a side of `??` or `||`. Only a `const`, a `return`, an assignment and an argument were recognised. A value that doesn't fit is still an error, and so is anything else wrong in the literal, JSX element or call around it.
- 3e9bd73: A file is expanded again when a package that it rests on, or that package's types, is installed later. With packages that no package manager's list names, as after an install by Bun, a file that was expanded in the middle of an install could keep `any` for the missing types, in the editor and in the cache, even after an edit.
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

- ca30704: `checker: "project"` works in JavaScript files whose types are in comments. A `@typedef` with a `@property`, an `@overload`, a `/** @type {T} */ (x)` or a tag such as `@author` could end the command with TS9706.

  TypeScript 7.1 doesn't read a type such as `function(string): number` or `module:name` in a comment. If a JavaScript file of the project has one, typesugar now says where, and macros ask TypeScript 6's checker, as when the project's TypeScript can't be used. Write `(a: string) => number` and `import("name").Type` to use TypeScript 7.1.

- 8e7c413: `@typesugar/std/globals`, the declarations for a ts-patched `tsc`, now has the methods of `Range` too: `(1).to(3).toArray()` was an error there (TS2339). With these declarations, an object literal is no longer accepted as a `Range`: make one with `to`, `until` and `step`.
- ba35b8b: - An unchecked value is also reported where the refined type comes from a declaration file with `export as namespace`.
  - JavaScript files with a JSDoc cast no longer stop with TS9706 in a project on TypeScript 7.1.
- 9a41cfd: In the editor, a type or class can be renamed again in a file where typesugar erases code, such as a call of an `@opaque`
  type's constructor. "A macro rewrites code that uses this name" was the answer to every such name.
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

- 2af964c: With `checker: "project"`, a macro that runs out of stack during a question to TypeScript 7.1 no longer leaves the
  command waiting for ever on Windows. The process is now ended without another message to it.
- d936116: When a project has two versions of a macro package installed, each file runs the macros of the version that it imports. The version that was loaded first used to run for every file, so another order of the files could give other code. Where the version that a file imports isn't loaded, its functions stay ordinary calls; another version's macros don't stand in for them.

  This holds for every macro package that an import loads, `@typesugar/std` included. The exception is `@typesugar/macros`, which has the macros of `typesugar` itself: the transformer's version always runs, and an import that leads to another version is now a warning, TS9708.

  If a package of your workspace still has `@typesugar/std` 0.4.0, its files now give the error TS9707, whatever else is installed: macros of that version don't name their module. Update it to 0.5.0 or later.

  `typesugar doctor` names the macro packages that have several versions, and `typesugar doctor --verbose` lists every version that is loaded, with its folder.

  For macro authors, `MacroRegistry` has five new members, `loadFrom`, `copyFor`, `shareMacros`, `loadedFolders` and `filesFoundFor`, and `getLabelMacro` takes the files that the import leads to. A macro that your code registers itself, before the loader brings one with the same module and name, is kept without a conflict.

- 4660256: Vite's dev server, `vite build --watch` and Rollup's watch transform a file again when an edit of another file's imports changes its output. A call of an `@opaque` type's method can take the import of its function from what another file imports; the old import was kept until the calling file itself was edited. In a watch build, so does a file, at the next rebuild, whose types come from a package that was installed or removed since. Vite's dev server sends a hot update for an edit where it loaded the page again before, if no file that imports the edited one changes its output. From Vite 6, it also transforms a file again when a file that its macros rest on is deleted.

  For macro authors, `recordProjectRead("imports")` in `@typesugar/core` says that an expansion rests on which files the project has and on what they import from packages and declaration files, and on nothing else in them.

- c629d19: `typesugar watch` sees at once that a file was deleted or renamed. On macOS under load it could go on reporting "File not found" (TS6053) for it. It also sees that such a file is back when macOS doesn't say so.
- 753858b: `typesugar watch` sees more of what an edit changes in other files:
  - A label that a module exports again (`import "@typesugar/effect/syntax/do"`, or your own module) works in an expression, `const xs = seq: { … }`. It gave syntax errors that `check` doesn't.
  - A file whose macro looks at the whole project, such as `moduleIndex()`, is expanded again when any file changes.
  - A call of an `@opaque` type's method is looked at again when a package begins or stops to export the function that it becomes, or when an import somewhere in the project makes that function importable.
  - It goes on after a change of `jsx`, or of `type` in `package.json`. It ended with a crash when a file had a call of an extension, `p.same(q)`.

  In JavaScript, an object or array cast to `any` where a refined type is wanted is an error, as in TypeScript: `half(/** @type {any} */ ({ n: -1 }))`.

  A macro's tag below a comment line that opens and closes a code fence (` ```x``` `) is read. It was taken for a part of an example.

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [660dbac]
- Updated dependencies [6c9cd59]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [43bbf0d]
- Updated dependencies [716f13c]
- Updated dependencies [7a99794]
- Updated dependencies [7a99794]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [7a99794]
- Updated dependencies [a710466]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [60f5ab2]
- Updated dependencies [827cc28]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [44d10ad]
- Updated dependencies [51a402e]
- Updated dependencies [3ec1d3f]
- Updated dependencies [ed0eab2]
- Updated dependencies [8017aff]
- Updated dependencies [8dd3279]
- Updated dependencies [b560516]
- Updated dependencies [21a5737]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [ba35b8b]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [7a99794]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [077a996]
- Updated dependencies [8e7c413]
- Updated dependencies [d6bb5ef]
- Updated dependencies [adb476f]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [76c64d3]
- Updated dependencies [7a99794]
- Updated dependencies [be44101]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [768654d]
- Updated dependencies [6de3d71]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/macros@0.6.0
  - @typesugar/transformer-core@0.6.0
  - @typesugar/lsp-common@0.3.1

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

- 13a3309: `typesugar init` and `typesugar doctor` know projects on TypeScript 7.
  - `init` no longer adds ts-patch, its `prepare` script and the tsconfig plugins to a project on another TypeScript than 6. ts-patch crashes on 7, so every `npm install` failed there. If an earlier `init` added the script to a project that is now on 7, run `init` again: it takes ts-patch out of it.
  - `init` goes by the version that its installs bring, whatever the range says (`latest`, `catalog:`, `>=5 <8`). A TypeScript that only another package brought in doesn't count as the project's: `init` then installs version 6.
  - `doctor` passes TypeScript 7 unless something in the project needs 6 (the editor plugin in `tsconfig.json`, ts-patch or ts-loader), and says which. It fails if a script runs ts-patch on 7, also one in the root of the workspace. It warns if this Node.js can't run your macro packages next to TypeScript 7.
  - The `macro-plugin` template declares `typescript` as an optional peer dependency, `"*"`. With `<7.0.0`, npm refuses to install the package in a project on 7. Change yours the same way.

- 79b923d: Any labeled-block macro can return a value (PEP-066 Wave 1). Define `expandExpression` instead of `expand` and the label works as a `const`/`let` initializer, after `return`, as an arrow body and after `export default`, as `let:` and `par:` already did: `const r = sum: { a; b; }`. Renamed labels now work in those positions too.

  Fixes: `later(() => let: { ... } yield: f(x), 1000)` no longer loses the argument `1000`; a comprehension on a second declarator (`const a = f(), r = let: { ... }`), or on several, works; so does one in the arrow a `yield:` returns; `c ? () => par : { a: 1 }` is left alone; TS9223 also covers `yield: <expr>`; TS9223 no longer fires on `yield:` in a comment, string, property or nested function, and no longer suggests `return:`, which never parses.

  For macro authors: `LabeledBlockMacro.expand` is optional, so code that calls it must check for it. Removed from `@typesugar/std/macros`: `findValueSlot` and `emitComprehensionResult`, which macros no longer need.

- 1170b92: A labeled block works inside an expression (PEP-066 Wave 2): as an argument, an array element, an operand, a property value, in parentheses, in a template or JSX expression, and after `await`: `render(page, let: { x << load(); } yield: { x })`. The order of evaluation is kept and nothing is left around the value in the output. A `return`, `break`, `continue` or `yield` that would leave such a block is TS9229.

  For macro authors: `enclosingFunction(node)` in `@typesugar/core` finds the function a block is in as the user wrote it.

- dcba9d5: Labels are imported names (PEP-066 Wave 0). A label such as `let:` or `requires:` means a macro only in a file that imports it, and a named import can rename it: `import { let as doLet } from "@typesugar/std/syntax/do"`, then `doLet: { ... }`. Side-effect imports of a syntax module work as before and bring in all its labels. A renamed label works in statement position only for now. Two packages may offer the same label; importing both under one name is an error in that file (TS9227).

  For macro authors: a label macro must declare `syntaxModule`, and that module must export each label under its own name. Removed from `@typesugar/core`: `getLabeledBlock`, `getAttributeByTriggerLabel`, `activateLabelSyntax`, `isLabelSyntaxActivated`, and the `labels` tier of the syntax-marker fallback.

- 4a5ca7f: A macro package from outside typesugar runs on typesugar's TypeScript 6, also in a project on TypeScript 7. Before, its
  `import ts from "typescript"` found the project's, which has no compiler API from version 7. A library that the macro
  package loads still gets the project's, so bundle one that uses `typescript`. Before Node.js 22.15, and in the VS Code
  extension, nothing changes yet: there a macro package needs TypeScript 6 in the project.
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

- ad6f75f: In a project whose `typescript` is version 7, `typesugar check`, `build` and `watch`, the bundler plugin and `emitDeclarations()` use that version's library files. So code and macros see the built-in types that the project's `tsc` sees, such as `Math.sumPrecise` in 7.1's `es2026`. They also accept its targets, library names and options: `"target": "es2026"` and `deduplicatePackages` were errors in the tsconfig.

  `typesugar watch` now reports the errors in the tsconfig, as `check` and `build` do. It left them out.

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

- f4740f7: `typesugar schema pull <provider>` saves a server's schema to a file for a compile-time schema provider to read. It runs the command in the provider's own package, `@typesugar/<provider>/pull`. Experimental: the first provider, `@typesugar/graphql`, isn't on npm yet.
- ac73e75: A function's `ensures:` proves checks in the functions that call it (PEP-069 Wave 4).
  - With `proveAtCompileTime`, after `const v = clamp(x, 0, 100)` the prover knows what `clamp` promises about its result. It uses the promises of functions and static methods, never of one whose check was stripped.
  - An exported function with an `ensures:` gets `@contractEnsures` and `@contractStatus` tags in its `.d.ts`, so this works across packages too.
  - `typesugar check --contracts-report` lists these as `callee-ensures`, with the function and whether its condition was proven or is checked.
  - `typesugar watch`, the bundler plugins and the editor rebuild a file when a promise it relied on changes. A ts-patched `tsc` with `--incremental`, `composite`, `--watch` or `--build` can't, so there only functions in the same file are used.
  - The disk cache is no longer reused after a change to the `contracts` settings.

### Patch Changes

- 31771c6: `typesugar approve-macros` keeps the comments in your approval list, and no longer overrides approvals that come from a spread or a variable: it prints what to add instead.
- 7f0d81f: When a package's `typesugar.macros` names another package's macros, approving the first runs the second's macros. `typesugar approve-macros` and the error for an unapproved package now say so: `acme-ui (runs the macros of acme-engine)`.
- 4e23e7d: The disk cache (the `diskCache` option of the bundler plugins, `typesugar run --cache`) isn't used across a change of `security.allowedMacroPackages`. After an approval was removed, a build with a warm cache still used what that package's macros had generated and didn't name the package. After one was added, the build still reported the package.

  An error that stops the expansion of every file, such as an import of a package that isn't approved, no longer stays on the other files after the import is removed: in the disk cache, in the editor, or in a Vite dev server. The search for unapproved packages now runs once for a program instead of once for each file, so the error shows sooner on the other files of a large project.

- 3e35deb: `typesugar build --cache` no longer writes a cache. It never read what it wrote, so it only cost time. The option still works for `typesugar run`, where a second run skips the transform, and the bundler plugins have `diskCache`. On `build`, `check` and `watch` it does nothing and says so.

  With `strict: "incremental"`, the bundler plugins now check every file again after an installed package was updated, also one that only another package imports. Until now, files that weren't edited kept their last result, so a build could pass over errors from the new types.

- 60feef5: `typesugar build` and `check` now handle these files as `watch` and the bundler plugins do, instead of reporting errors in correct code:
  - A file with `F<A>` on a type parameter that only an import reaches (`tsconfig.json` often lists the entry alone).
  - A file with an import below a labeled block in a template (`${seq: { … } yield: { … }}`). The import of the label itself still has to come first.

  `F<A>` below such a block is now rewritten too, also by `watch` and the bundler plugins, and so is `F<A>` in `.mts` and `.cts` files, by `typesugar preprocess` too. In a file without imports, `#!` and `// @ts-nocheck` stay above the import of `Kind` that typesugar adds.

  `build`, `check` and `watch` report errors in a file with `F<A>` at the right line. Until now each was one line too low when typesugar added an import of `Kind` to the file. `--json` was right, and so was `--strict` except about declaration files.

  `build` and `check` name a label that a file uses in expression position but doesn't import (TS9224), as the bundler plugins do. The fix that `--json` offers, and `typesugar fix` applies, adds the import after the file's last one.

  `typesugar run` can load `.mts` and `.cts` files with macros, and `typesugar expand --ast` shows a labeled block in expression position as it is compiled.

- e256d1b: A file that uses a type parameter as `F<A>` gets a source map to the text you wrote. With a macro in the same file, the map led to the rewritten text, so errors from the bundler plugins' strict check and breakpoints were one line too low, and hover and go-to-definition in the editor didn't work. With a labeled block in an expression as well, the map was empty and every error was at the first character. The maps that `typesugar preprocess` writes now name their source file.
- a2d56e4: `typesugar create` writes projects that install, type-check, build and run: its versions are those of the release that wrote them, every file uses the project's name (a macro plugin that kept the template's name in its macros expanded nothing), each project gets its `.gitignore`, the app has an `index.html` and reads the environment with permission, and the macro plugin uses the current macro API and has an example you can run.
- a2919d8: `check --strict`, `build --strict` and the bundler plugins' strict check honour a `// @ts-expect-error` or `// @ts-ignore` below a labeled block in a template (`${let: { … } yield: { … }}`), and report one that nothing needs. They no longer call a used one unused inside a nested labeled block or a callback in one, and report none as unused in a `// @ts-nocheck` file. The editor no longer calls one below such a template unused when it accepts a broken `requires`.

  A directive between `const x =`, `return` or `export default` and a labeled block, or between two declarators, stays where it is, so it applies to the line below it.

- c3d6fd4: `typesugar doctor` finds packages that a workspace installs or declares at its root, no longer asks for the tsconfig transform plugin in a project that expands macros with a bundler plugin, and no longer warns that typesugar's packages have different versions, which they always do. It warns when no bundler config loads the plugin, even if the plugin is installed, and also looks for it in tsup and Vitest configs and in the build scripts that package.json runs.
- 890e508: The editor plugin no longer damages a file that macros expand. Organize Imports, file renames, formatting, comment toggling, folding, the outline, call hierarchy, semantic colours and completions now use positions in your source; some of them used positions in the expanded code. In such a file, or one whose macros failed, Organize Imports sorts and combines imports but removes none, because a macro may need one that looks unused. Completing a macro you already import no longer imports it again. Renaming no longer changes unrelated words or the symbol beside the cursor. In a file that uses macros, a name is renamed only where TypeScript finds the same uses with and without the macros expanded. Otherwise, as for the operands of `p + q`, a field of a class with `@derive` or a name that a `let:` block binds, the editor says that the name can't be renamed. A type or class with `@derive` can be renamed when expanding the renamed source gives the same code under the new name. Links in hovers, the related locations of an error and references across projects point at your source.

  In every file, renaming an imported name no longer renames the original in other projects when your editor is set to add aliases, and "Move to file" and expandable hovers work. The plugin also works in projects under directories such as `packages/core`, which it used to skip.

- 6d15cb8: When the editor plugin that the VS Code extension bundles can't load, every file that imports typesugar now shows an error on that import, with the real reason. Before, the editor showed nothing, and the TypeScript server log named a missing file instead of the cause. Nothing is reported when the project's own copy of the plugin is working.

  `typesugar doctor` now warns when `tsconfig.json` lists the editor plugin but an editor running the project's TypeScript can't find it: when it isn't installed, or when a pnpm workspace without hoisting has it only in a workspace package. It says which directory to install it in.

- ec95ba9: With `"erasableSyntaxOnly": true`, `typesugar check`, the bundler plugins' strict check and the editor report TS1294 for the enums, namespaces, parameter properties and casts that you write, and no longer at `@derive` and `@impl`. The namespaces that these macros generate are compiled to JavaScript.

  `strict: "incremental"` now checks a file again whenever you edit it. When the macros' output stayed the same, the file's errors kept their old lines.

- 9160714: With pnpm or Yarn Plug'n'Play, a file that imports `typesugar` no longer gets the warning "macro package 'typesugar' declares macros at '@typesugar/macros' but loading it failed". The macros of a package that names another one for them are now looked up from that package. They were looked up from the project, which can't see the other one there. Where the project has another version of it, the wrong one loaded.
- 46cb2c3: Fix output that stayed out of date after a change in another file (PEP-069).
  - The bundler plugins, the editor and the disk cache expand a file again when one of its imports leads to another file: a new `x.ts` beside `x/index.ts`, another `paths` target, another copy of a package whose promises it used. The disk cache starts empty after the upgrade.
  - All of them, and `typesugar watch`, expand a file again when a type it can reach changes: behind a re-export, in a global declaration or a module augmentation, in a workspace package, or in another version of an installed one. Until now a contract check that had been proven unnecessary could stay out.
  - The disk cache also serves a file that is asked for before the files it imports.
  - `typesugar watch` emits a file again when a `@refinement`, `@widens`, `@decidable` or `@pure` tag it relied on changes, also in a file it imports indirectly.
  - `typesugar watch` reports calls that a new or changed `requires:` in another file breaks.
  - `typesugar watch` no longer emits every caller after an edit inside a function's body, only those that use a promise from that file.
  - Declaration files of the project (`src/*.d.ts`) count as dependencies.

- 5e8f935: `typesugar build`, `typesugar watch` and ts-patch: names that a macro writes now work in CommonJS output. An imported or exported instance that `summon`, `implicit()` or `===` uses stayed a bare name (`eqPoint.equals(...)`), a ReferenceError when the program ran, and `exports` lacked the companion of an exported derived type (`Point.Eq`). In every module format, generated code can now also use what its own `namespace` exports.
- 84396d3: `typesugar init` adds its plugin to your bundler config's own `plugins`, not to the first array of that name in the file, and also finds configs that a function returns or a variable holds. It finds every config file name the bundler does, so it no longer writes a second config beside a `vite.config.mts` or over your `build.js`. If a package fails to install, it stops with an error and configures nothing. It installs every package its example imports (`@typesugar/std`, no longer `@typesugar/derive` and `@typesugar/reflect`), which pnpm needs, and recognises `bun.lock`.
- 07bae76: The import that JSX compiles to (`React`, or the root of your `jsxFactory`, `jsxFragmentFactory` or `@jsx` pragma) is kept when a macro removed every other use of it.
- 3ca6158: A `const` whose value is a labeled block (`export const r = let: {…} yield: {…}`) has its type in other files, whichever file is expanded first. A bundler starts at the entry, so a file that used such a value from an import failed with "Could not infer type constructor". From the second build on, `strict: true` with the disk cache reported syntax errors in every file with a labeled block in an expression; it no longer does.
- 7baf1dc: An error in a declaration whose value is a labeled block (`const names: string[] = seq: { … }`), or in `if (…) return seq: { … }`, is reported where it is. With a block of more than one line it was reported below: `check --strict` and the bundler plugins' `strict` put it on the next statement and called a `// @ts-expect-error` above it unused, and `check` and `build` put an unknown name in the type annotation there.
- fbebeac: `check`, `build` and `watch` expand the macros in the source of a workspace package that the project imports (a folder linked into `node_modules`, whose `exports` name a `.ts` file). TypeScript checks that source with the project, but its macros weren't expanded, so `--strict` reported correct code there, and a labeled block used as a value was a syntax error with or without it.

  What a macro reports in such a package is now part of the project's result, and `build` fails on its errors. Declarations that rest on it, also those of `emitDeclarations` and `withTypesugar`, now have the type that the macro makes instead of `any`. The method syntax of an `@opaque` type in a linked package works: the function behind a method is imported from a module that the file loads already or from an entry of the package, and it is an error when neither exports it. `resolveLayer` finds the layers of a linked package, and an `import "typesugar/required"` there covers the files that load it, in the bundler plugins too. The plugins' `strict` option checks such source as they expand it. `strict: "incremental"` left it out before, so it can now report type errors there.

- ff6697f: Files a macro reads are dependencies of the file that calls it. Editing a file read by `includeStr`, `includeBytes`, `includeJson`, `includeText` or comptime's `fs.readFileSync` now re-expands the call. This works in the transform cache (including the disk cache), the bundler plugin's watch list, `typesugar watch` and the editor (once the file is saved), and also when a missing file is created. Before, the old contents stayed until the calling file itself changed. Macro authors record a read with the new `ctx.addDependency(absolutePath)`.
- ed512e9: The bundler plugins, the Node loader and the editor resolve modules as TypeScript does for your `moduleResolution`: `./x.mjs` finds `x.mts`, a package's `exports` conditions apply, a source file wins over output emitted next to it, and importing a stylesheet or an image no longer stops the build. An import that only a bundler resolves, such as `./user` for `./user.ts` under `nodenext`, is found too. With `strict: true`, an import that ends in `.ts` is now an error (TS5097), as with `tsc`: set `allowImportingTsExtensions` in your tsconfig, or write `.js`.
- 3a72f2b: In a project without `strictNullChecks`, a method call on a variable that starts as `null` or `undefined` (`let worker = null; worker.postMessage(m)`) is no longer an error. typesugar took the variable to be `null` for good and said the call would fail at run time.
- 5a81048: An incremental check no longer reads and hashes a file that macros read once per source that uses it. It checks the file's size and times, and reads it again only when they changed.

  In the editor, a script that a macro read now counts as changed when its unsaved text changes too, not only once it is saved. In webpack and Rspack, a file that a macro looked for and didn't find is watched as a missing dependency.

- 9410050: Pipelines in one process share the parsed `.d.ts` files of TypeScript's library and `@types` packages, so a second project, or a second transform in a test run, starts faster.
- d058060: In a project that installs only `typesugar`, with a package manager that hides its dependencies (pnpm without hoisting, Yarn Plug'n'Play), typesugar now finds the macros of `@typesugar/std`. A file that uses `let:` without its import gets the warning that names it, and `typesugar doctor` checks the registered macros instead of skipping that check. The check also says when `@typesugar/macros` doesn't load.
- 890c909: A comprehension stored in a `const` can be bound in another comprehension and given callbacks (PEP-066). `got << all`, where `all` is itself a `let:` or `par:` comprehension, no longer fails with "Could not infer type constructor" and TS1214. `typesugar check` and `build` no longer report an implicit `any` (TS7031, TS7006) on the parameters of a callback passed to one, such as `all.then(({ a }) => a + 1)`; they check the callback in the expanded code, where the parameters have types.
- 90ae0bb: The bundler plugins' `strict` check now covers the files of your project that only an import reaches. When `tsconfig.json` listed the entry alone, `strict: true` checked the imported files without expanding their macros, so correct code failed the build, and `strict: "incremental"` didn't report their errors at all. An error that `strict: "incremental"` missed this way can now fail your build.

  `strict: "incremental"` also sees an edit to an imported `.d.ts` or JSON file, and a file that is deleted or created. Until now, creating a file after importing it left a false "Cannot find module" error. When the import goes through `paths`, a rebuild in watch mode or from the disk cache now sees such a file too, also without `strict`.

- 9053698: A macro's JSDoc tag now runs where it was silently ignored:
  - beside a decorator that is a macro: `/** @derive(Eq) */` above `@invariant(...)`
  - on a function with a contract block (`requires:` or `ensures:`): `@tailrec`, `@pure`, `@effect`, `@compiled`, `@cfgAttr` and `@extension`

  Look for such tags before you upgrade: one that did nothing until now takes effect. `/** @cfgAttr("debug") */` above `@derive(Eq)` removes the class from a build without `debug`, for example. A tag of a macro that the declaration also has as a decorator stays documentation (`@codec` still allows only one).

  `@tailrec` works on a function with `requires:`, as a decorator too: the condition is checked in each step of the loop. With `ensures:` it is an error, because that block is checked after each recursive call returns.

  `@cfgAttr` removes what other macros make of the declaration, such as the instances of its `@derive`. They stayed in the output.

  A function inside the body of `@testCases` has the check of its `requires:` in each test. Only the first test had it.

- 2329b8f: The files `typesugar init` and `typesugar create` write, and the bundled agent guide and skill, show one form of each feature: JSDoc tags for attribute macros, the `match` chain, and `seq:`/`par:` blocks.
- 8c8a3b6: `testCases(test, [[…], […]])` and `laws(instance, lawGenerator, options)` are call forms of `@testCases` and `@laws` that plain `tsc` accepts. They register the tests themselves, so they also run without the transformer. `tsc` checks each case against the test function's parameters, and the instance and `eq` against the law generator's.

  A call that would test nothing is an error: no cases, a hole in the list, no laws, or no `describe` and `it`. The transformer also reports `testCases(cases)` and `laws(lawGenerator)`, which leave out what to test. A `testCases` test that returns `false`, a generator or a function fails.

- 23e2753: `typesugar check`, `build` and `watch`, the bundler plugin's `strict` check and `emitDeclarations()` know where the
  `tsconfig.json` is, as `tsc` does. A package that imports itself by name gets the errors `tsc` reports when the
  tsconfig is outside the package's folder; typesugar reported none. A wrong compiler option is reported at its line in
  the tsconfig. A tsconfig that isn't valid JSON gets every syntax error, not the first, each with its file and line.
  An error that has no file is printed as `error TS…: …`, with its code.

  `emitDeclarations()` finds `types` from the tsconfig's folder, not the current one. For a `composite` project without
  a `rootDir`, it lays out the files as `tsc` does, starting at the tsconfig's folder.

  `typesugar build` and `emitDeclarations()` leave the `.tsbuildinfo` of an `incremental` project alone. They replaced it
  with an empty one, so the next `tsc` checked everything again.

- d1efc98: `typesugar watch` reports in every rebuild what `typesugar check` would.
  - An error or a warning of a macro stays in the report, and in the count of `Found N errors`, until it is fixed. It used to be printed only by the rebuild that expanded its file, so the next one could say `Found 0 errors`.
  - A file is expanded again when a file it imports, directly or not, may have fixed its error, or changed a type that a check there found nothing wrong with.
  - With `noEmit` or `emitDeclarationOnly`, macro errors are reported. The macros didn't run before.
  - With `noEmitOnError`, nothing is written while a rebuild reports an error, a macro's error included. The first rebuild without errors writes the output. An error that only the expansion resolves, or that a `// @ts-expect-error` accepts, no longer stops it.
  - With `incremental` or `composite`, the first rebuild of a new `watch` expands every file, so it doesn't miss errors that an earlier process reported.

- Updated dependencies [212dc86]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [1bac2a0]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [60feef5]
- Updated dependencies [cbf9846]
- Updated dependencies [8637346]
- Updated dependencies [efab3ab]
- Updated dependencies [e256d1b]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [0376a39]
- Updated dependencies [6aab7a2]
- Updated dependencies [a2919d8]
- Updated dependencies [ec95ba9]
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [f22cee9]
- Updated dependencies [d79ab1c]
- Updated dependencies [c31f745]
- Updated dependencies [8392a4d]
- Updated dependencies [5b7624b]
- Updated dependencies [f558a03]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [95f305d]
- Updated dependencies [fbebeac]
- Updated dependencies [652f376]
- Updated dependencies [ff6697f]
- Updated dependencies [786af6e]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [c79e079]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [832ce5c]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [1734476]
- Updated dependencies [2d8a801]
- Updated dependencies [0286567]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [890c909]
- Updated dependencies [9053698]
- Updated dependencies [8c8a3b6]
- Updated dependencies [23e2753]
- Updated dependencies [bccf1db]
- Updated dependencies [ac73e75]
  - @typesugar/macros@0.5.0
  - @typesugar/transformer-core@0.5.0
  - @typesugar/core@0.5.0
  - @typesugar/lsp-common@0.3.0

## 0.4.0

### Minor Changes

- 9d33acf: `typesugar check`, `build` and `watch` accept `--check=expanded` (PEP-060 item 3 W1, opt-in): type-check the expanded
  program instead of the source as written, with no diagnostic suppression rule, and report each error where it was
  written. An error only in macro-generated code is reported at the macro call, with the expanded code as related
  information; an error a macro's own error caused is not repeated; `@ts-expect-error` and `@ts-ignore` apply as written;
  `--verbose` lists every error not reported, with the reason. `--strict` and `--strict=incremental` are now aliases of
  it, and `build --emit-expanded <dir>` writes the expanded text of every source file. The default check is unchanged.
  `--strict` errors in generated code used to be reported in the expanded code; they are now at the macro call.

  `build` on a project whose tsconfig sets `noEmit` now expands and checks the project as `check` does; it used to run no
  macros and report only the source's own errors. With `noEmitOnError`, `build --check=expanded` writes nothing while it
  reports an error and writes the JS once it reports none.

- bb98960: `import "typesugar/required";` makes a file fail to bundle or load if the transformer didn't process it. The transformer removes the import; the module has types and no JavaScript, so a bundler or Node that meets it can't resolve it and names the file (at run time, if the bundler leaves `typesugar` external). `@typesugar/core/required` is the same guard for a project without the umbrella package.

  The builds, the bundler plugins, the Node loader and the editor warn (TS9705) about a file that uses typesugar, has no guard, and loads no other guarded source file of the project. Set `requiredGuard: "off"` in `typesugar.config.ts` to turn the warning off. A ts-patched `tsc` prints the warning without changing its exit code. `typesugar init` and the project templates write the guard.

### Patch Changes

- Updated dependencies [9d33acf]
- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/transformer-core@0.4.0
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0
  - @typesugar/lsp-common@0.2.1

## 0.3.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- 1818b10: `typesugar check` and `build` accept two measurement-only environment variables for PEP-060 item 3 W0:
  `TYPESUGAR_DIAGNOSTIC_SETS=<file>` writes the unexpanded and expanded programs' diagnostics (before and after the
  suppression rules) as JSON, and `TYPESUGAR_MEASURE_SKIP_SOURCE_CHECK=1` skips the unexpanded program's semantic check
  and checks all of the expanded program. Without them nothing changes.
- b722c99: Exhaustiveness: patterns nested across objects and extractors now count. `Ok(v)`, `Err({ kind: "parse" })` and `Err({ kind: "range", value })` cover `Result<T, { kind: "parse" } | { kind: "range"; value: number }>`, and `{ kind: "slot", value: Some(v) }` with `{ kind: "slot", value: None }` covers the `slot` variant, in both `match()` and `match: switch`, instead of reporting TS9226. A pattern that binds an optional field, or tests more than the variant, still covers nothing. Nested object patterns count only under `strictNullChecks`, and a value that may be a primitive (a branded or generic intersection, `{}`, a weak type) is never covered by an object pattern. A function with an object pattern's fields now matches it, in both forms. In `match: switch`, a nested object pattern (`Err({ kind })`, `{ a: { b } }`, an array element `[{ a }]`) now matches only an object, as in `match()`, instead of binding a primitive's fields or destructuring `null`, so a case like `{ items: [{ a }] }` no longer covers its variant on its own (TS9226). A field the type guarantees is an object, always set, is still just destructured; an extractor's payload is tested even then. A field counts as possibly missing when its type admits `undefined` (including `unknown` and `any`) unless it is a parameter property or initialized, when it has no initializer and nothing checks it is assigned (a `declare`, static or quoted-name class field, any class field without `strictPropertyInitialization`, a namespace or module `let`, anything in a file that isn't type-checked), or when it has a setter and no getter. `transformCode` accepts `compilerOptions` to override its defaults. A value typed by an interface is trusted on the interface's declaration.
- 56218cb: `@opaque` and `@adt` method sugar is now found from the value's type, resolved through the checker to the declaration that made it opaque (PEP-060 D2). Two packages that each declare an `@opaque Option` no longer collide, an alias or renamed import of an opaque type rewrites, a file that never imports the type name rewrites, and the output no longer depends on which file is transformed first.

  Companion functions are imported by a specifier that module resolution confirms, never one guessed from the file path: the consumer's own import of the declaring file, a relative path for a project source (a user's `packages/app/src/opt.ts` was imported as the nonexistent `@typesugar/app/opt`), or the subpath another package's `exports` map resolves to it. Types declared in dotted namespaces (`namespace A.B`) are indexed again, and an `@opaque` declaration that ends up unindexed is reported as a warning. A published `.d.ts` bundled into one file with an `export { ... }` list (rollup-plugin-dts) now gets its companions and constructors, renamed exports included, and a renamed constructor import (`import { Some as Just }`) is erased. An `@adt` null variant (`Empty` in `@adt { Empty: null }`) imported into another file, by a value, renamed or type-only import, is erased to `null` there; it used to stay a bare `Empty`. If building the index throws, the partial result is not cached and the next lookup retries.

  **Breaking:** the name-keyed type-rewrite registry is removed from `@typesugar/core`: `registerTypeRewrite`, `getTypeRewrite`, `findTypeRewrite`, `getTypeRewriteBySymbol`, `hasTypeRewrite`, `getAllTypeRewrites`, `getTypeRewritesByModule`, `clearTypeRewrites` and `typeRewriteEntryCoversFile`. Use `getTypeRewriteForType(program, type)` / `getTypeRewriteForSymbol(program, symbol)` to look a rewrite up, and `registerTypeRewriteProvider(provider)` to derive rewrites for your own declarations. `TypeRewriteEntry.declarationFile` is now required. `@typesugar/macros` replaces `registerOpaqueInterface` with `deriveOpaqueInterfaceRewrite`, adds `deriveAdtTypeRewrite`, and removes `resolveSourceModule` (an entry's `sourceModule` from a project source is now the declaring file's path, resolved per consumer). `@typesugar/core` adds `getModuleExportSymbols` and `hasTypeRewriteProviders`. `@typesugar/transformer-core` removes `discoverOpaqueTypesFromImports`, `resetDtsDiscovery`, `DtsFileAccess` and `registerProgramOpaqueTypes`; call `ensureTypeRewriteProviders()` before consulting the index outside the transformer.

- fbd2c2e: PEP-068: a library can declare its lazy `pipe` steps with `defineLazyPipe` (from `@typesugar/fusion/macros`), and typesugar compiles each `pipe` call into one loop with the library's semantics (`"remeda"` implemented). A declaration's package now comes from its `package.json` name (outside `node_modules`), not from a `packages/<name>` path segment, so a monorepo's `packages/core` is no longer taken for `@typesugar/core`. `fused()` recognises `lazy()` through the checker (renamed and namespace imports fuse; a local function called `lazy` does not). `take(n)`/`drop(n)` count like `slice` compiled or not (`take(NaN)` takes nothing, `take(2.5)` takes 2). New in `@typesugar/core`: `packageNameOfFile`, `declaredExportOf`. A package's own files importing it by its own name (Node's self-reference, or a tsconfig `paths` entry onto its source) now load its macros as project code, without approval.
- 11bee67: **Breaking:** syntax activation and operator, method and do-notation dispatch identify a typeclass by its declaration, not its name (PEP-060 item 13, wave 2). A marker's `@syntax-operators`/`@syntax-methods <TC>` tag is resolved in the marker module, so the module must declare, import or re-export the typeclass; a tag that resolves to nothing activates nothing and the importing file gets a warning. Migration: add `export type { TC } from "<where TC is declared>"` to the marker module (std's and fp's markers do). The typeclass index no longer merges two typeclasses that share a name (`TypeclassOpInfo.conflictedOps` is gone), and `OperatorCandidate`/`MethodCandidate` carry `typeclass: TypeclassRef`. `ResolutionScope`'s activation methods take a `TypeclassRef`. `registerSyntaxMarkerFallback` entries and the typeclass index's built-in seeds name a typeclass as `{ module, name }`, and `findSyntaxMarkerSpecifiers` takes one for operators and methods; these apply only to the declaration of that module and name, and only where the checker can't resolve the marker import (the playground). `let:`/`par:` use instances of std's `FlatMap`/`ParCombine` and `match` uses std's `Destructure`: an instance of a different typeclass with the same name (one declared in your own module) no longer serves them, while a renamed import of std's does. `resolveDoNotationInstance` takes the typeclass (`STD_FLATMAP`, `STD_PAR_COMBINE`). std now declares `Default` and `TypeGuard` as typeclasses, for their markers to re-export. The identity helpers (`TypeclassRef`, `sameTypeclassRef`, `TypeclassRefSet`, `followTypeclassSymbol`, `typeclassModuleOf`) moved to `@typesugar/core`; macros re-exports them. A marker's tag name is looked up in the module's exports before its scope, and a name that means only a default-lib global (lib.dom's `Range`) activates nothing, with the warning. A tag on an `export … from` statement still activates in source but warns, because `.d.ts` bundlers drop comments on export statements (put it on an exported `const`). A typeclass's module is read from package.json through the host the program was created with (`registerProgramHost`, called by the transformer), cached per program, and from the `node_modules/<package>` path where there is no file system. `sameTypeclassRef` compares a `{ module, name }` reference with a declaration's module, as `isSameTypeclass` does, and treats one package's ESM and CommonJS declaration files (`index.d.ts`, `index.d.cts`) of a typeclass as the same typeclass. std's do-notation fallback table (`resolveStdDoFallback`, which now takes the macro context) is consulted only for a marker import the checker can't resolve, like the syntax marker fallback.
- b91b946: `typesugar run`/`build` keep each file's module format (ESM or CommonJS) in the program they type-check, so an ESM file's package imports resolve with ESM conditions under `node16`/`nodenext`. Before, `@opaque` method sugar in such a file could import companions like `map` from a package entry that doesn't export them.
- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
- Updated dependencies [b91b946]
  - @typesugar/core@0.3.0
  - @typesugar/macros@0.3.0
  - @typesugar/transformer-core@0.3.0
  - @typesugar/lsp-common@0.2.0

## 0.2.0

### Minor Changes

- 86e239b: `typesugar build` emits `.d.ts` files from the expanded program. TypeScript
  computes declarations with the checker, and `build` used to hand it the
  unexpanded source, so an exported function returning a fluent `match()` was
  declared `: any` and pattern-bound names were undeclared. Now every file is
  expanded first and the declarations describe the expanded code
  (`area(shape: Shape): number`), importing nothing from typesugar. The program
  the macros run against is built with declaration emit off, so it reports no
  declaration errors about unexpanded types; `noEmitOnError` is decided on the
  diagnostics `build` reports.

  New flags: `typesugar build --emitDeclarationOnly` (only `.d.ts`, for projects
  whose JavaScript comes from a bundler) and `--declarationDir <dir>`. The same
  step is available as an API: `emitDeclarations({ project, declarationDir })`
  from `@typesugar/transformer`.

- b676bbc: New: `node --import typesugar/register` (also `@typesugar/transformer/register`), Node module hooks that run TypeScript through typesugar's macro expansion, for scripts, tsx, `node --test`, tape and benchmarks run from source.
  - Each `.ts`/`.mts`/`.cts`/`.tsx` module outside `node_modules` is expanded with the nearest `tsconfig.json`. A module the expansion does not change goes to the rest of the loader chain untouched (Node's type stripping, or tsx), so a project with no macros runs exactly as before. A changed module is compiled to JavaScript for the running Node (no downlevelling; class-field semantics follow the tsconfig `target`) with an inline source map. A macro error fails the import.
  - Works alone on Node 22.18+ / 23.6+ and with tsx registered before or after it, since it reads sources from disk rather than from the next loader. Also via `NODE_OPTIONS` (or pnpm's `node-options`).
  - The resolve hook maps a missing relative `./x.js` imported from TypeScript to `./x.ts` (`.mjs`/`.cjs`/`.jsx` likewise), as TypeScript and tsx do.
  - Uses `module.registerHooks()` where available (Node 22.15+ / 23.5+, covers `require()`), else `module.register()` (Node 20.6+, `import` only).
  - The hook module imports only Node builtins; TypeScript and the pipeline load on the first TypeScript module.
  - `@typesugar/transformer`: `transpileExpanded()` takes a `module` option, and `TransformationPipeline` has `getCompilerOptions()`.

  See docs/getting-started/environments/node.md.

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

- 855eb1f: PEP-053 Wave 3: one specialization pipeline. The legacy transformer's private
  clone of the specialization pass (~700 lines) is deleted in favor of the
  shared implementation in `@typesugar/transformer-core`, now exported from its
  package index. Production paths (ts-patch, unplugin, CLI, LSP) and the
  playground run the same code.

  Unification deltas (all in the direction of correctness): hoisted
  specializations of generic functions no longer carry parameter type
  annotations that reference stripped type parameters; void-returning functions
  no longer emit a spurious `[TS9602] no return statement` skip warning; inlined
  derived-instance calls strip comment trivia in both pipelines (previously
  legacy-only).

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

- 4b78011: `typesugar init` gains a non-interactive mode: `--yes` (accept every default),
  `--persona <end-user|app-developer|extension-author>`. Without a TTY and
  without `--yes`, `init` and `create` now fail immediately with an actionable
  message instead of hanging forever on a prompt nobody can answer — which is
  what happened in CI, and to any AI assistant trying to set typesugar up.
- 076e677: PEP-058 Wave 6: `typesugar init` and `typesugar create` now scaffold AI-assistant
  context into your project — an `AGENTS.md` (read natively by Cursor, Copilot,
  Codex and Zed), a `CLAUDE.md` pointer, and a Claude Code skill. The content
  ships inside the package, is marker-delimited, and re-running `init` refreshes
  only that block, leaving everything you wrote around it untouched. New `--ai` /
  `--no-ai` flags.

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

- 2d2ff92: `typesugar check` and `build` type-check the expansion of a fluent `match()` chain too, as they do a
  comprehension's, a `match:` switch's and an `ensures:` block's. A chain's pattern names are
  undeclared as written (the MacroCallChain rule hides that), so `.case({ kind: "circle", r
}).then(r.toUpperCase())` on a number `r` passed plain `check`, built, and threw "r.toUpperCase is
  not a function" at run time; only `--strict` reported it. Plain `check` and `build` now report
  TS2339 at the line you wrote. Only what lies inside the chain is reported. A file with such a chain
  costs one expanded check of that file (std's showcase: 0.63 s / 299 MB to 0.82 s / 359 MB).
- a80b382: `typesugar check` (and the `emitDeclarations()` API) no longer report an assignment between an
  `@opaque` type and its underlying representation: `const o: Option<number> = numberOrNull` with
  `Option` from `@typesugar/fp`, the same value passed as an argument, and a same-file
  `/** @opaque A | undefined */` type. Both filter the source's diagnostics before expanding anything,
  and the TypeRewriteAssignment rule matches against the `@opaque` types the expansion registers, so
  it hid nothing there; `build` and the editor, which filter later, did. The program's `@opaque`
  types (its own sources' and those of the `.d.ts` files they import) are now registered before the
  filter runs.
- b98f015: `typesugar build`, `check`, `watch` and `expand` run the expression-position comprehension
  rewrite the pipeline runs (`const f = (id) =>` then `let: { ... } yield: ...`, `return let: ...`,
  `export default let: ...`): `build` emitted broken JavaScript for them
  (`export const f = (id) => let, { user }; ...`) and `check` reported the broken parse. Diagnostics
  in a rewritten file are reported at the lines as written.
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
- 2f43c28: A transform that runs out of stack ("Transform failed: RangeError: Maximum call stack size
  exceeded") now says why and what to do: an expression nests too deeply, in practice a chain of
  thousands of typeclass operators on objects (`a + a + ... + a`, each rewritten level rebuilt
  around its left operand); split it into intermediate consts. A 200-term chain transforms fine.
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

- 3ae83a6: The values `@derive(Destructure)` declares (the constructor functions `Point`, `Circle` and their
  instances) can be imported, called and re-exported by name before expansion. Checked as written,
  the source reported `export { Circle } from "./shapes"` and `import { Circle }` as TS2305,
  `Point(1, 2)` as TS2693 and `Circle(2)` in the deriving file as TS2304, so `emitDeclarations` (tsup's
  `withTypesugar`) wrote nothing for an index file that re-exports them. A derive macro can now say
  which names it declares (`generatedNames`), and the `DerivedDeclarationReference` suppression rule
  accepts exactly those. `typesugar build` keeps those names in the JavaScript's imports and
  re-exports, which TypeScript dropped as type-only.
- 4504b87: `@derive(Destructure)` works in a program that imports no typesugar package (a library whose source
  only uses the built-in `@derive` tag). Its derive macro comes with `@typesugar/std`, whose macros were
  loaded only when some file imported a typesugar package, so it was "Unknown derive: 'Destructure'".
  They are now loaded for every program, as the other built-in derives are.
- d8d3736: Docs: the recommended build paths are a bundler plugin (`unplugin-typesugar`, or
  `withTypesugar()` from `typesugar/tsup`), `typesugar build` in place of `tsc`, and
  `node --import typesugar/register` for running files. ts-patch is documented as an
  alternative for a plain `tsc`, not as a required step. The transformer README and
  the AI-assistant context `typesugar init` installs (`ai/AGENTS.md`, the typesugar
  skill) say so; the transformer-core README no longer calls the transformer a
  ts-patch plugin.
- abb063e: `typesugar doctor` checks ts-patch, its `prepare` script and the tsconfig `transform` plugin only
  for a project that compiles through a patched `tsc` (ts-patch installed, or the transform plugin with
  a `tsc`/`tspc` script). A project that builds with `typesugar build` or runs under `node --import
typesugar/register` failed them unless `unplugin-typesugar` was a direct dependency; they are now
  skipped there.
- ce9fd6d: `typesugar doctor` checks TypeScript against the supported range (`>=5.9.0 <7.0.0`): it fails on TypeScript 7 and warns below 5.9, reads the installed version before the declared one, and suggests `typescript@6` instead of `typescript@latest` (which installs TypeScript 7).
- f415cc2: Two emit-time checks that degraded silently when the type checker threw now
  print a one-line `[typesugar]` warning: the check that keeps a re-export of a
  value `@derive` creates (a failure could drop `export { Vec } from "./vec"`
  from the output without a word), and the read of a file's exports for the
  `@opaque` declaration annotations.
- 80b45c7: `typesugar expand --ast` prints the expanded syntax tree instead of crashing with "Converting
  circular structure to JSON". Each node has its `kind`, its real `kindName` (`VariableStatement`,
  not the `FirstStatement` range marker), its own primitive fields and its syntactic children;
  macro warnings go to stderr.
- 3da95a9: An error TypeScript finds in macro-generated code is reported at the nearest code of yours around
  it instead of being dropped. The editor dropped every such error (a position with no source
  mapping), and plain `typesugar check`/`build` did too, so an unannotated `@impl` instance with a
  missing or misspelled member (TS1360 at the `satisfies` the expansion adds) built cleanly and
  threw at run time; `check --strict` reported it at a line of the expanded code. All of them now
  report it at the instance's initializer. `check` and `build` also type-check the expansion of
  every `@impl` instance (as they already did for comprehensions and `match()` chains), since an
  unannotated instance meets its typeclass only there.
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

- bb1720e: An import whose every use was inlined is not emitted. `mkP.make(1)` on an imported `@impl`
  instance is inlined to `({ x: 1 })`, but the JavaScript kept `import { mkP } from "./ord.js"`
  (TypeScript decides import elision from the source as written), loading the module for nothing. A
  binding the expansion no longer references is now dropped from its import, and a declaration left
  with none is not emitted, as TypeScript does for an import used only as a type. A binding still
  used (a call that wasn't inlined, a value use, a re-export), the declaration's other bindings and
  side-effect imports stay; nothing changes under `verbatimModuleSyntax` or `emitDecoratorMetadata`.
- 9dcc681: An exported declaration initialized by an inlined instance call keeps the type the source gives it
  in the `.d.ts`. The declarations are emitted from the expansion, where `mapArr.map([1, 2], f)` is
  the method's body: `export const r` was declared `number[]`, though the source's `r` is `unknown`
  (the typeclass member's return type), so the declarations changed with whether a call was inlined.
  As for `@opaque` types, such a declaration (a const, a class property, `export default`, or a
  function or method whose body has an inlined call) is now annotated with the source's type, unless
  that is `any`. A type that can't be written
  at the declaration (a class local to the function, or a class expression's own `typeof Cls`) is not
  written there: that declaration keeps the type the expansion infers.
- 3ae83a6: `typesugar build`, watch and ts-patch keep the imports the expanded code references: TypeScript
  dropped `import { Point }` when the source used `Point` only as a type, so the emitted
  `Point.Eq.equals(...)` (or an instance imported by name and used only through `summon`) was a
  ReferenceError at run time.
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

- 34bdce1: The `typesugar create library` template's `tsup.config.ts` says when its bundled
  declarations stop being enough: instances, derives and `Destructure` extractors
  work for consumers through tsup's one-`.d.ts`-per-entry output, but a library
  that ships `@opaque` types needs per-module declarations and JavaScript, because
  consumers find an opaque type's companions as `export`ed functions in the
  `.d.ts` module that declares it.
- 6322cde: `typesugar create library` builds with `withTypesugar()` from `typesugar/tsup`, so `dts: true`
  emits declarations from the expanded program (the derived companions included), and its Vitest
  config adds the typesugar plugin so the tests run expanded code. The template's source uses the
  current syntax (`/** @typeclass */`, `/** @impl ... */`, `= implicit()`; `@instance` on a `const`
  is an error), its `typecheck` script is `typesugar check`, and it depends on `typesugar` 0.2.
- f905fba: A macro error reported by the Node loader (`node --import typesugar/register`) or a bundler plugin
  reads `file:line:col: [typesugar] [TS9209] ...`, not `[typesugar] [typesugar] [TS9209] ...`.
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

- 6f70351: `@opaque` annotations are kept as written in every position, and expanded code is checked against
  the runtime view of opaque types (`opaqueTypesAsUnderlying`: `Option<number>` is `number | null`).
  Annotation stripping covered only a variable or parameter default initialized by an erased
  constructor of a same-project type, so `function fo(o: Option<number>)` called as `fo(Some(2))`
  (now `fo(2)`) and `const a: Option<number> = Some(3)` with fp's `Option` failed `strictOutput`, and
  the declarations emitted from the expanded program lost the opaque type where it did strip.
  `strictOutput` and `typesugar build --strict` serve every file in that view.
- 111b43d: Declarations keep an `@opaque` type the source infers. They come from the expanded program, where
  the type is erased, so `export const a = Some(3)` was declared `declare const a = 3;` and `function
mk(n: number) { return n > 0 ? Some(n) : None; }` returned `number | null` (`typesugar build` and
  tsup's `withTypesugar({ dts: true })` alike). An exported declaration whose inferred type involves an
  `@opaque` type now gets that type, from the source as written, as an annotation on the copy the
  declarations are emitted from (`a: Option<number>`; `import("@typesugar/fp").Option<number>` where
  the file doesn't import the type by name). Variables, functions, `export default` and the public
  members of exported classes; the JavaScript is unchanged.
- dade880: An `@opaque` type declared in one file of a project is erased in every other file whichever is
  transformed first. Its rewrite used to be registered only when the declaring file was transformed,
  so `typesugar expand use.ts`, the language service or a bundler that reached the consumer first left
  `a.map(f)` a method call on what is really `A | null`. Every `@opaque` interface of the program is now
  registered before the first file is transformed (where the macro would run: the tag starts a line and
  the file imports typesugar). The companion functions are imported the way the consumer imports the
  declaring file (`./opt.js`), or by a relative path, not by the declaring file's absolute `.ts` path.
- 4f6ad83: PEP-034: Unified SFINAE registration and shared IDE infrastructure
  - Unified all SFINAE rule registration into `registerAllSfinaeRules()` to prevent drift between IDE paths
  - New `@typesugar/lsp-common` package with shared position mapping, AST helpers, and macro code actions
  - Added `getApplicableRefactors` and `getCompletionEntryDetails` to the TS plugin language service
  - Diagnostic parity test suite exercising all 6 SFINAE rules
  - Zed extension workspace detection (only starts LSP for typesugar projects)

- b6a5211: PEP-047: Remove the `@typesugar/preprocessor` package

  The lexical preprocessor is gone. HKT type-syntax (`F<A>` → `Kind<F, A>`) is now
  handled solely by the AST-based rewriter in `@typesugar/transformer`
  (`rewriteHKTTypeReferences`), which the type-checker path already used.
  - **`@typesugar/playground`** (breaking): the `preprocess` / `preprocessOnly` /
    `preprocessCode` exports were removed. Use `transform()` — macro expansion runs
    the HKT rewrite internally.
  - **`@typesugar/transformer`**: CLI build/run/preprocess now call the AST
    rewriter; `RawSourceMap` is imported from `@typesugar/core`.
  - **`@typesugar/eslint-plugin`**: the processor uses the AST rewriter instead of
    the preprocessor.
  - **`@typesugar/lsp-server`, `unplugin-typesugar`**: dropped the unused
    `@typesugar/preprocessor` dependency.
  - **Behavior drop:** the preprocessor's `Kind<TypeF, A>` → concrete `Type<A>`
    resolution is removed (it was unused on the `.ts` path); `Kind<…>` relies on
    the `Kind` type's own instantiation, as the type-checker path already did.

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

- e274769: PEP-052 Wave 8: unified the two pipelines' JSDoc/decorator macro dispatch —
  `@typesugar/transformer` now delegates to `@typesugar/transformer-core`'s
  shared implementation instead of keeping its own ~875-line copy.
  - FIXED: `@typesugar/transformer-core` silently ignored `@deriving`/`@derive`
    JSDoc tags ("unknown JSDoc macro tag" warning) and silently no-op'd real
    `@derive(...)` decorators — PEP-032 deleted the standalone `derive`
    attribute macro, and neither of transformer-core's dispatchers had the
    special case routing it to the real derive registry instead. Both fixed.
    `@adt` is now recognized as a JSDoc tag too (it was missing from the tag
    map entirely).
  - FIXED (transformer-core only, found while porting): `expandDeriveDecorator`
    was missing the `TS9101`/`TS9103`/`TS9104` diagnostic checks (non-derivable
    field types, union without discriminant, empty types) and source-map
    preservation for derive-generated statements that `@typesugar/transformer`
    already had. `extractTypeInfo` was missing a method/accessor skip check,
    so it could incorrectly count a class's methods as derivable data fields.
    Both ported into the shared implementation.
  - REMOVED: `@typesugar/transformer`'s private copies of the JSDoc tag map,
    dispatcher, decorator parsing/sorting, and derive-expansion logic — all
    now delegate to `@typesugar/transformer-core`.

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

- 33fee99: PEP-060 D5: the tsserver plugin is typesugar's single editor engine for 1.0.
  - **`typesugar-vscode`**: the extension no longer starts `@typesugar/lsp-server`, so
    completions, hover, diagnostics, definitions, rename and code actions are no longer served
    twice. Language features come only from the bundled tsserver plugin. "Expand Macro at Cursor"
    and "Show Transformed Source" stay; they now ask the plugin through custom tsserver requests,
    and both are also in the editor context menu. `typesugar.comptimeInEditor` reaches the plugin
    through the TypeScript extension's `configurePlugin` (trusted workspaces only). Removed:
    CodeLens, the LSP's macro semantic tokens (and their token types and colours), the status bar
    item, the `refreshManifest` / `generateManifest` / `addDerive` commands, the
    `enableCodeLens` / `enableInlayHints` / `enableDiagnostics` / `manifestPath` settings, the
    manifest activation event, and eight unused modules. `generateManifest` ran
    `typesugar build --manifest`, a flag that doesn't exist.
  - **`@typesugar/transformer`** (language-service plugin): answers the custom tsserver requests
    `_typesugar.expandMacro` and `_typesugar.showTransformed`; adds macro-expansion inlay hints
    and maps TypeScript's own inlay hints back to source positions; takes `comptimeInEditor` from
    the editor (`configurePlugin`) but ignores it when it comes from the repository's
    `tsconfig.json`; loads at most once per project (a `tsconfig.json` entry plus the VS Code
    extension's global plugin no longer double-transform); maps positions for TypeScript's own
    refactors, which crashed on transformed files; and no longer offers "Expand …" / "Add
    @derive(...)" refactors that did nothing.
  - **`@typesugar/lsp-server`**: removed from the repository. The published 0.1.1 stays on npm and
    stays installable, but gets no further releases; use the TypeScript plugin.

- 56e1acf: Editor position fixes in the TypeScript plugin, for files whose macros expand:
  - Go-to-definition (and go-to-implementation) lands on the right line after a `@derive` or other
    expansion that adds lines above the target. tsserver converts the result to line/column with
    the language service's `toLineColumnOffset`, which read the expanded code; the plugin now
    converts on the source text.
  - TypeScript's quick fixes are offered in expanded files, with their edits on the source text.
    The error's span is mapped into the expanded code, and a fix that would edit generated code is
    not offered. "Fix all" (combined code fixes) is mapped the same way.
  - TypeScript's own inlay hints are shown when the requested span starts or ends in a comment
    (as a whole-file request always does): the span is mapped as a range.
  - Rename, find-references and document highlights no longer return locations in generated code.
    A `@derive` companion's references to the type were mapped onto the `@derive` tag, so renaming
    the type would have edited "@de" of the comment five times. A location is kept only when it is
    the same text in the source.
  - A file the transform leaves unchanged maps positions by identity.

  `@typesugar/lsp-common` adds `mapSourceSpanToOriginal` (a span that must be the user's own text)
  and `mapTextSpanToTransformed` (a request span mapped as a range). Position-to-line lookups in
  the `@typesugar/transformer-core` position mapper are now a binary search.

- 8587de8: The source map of an expanded file now maps every token after a template literal with
  substitutions (`` `#${n}` ``) or a regular expression containing a quote or backtick. The map
  generator found the output's tokens with a bare scanner, which read the `}` that ends a
  substitution as a brace and the next backtick as the start of a new template, so the rest of the
  file had no mappings: in the editor, diagnostics after such a template were dropped and
  go-to-definition, references and rename lost every position after it. It now collects the
  output's tokens by parsing it.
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

- a266074: Which macro packages run is decided by where they are. A macro package reached by a relative
  import (or `export … from`) whose real path is not inside a `node_modules` directory is project
  code — a vendored directory, a workspace sibling imported by path, a nested project, a
  package's own `../src` — and loads with no approval and no warning, whatever its `package.json`
  calls itself. Anyone who can write files into the repository can already edit the configs every
  build runs (SECURITY.md, "What typesugar trusts"). A package inside `node_modules` is a
  dependency and keeps the approval gate: `@typesugar/*` (and `typesugar`) are trusted, anything
  else needs `security.allowedMacroPackages`. Its name is what Node resolution gives from the
  importing file; a relative path into `node_modules` counts as a bare import of the package its
  path names (not the name its `package.json` claims). Files inside `node_modules` are never
  scanned, so a dependency's own imports load nothing. Project code is loaded by real path, never
  under the name it claims, so it cannot stand in for the real package of that name.
  `typesugar approve-macros` now runs exactly the build's discovery (new `scanMacroPackages`), so
  it lists what the build would refuse, and `export … from` re-exports are scanned like imports.
- 8acbcc4: A macro imported by a relative path to its own package is expanded: `packages/mapper/examples/
showcase.ts` imports `transformInto` from `"../src/index.js"`, and the macro loader only looked
  at bare specifiers, so `@typesugar/mapper`'s macros were never loaded and the call ran its
  runtime stub ("transformInto() was called at runtime"). A relative import now loads the macro
  entry of the package it lands in (the nearest `package.json` above the imported file) when that
  package declares `typesugar.macros`. A load failure is a warning, except in a file inside that
  package (its own build).
- e365b8d: The doc comments of sql's `Read`/`Write`/`Codec` derive macros, and the `macro-plugin` template's
  `@example`, began a line with `@derive(...)` on a `const`, which is a real JSDoc tag there: it was
  ignored before, and is now error TS9102. They name the derive in code text (or a fenced example)
  instead.
- e064ef7: std's showcase compiles and runs again, and every `packages/*/examples/*.ts` is now run with
  `typesugar run` in the test suite (the ones still broken are listed, with why). Fixes on the way:
  - `match()` treats an object type with a literal-typed property as a one-variant discriminated
    union: `const c: Shape = { kind: "circle", radius: 5 }` (narrowed to the circle variant) is
    covered by its `.case({ kind: "circle", radius })` arm instead of TS9226 "not enumerable".
  - std's root exports the array `groupBy` under its own name (as well as `arrayGroupBy`), so
    `import { groupBy } from "@typesugar/std"; xs.groupBy(f)` resolves.
  - An imported value whose apparent type carries a `declare global` stub (std's `LT`, a number,
    has `clamp` through `interface Number`) is no longer offered as an extension namespace:
    importing `LT` next to `clamp` made `(150).clamp(0, 100)` ambiguous.
  - `typesugar run` bundles for the Node it runs on (top-level await works) and gives bundled
    CommonJS modules a `require` for Node builtins ("Dynamic require of 'path' is not supported").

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

- 652d1c6: The TypeScript plugin now loads when `tsconfig.json` names it as documented
  (`{ "name": "@typesugar/transformer/language-service" }`). tsserver requires the plugin module to
  be the factory function, and the package's CommonJS entry exported `{ default }`, so tsserver
  skipped it with "did not expose a proper factory function". Editors that load the plugin from
  `tsconfig.json` (Neovim, Zed, Sublime, Helix and Emacs through typescript-language-server or
  vtsls) got no typesugar support. The VS Code extension was not affected: it loads the plugin
  through `@typesugar/ts-plugin`, which unwraps `default`.
- bf451af: The bundler plugins' TypeScript-to-JavaScript step no longer passes the project's
  `compilerOptions.plugins` to TypeScript. With ts-patch installed, TypeScript applies each
  `{ "transform": ... }` entry in `transpileModule` too, so a tsconfig that lists
  `@typesugar/transformer` for `tspc` had its already expanded code expanded again: a
  `/** @typeclass */` interface got its companion twice, and esbuild/tsup failed with "Multiple
  exports with the same name".
- 0464551: A ts-patched `tsc -p packages/app` run from the repository root reads `packages/app`'s
  `typesugar.config.*`: the ts-patch entry now searches for the config from the tsconfig's
  directory, as the CLI, the editor and the bundler plugins do, instead of from the current
  directory. The search still walks up to the repository root.
- 8b6ed1a: `withTypesugar()` for tsup (`unplugin-typesugar/tsup`, also `typesugar/tsup`):
  wraps a tsup config, adds typesugar's esbuild plugin, and makes `dts: true`
  work on macro code. tsup's own `dts` step type-checks the unexpanded source,
  so a fluent `match()` with binding patterns failed it with TS2304. The helper
  emits the declarations from the expanded program into `.tsup/typesugar-dts/`
  and points tsup's `dts` step at them, so tsup still bundles and names them
  (`index.d.ts`, `index.d.cts`). In watch mode they are re-emitted after each
  rebuild. `emitDeclarations()` now also returns `declarationsBySource`.
- 2f89b77: Security: a vendored macro package's macros entry is its own file. Imported by a relative
  path, a vendored package resolved `${name}/macros` by name from its package.json, and
  without an `exports` map Node found the npm copy of the same name in the project's
  `node_modules`, which then ran unapproved (and `approve-macros` listed nothing). The entry
  is now resolved through the package's own `exports` map or as a path in its directory; an
  entry whose real path is outside the package is refused with a warning, and a bare entry
  naming another package (`"macros": "@typesugar/macros"`) is a dependency that keeps the
  approval gate.
- 858a07a: `typesugar watch`'s "Found N errors" summary counts the errors it printed. It used to be
  TypeScript's count, which includes the diagnostics the suppression rules hide and none of the
  macro errors (a project with a statement-position comprehension printed two errors and said
  "Found 18 errors"). Diagnostics in a file with an expression-position comprehension are reported
  at the positions as written, as `check` and `build` report them, also after an edit on a
  case-insensitive file system, and the comprehension preprocessor's own errors (TS9223) are
  reported in watch too.
- 5214c09: `typesugar watch` runs the expanded type check `check` and `build` run: the expansion of a
  comprehension, `match:` case, `ensures:` block or fluent `match()` chain whose bound names the
  suppression filter hid is type-checked on every rebuild, so `user.nme` in a comprehension is
  reported (TS2551) instead of "Found 0 errors". It reuses the watch program's SourceFiles and
  the expansion each file was last emitted with.
- Updated dependencies [e92220f]
- Updated dependencies [f086b8b]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [4d4ce68]
- Updated dependencies [9bcb9d8]
- Updated dependencies [0e0fe90]
- Updated dependencies [f8dcade]
- Updated dependencies [3400d8c]
- Updated dependencies [fae35e9]
- Updated dependencies [f3c8949]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [a7158b3]
- Updated dependencies [c5ebf64]
- Updated dependencies [ec2188f]
- Updated dependencies [2ec1797]
- Updated dependencies [d79d995]
- Updated dependencies [81f31db]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [16bf668]
- Updated dependencies [01a547c]
- Updated dependencies [34850dc]
- Updated dependencies [291dc90]
- Updated dependencies [5f9af12]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [d8d3736]
- Updated dependencies [7d84596]
- Updated dependencies [592d66b]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [711454d]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
- Updated dependencies [80d05b4]
- Updated dependencies [413f98f]
- Updated dependencies [bec2d2b]
- Updated dependencies [fbf4ef1]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [75f1968]
- Updated dependencies [e016c8d]
- Updated dependencies [c9a1e3e]
- Updated dependencies [624d80a]
- Updated dependencies [810c4d8]
- Updated dependencies [e0ba26b]
- Updated dependencies [9dcc681]
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [977888e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [283fe78]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [0411491]
- Updated dependencies [f4ffc81]
- Updated dependencies [0780883]
- Updated dependencies [b893cb6]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [2376483]
- Updated dependencies [05dbbcb]
- Updated dependencies [ef7164e]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [8d5b6e3]
- Updated dependencies [cb87742]
- Updated dependencies [0e5a1de]
- Updated dependencies [38a89d0]
- Updated dependencies [ef5be91]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [89c895b]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [e274769]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [855eb1f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [2fb4b62]
- Updated dependencies [c352805]
- Updated dependencies [56e1acf]
- Updated dependencies [4b8ef70]
- Updated dependencies [93ea406]
- Updated dependencies [e0694af]
- Updated dependencies [3e05585]
- Updated dependencies [95b6631]
- Updated dependencies [f471698]
- Updated dependencies [5da6803]
- Updated dependencies [331ff21]
- Updated dependencies [51a72ca]
- Updated dependencies [616d213]
- Updated dependencies [dca9c00]
- Updated dependencies [e064ef7]
- Updated dependencies [cf7c08b]
- Updated dependencies [d7b3911]
- Updated dependencies [e40c7e3]
- Updated dependencies [2f1744b]
- Updated dependencies [0c9202a]
- Updated dependencies [5cc34d9]
- Updated dependencies [8204470]
- Updated dependencies [c1e797e]
- Updated dependencies [6edd688]
- Updated dependencies [615d4c1]
  - @typesugar/core@0.2.0
  - @typesugar/macros@0.2.0
  - @typesugar/transformer-core@0.2.0
  - @typesugar/lsp-common@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/transformer-core@0.1.1
  - @typesugar/preprocessor@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/transformer-core@0.1.1-rc.0
  - @typesugar/preprocessor@0.1.1-rc.0
