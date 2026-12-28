# @typesugar/std

## 0.6.0

### Minor Changes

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

- 38e448b: `@typesugar/std` no longer declares its functions as methods of the built-in types. With an import of `isEven`, `(4).isEven()` works as before in `typesugar check`, `build`, `run`, the bundler plugins and the editor. Without the import, it is TypeScript's error TS2339. TypeScript accepted it until now, and it threw when it ran. In a program that uses std, the error names the import to add. The editor's quick fix adds it, and so does `typesugar fix` in a file that already imports from typesugar. The editor completes such a method once its function is imported.

  **With a ts-patched `tsc`**, which checks the source before typesugar runs, add the declarations to the tsconfig: `"types": ["@typesugar/std/globals"]`. Where the import is missing, the call is then an error (TS9062) that says what to import.

  A project that relied on std's declaration for a method that it adds to the prototype itself now declares that method itself.

### Patch Changes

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

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- f34af40: Without `strictNullChecks`, `match()` and `match: switch` no longer report a missing case (TS9226) when object patterns on a field cover every variant, as in `case { op: "is", value: { text } }:`. The patterns keep their tests: for a field that is `null` at run time, `match()` throws `MatchError` and a `match: switch` takes no case.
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

- 8e7c413: `@typesugar/std/globals`, the declarations for a ts-patched `tsc`, now has the methods of `Range` too: `(1).to(3).toArray()` was an error there (TS2339). With these declarations, an object literal is no longer accepted as a `Range`: make one with `to`, `until` and `step`.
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
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [832779e]
- Updated dependencies [660dbac]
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
- Updated dependencies [51a402e]
- Updated dependencies [3ec1d3f]
- Updated dependencies [ed0eab2]
- Updated dependencies [8017aff]
- Updated dependencies [8dd3279]
- Updated dependencies [b560516]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [ba35b8b]
- Updated dependencies [25c9044]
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
- Updated dependencies [ba35b8b]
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
  - @typesugar/type-system@0.4.0
  - @typesugar/typeclass@0.5.0

## 0.5.0

### Minor Changes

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

- 4d317ae: `match(x).case(FOO)` warns when `FOO` is a `const` that holds one known value (TS9231). A name in a pattern of a chain binds the value, so the
  arm matched everything instead of comparing with the constant. The warning has a fix to review: a guard, `.case(v).if(v === FOO)`, or the value
  itself where the type lists it (`"admin" | "user"`). It isn't reported when the value's type can't equal the constant, or when the arm's own
  guard reads the name. What the arm does is unchanged.

  A template literal with no `${…}` is a literal pattern, compared as the string it is, in a chain and inside a pattern of a `match: switch`.
  Both reported an unsupported pattern.

- c27d39e: `case { role: ADMIN }:` in a `match: switch` warns when `ADMIN` is a `const` that holds one known value (TS9231), as `.case({ role: ADMIN })`
  does in a chain. Inside a pattern the name binds the value, so the case matched every role. The warning has a fix to review: a guard,
  `case { role: v } && v === ADMIN:`, or the value itself where the type lists it. `case ADMIN:` compares with the constant, as before.
- 79b923d: Any labeled-block macro can return a value (PEP-066 Wave 1). Define `expandExpression` instead of `expand` and the label works as a `const`/`let` initializer, after `return`, as an arrow body and after `export default`, as `let:` and `par:` already did: `const r = sum: { a; b; }`. Renamed labels now work in those positions too.

  Fixes: `later(() => let: { ... } yield: f(x), 1000)` no longer loses the argument `1000`; a comprehension on a second declarator (`const a = f(), r = let: { ... }`), or on several, works; so does one in the arrow a `yield:` returns; `c ? () => par : { a: 1 }` is left alone; TS9223 also covers `yield: <expr>`; TS9223 no longer fires on `yield:` in a comment, string, property or nested function, and no longer suggests `return:`, which never parses.

  For macro authors: `LabeledBlockMacro.expand` is optional, so code that calls it must check for it. Removed from `@typesugar/std/macros`: `findValueSlot` and `emitComprehensionResult`, which macros no longer need.

- dcba9d5: Labels are imported names (PEP-066 Wave 0). A label such as `let:` or `requires:` means a macro only in a file that imports it, and a named import can rename it: `import { let as doLet } from "@typesugar/std/syntax/do"`, then `doLet: { ... }`. Side-effect imports of a syntax module work as before and bring in all its labels. A renamed label works in statement position only for now. Two packages may offer the same label; importing both under one name is an error in that file (TS9227).

  For macro authors: a label macro must declare `syntaxModule`, and that module must export each label under its own name. Removed from `@typesugar/core`: `getLabeledBlock`, `getAttributeByTriggerLabel`, `activateLabelSyntax`, `isLabelSyntaxActivated`, and the `labels` tier of the syntax-marker fallback.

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

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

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

- 708df1f: `Eq` and `Hash` instances for collections: `eqSet`, `eqMap` and `eqRecord`, with `hashSet`, `hashMap` and `hashRecord`
  to match. Insertion order doesn't count, and the contents are compared by the instances you pass.
- d9e3ab6: These std functions return something else, or throw, where the old result was wrong:
  - **Strings.** `words` and the case converters keep letters of every script: `titleCase("élan vital")` is
    `"Élan Vital"`, not `"Lan Vital"`. `isPalindrome` reads them too. `truncate` and `ellipsis` never exceed the length.
    `stripSuffix(s, "")` returns `s`. `toNumber("")` is undefined. `mask` no longer throws on a short string. `isUuid`
    accepts versions 6 to 8. `removeSurrounding` needs both ends without overlap. `squeeze` also joins repeated newlines.
    `fromBase64` keeps a leading U+FEFF.
  - **Rounding.** `roundTo`, `ceilTo`, `floorTo` and `truncTo` round the number as printed: `ceilTo(1.1, 2)` is 1.1, not
    1.11, and `roundTo(1.005, 2)` is 1.01. `toCompact(999999)` is `"1.0M"`, and `toFileSize` moves to the next unit in the
    same way. `toDuration(-90000)` is `"-1m 30s"`.
  - **Integers.** `isOdd` is false for `NaN` and fractions. `isqrt`, `isPerfectSquare`, `lcm`, `fromInteger` and
    `integralNumber.mod` are exact near `Number.MAX_SAFE_INTEGER`. `saturatingAdd` and `saturatingSub` hold at both ends.
    `factorial`, `fibonacci` and `divisors` throw for a non-integer, `toWords` beyond `Number.MAX_SAFE_INTEGER`, and
    `pow` for a fractional exponent.
  - **Ranges.** With a fractional step, `toArray`, `size`, `contains` and `last` agree, and `(0).until(1).step(0.1)` has 10
    elements, not 11. `ordRange` sorts a `NaN` bound last.
  - **Arrays and sets.** `take`, `drop`, `dropRight` and `splitAt` treat a negative count as 0. `transpose` keeps
    `undefined` cells. `eqArray` compares a hole as `undefined`. `powerSet` throws above 24 elements.
  - **Objects.** `deepMerge`, `defaults`, `pick`, `setPath`, `diff`, `props` and `mapToObject` store a `"__proto__"` key as
    data; it used to replace the result's prototype. `deepEqual` accepts a prototype-less record as a plain object, and
    tells apart errors and URLs, which were all equal. `deepFreeze` reaches objects inside a frozen one. `size` and
    `isEmpty` count the entries of a `Map` or `Set`. `deepFreeze` skips typed arrays, and `MatchError` prints a value
    that has no prototype and can't be serialised; both threw.
  - **Dates.** `eachDay` no longer loses a day where a clock change skips midnight. `formatRelative` says `1 hour ago`. An
    invalid date formats as `"Invalid Date"`, also from `formatISO`, which threw; `isWeekday` is false for it, and `ordDate`
    sorts it last. `showDate` and `debugDate` no longer throw for one. The start and end of a
    period are right in the years 0 to 99.
  - **Promises.** `delay` and `timeout` with `Infinity` wait; they used to fire after 1 ms. `mapConcurrent` throws for a
    concurrency below 1 and starts nothing after a rejection. `retry` throws for a negative count. `lazy`, `memo` and
    `once` try again after a failure. An error made from a thrown value that isn't an `Error` has that value as its
    `cause`.
  - **`FlatMap` and `ParCombine` for arrays** call back with the element alone, as the types say. `Array.prototype.map`
    also passed the index, so `flatMapArray.map(xs, parseInt)` was wrong.

  Types: `readonly` arrays have the array methods, so a class that `implements ReadonlyArray` must have them too.
  `average`, `median` and `product` need an array of numbers, `unzip` an array of pairs, `intercalate` and `transpose` an
  array of arrays, and `zipObject` an array of keys. Narrow a union of array types, such as
  `string[] | number[]`, before calling `unzip` or `zipObject`.

- 8c915c3: The typeclass functions `minBy`, `maxBy` and `product` are now `minByWith`, `maxByWith` and `productWith`. Their old
  names belong to the array methods, so `xs.minBy((x) => x.price)` works with `import { minBy } from "@typesugar/std"`.

  The members of `MapExt` have the names of the methods: `MapExt.mapMapValues` for `MapExt.mapValues`,
  `MapExt.mergeMap` for `MapExt.merge`, and so on. `NumberExt.isFinite` and `isNaN` are `isFiniteNum` and `isNaN_`, and
  `DateExt.isBetween` and `clamp` are `isBetweenDates` and `clampDate`.

  Every method that std declares on a built-in type can now be imported by its name. 144 of them, such as `take`,
  `titleCase`, `toInt` and `getOrDefault`, passed `tsc` and then threw "is not a function".

- 8144ed6: `===` and `!==` between two values of the type `Uint8Array` now compare their bytes, in a file that imports
  `@typesugar/std/syntax/eq/ops` and something from `@typesugar/std`. They compared references before, because std had no
  instance for the type. The result of `new Uint8Array(n)` has the narrower type `Uint8Array<ArrayBuffer>`, and still
  compares by reference; call `eqUint8Array.equals(a, b)`, or declare the variable as `Uint8Array`.

  The instances are `eqUint8Array` and `hashUint8Array`, so `@derive(Eq)` accepts a `Uint8Array` field.

### Patch Changes

- 910025f: An `await` or a `yield` in a part of a `let:` or `par:` block that runs in a callback is now an error at the keyword, which says what to write instead. It used to compile to code that doesn't parse: `y << await load(x)` after the first bind became `flatMap((x) => (await load(x)).map(…))`. Over promises, bind the promise (`y << load(x)`); otherwise, await before the block. An `await` outside the callbacks, such as in the first bind of `let:` or the binds of `par:` over promises or arrays, works as before.
- 7d789bb: Macros now ask for what TypeScript's public checker API doesn't tell (is this an unresolved type, is this property computed as readonly, what are a mapped type's keys) through functions in `@typesugar/core`. Output is unchanged.
- c31f745: What a decorator means is decided by the file's imports. One that a file declares, or imports from its own project or from another package, is left as written when it has the name of a typesugar macro, such as `@opaque`, `@derive` or `@invariant`: it was taken for typesugar's by its name, removed, and often reported as an error. `@derive` can be renamed on import (`import { derive as d } from "typesugar"`), as other macros can. Functions of a project named `resolveLayer` and `layerMake` are no longer taken for typesugar's either.

  For macro authors: `form: "decorator"` on an attribute macro says that it has no JSDoc tag. `deriveNamesOf` moved from `@typesugar/macros` to `@typesugar/core`, and takes the type checker first.

- f19f2bb: A `match: switch` case can have elements after an array's rest: `case { xs: [first, ...middle, last] }:` compiled to a syntax error, and `[...before, "stop"]` tested the wrong element. The array needs enough elements for all of them. The rest is a name or `_` (or `...[]` at the end, for an exact length); a rest that tests, such as `...[7]`, and a second rest are errors.

  A case can bind any name, and its body can use any name from outside the switch. `_ext` (from a hand-written extractor) and names such as `_m` or `_excl_kind` clashed with variables in the generated code, which threw or returned the wrong value. A guard can declare a name spelled like the value of the switch.

  A property key can be quoted (`case { "content-type": "json", ...rest }:`), which compiled to a syntax error or read another property. A rest leaves out every property the pattern names, `y` in `{ y: _, ...rest }` included, as in the fluent form. With a `case null:` or `case undefined:` that the value's type doesn't show (no `strictNullChecks`, or `xs[0]`), the object cases before it no longer throw.

- 8083918: `match(value).case(…)` tests patterns it used to accept without testing, so some matches now take a different, correct arm:
  - A regex inside another pattern (`{ name: /^a/ }`, `[/^a/]`, `Some(/^a/)`) matched any value. In `.or()` it matched any
    value, or was skipped when another alternative was a literal.
  - `[...init, last]` read its elements from the start of the array. `[a, ...[b, c]]` left `b` and `c` unbound, and
    `[a, b, ...[]]` didn't check the length.
  - A hand-written `Destructure` extractor with several arguments (`Email("admin", d)`) didn't test them. With one argument it
    read the result before testing it, which could throw. Inside another pattern or in `.or()` it wasn't called at all.

  These are now errors: a rest that can't be matched (`[...a, ...b]`, `[a, ...Array(b)]`, `{ a, ...{ b } }`), an unsupported
  pattern in `.or()` or `.as()`, and a literal, regex or extractor in `.as()`, which was ignored.

  In `match: switch`, an unsupported part of a pattern (`case { a: 1 + 2 }`, `case { a, ...{ b } }`) is an error that names it. The first
  stopped the whole file with "Unhandled SyntaxKind"; the second compiled to invalid JavaScript.

  Other fixes:
  - The last arm can bind a name that the matched expression or an earlier arm uses. `match(find(x)).case(None).then("none").case(Some(x)).then(x)`
    threw a `ReferenceError`. So did a variable named like the generated code's own (`_ext`, or `_o` in a match on `o`).
  - When a tuple is matched with `[...init, last]`, `last` has the type of its last element. A tuple inside another pattern
    still gives `last` the type of any element.
  - In watch mode, `match` reports a variant added in another file. It kept using the types of the first build.
  - A union with no property that names each variant (`{ type: "down" | "up" } | { type: "click" }`, or two variants with the
    same tag) needs no `.else()` when the arms cover every member, and TS9226 names the tags that no arm covers. This holds
    for `match: switch` too.
  - A variant that is a function (`(() => void) & { kind: "a" }`) reaches its arm. It went to `.else()` or threw `MatchError`.
  - An arm that binds a field of type `T | undefined` matches when the field was never set. It threw, or the value took the
    last arm.
  - A `null` or `undefined` arm is reached when the type doesn't show the null: without `strictNullChecks`, or for `xs[0]`.
    The value threw, or took the last arm before it.
  - A tag or field name that isn't an identifier (`"x-k"`) works in an object pattern.
  - A union whose variants have two tags needs no `.else()` when the arms cover either one. Two rests at different levels of a
    pattern (`{ n: { k: 1, ...inner }, ...outer }`) no longer declare the same name twice.
  - `{ kind: null }` no longer counts as covering `null` itself.

- 2ce1845: Three extension functions that returned wrong values:
  - `words("MAX_RETRY")` gives `["MAX", "RETRY"]`. It used to split the first word into letters, so
    `camelCase("MAX_RETRY")` gave `"mAXRetry"`. All the case converters are affected.
  - `deepMerge` replaces a `Date`, a `Map` or a class instance with the new value. It used to merge them as plain objects,
    which turned a `Date` into `{}`. A plain object still merges with the fields already there.
  - `setPath` copies an array on the path as an array. It used to turn it into an object.

- 890c909: A comprehension stored in a `const` can be bound in another comprehension and given callbacks (PEP-066). `got << all`, where `all` is itself a `let:` or `par:` comprehension, no longer fails with "Could not infer type constructor" and TS1214. `typesugar check` and `build` no longer report an implicit `any` (TS7031, TS7006) on the parameters of a callback passed to one, such as `all.then(({ a }) => a + 1)`; they check the callback in the expanded code, where the parameters have types.
- Updated dependencies [212dc86]
- Updated dependencies [38e7db0]
- Updated dependencies [a5e2ce7]
- Updated dependencies [1bac2a0]
- Updated dependencies [7a13f4a]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [cbf9846]
- Updated dependencies [efab3ab]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [208aedf]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [0376a39]
- Updated dependencies [6aab7a2]
- Updated dependencies [a2919d8]
- Updated dependencies [4c79686]
- Updated dependencies [b52438e]
- Updated dependencies [d4200c6]
- Updated dependencies [4809b5a]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [37a72c3]
- Updated dependencies [96ae2ca]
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
- Updated dependencies [2d8a801]
- Updated dependencies [0286567]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [890c909]
- Updated dependencies [9053698]
- Updated dependencies [8c8a3b6]
- Updated dependencies [bccf1db]
- Updated dependencies [ac73e75]
  - @typesugar/macros@0.5.0
  - @typesugar/core@0.5.0
  - @typesugar/type-system@0.3.0
  - @typesugar/typeclass@0.4.0

## 0.4.0

### Minor Changes

- 7d016b3: **Breaking:** an `@impl`/`@instance` tag's typeclass is the declaration its name resolves to at the instance, never the name it spells (PEP-060 item 13, wave 3). A tag whose typeclass is not a type in scope there is skipped with a warning (and the `@impl` macro generates no `Type.TC` companion for it); a `: TC<T>` annotation or `derived<TC<T>>()` whose `TC` resolves to nothing is not an instance either (TypeScript already reports the unknown type). Migration: import (or `import type`) the typeclass the tag names; a library whose tag type would otherwise be used only in the tag (declaration emit drops such an import) writes it by module, `@impl import("@typesugar/std").Destructure<…>`. A `@derive` companion's generated tag does the same when the derive's file imports the typeclass (`/** @impl import("@typesugar/std").Eq<Point> */`), so a library's `.d.ts` built with this release keeps its companions as instances; rebuild a library's declarations to pick it up. In a host that can't resolve modules (the playground), an import from an unresolved package names `(package, name)`. `resolveTypeclassNameAt` takes an optional program for `import("…")` names, `ScannedInstance` gains `typeclassModule`, and `ScannerCheckerFailure` a `kind`. Module specifiers are resolved through the host the program was created with (`resolveModuleInProgram`), not `ts.sys`.

  **Breaking:** `@typesugar/std` declares `Show` (`show(a)`, a method) with primitive instances, `makeShow`, `showArray` and a `@typesugar/std/syntax/show` marker. `@typesugar/fp` re-exports std's `Show`, `Semigroup` and `Monoid` instead of declaring its own, so `Monoid.empty` is a method: write `empty: () => x` in instances and call `M.empty()`. fp's primitive `Show` instances, `showArray`, `makeShow`, `semigroupString`/`monoidString` are std's, and `semigroupSum`/`monoidSum` are std's `semigroupNumber`/`monoidNumber`. fp's `SumWriterMonoid` is std's `monoidNumber` too. fp's alternatives (`semigroupProduct`, `monoidProduct`, `ProductWriterMonoid`, `semigroupAll`/`monoidAll`, `semigroupAny`/`monoidAny`) are checked with `satisfies` instead of annotated, so they are dictionaries to pass explicitly, not instances that would make `summon<Monoid<number>>()` ambiguous. `typesugar`'s `Show` type is std's. `@typesugar/macros`' primitive dictionaries (`showNumber`, `eqNumber`, …) and fusion's `LazyPipeline` dictionaries are no longer `@impl` instances (their tags named typeclasses those packages don't declare); std's instances serve those types.

### Patch Changes

- 1a0ade0: Macro output type-checks where the source does, and keeps the source's errors (PEP-060 item 3). A compiled `pipe`
  (`defineLazyPipe`) declares each callback with the type its step gives it, calls steps run whole data-first, and emits
  labels only where they are used; it leaves a call as written when a step can't type a callback, a step has type
  arguments, or a callback's type names a type declared inside another callback. `fused()` types a `reduce` accumulator,
  passes a callback only the arguments it declares, and calls a callback that declares `this` without one. A
  `match: switch` whose cases cover the type writes its last case as `default:` when TypeScript can narrow it, so a
  function that returns from every case no longer reports TS2366.
- bb98960: `import "typesugar/required";` makes a file fail to bundle or load if the transformer didn't process it. The transformer removes the import; the module has types and no JavaScript, so a bundler or Node that meets it can't resolve it and names the file (at run time, if the bundler leaves `typesugar` external). `@typesugar/core/required` is the same guard for a project without the umbrella package.

  The builds, the bundler plugins, the Node loader and the editor warn (TS9705) about a file that uses typesugar, has no guard, and loads no other guarded source file of the project. Set `requiredGuard: "off"` in `typesugar.config.ts` to turn the warning off. A ts-patched `tsc` prints the warning without changing its exit code. `typesugar init` and the project templates write the guard.

- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/core@0.4.0
  - @typesugar/macros@0.4.0
  - @typesugar/type-system@0.2.1
  - @typesugar/typeclass@0.3.1

## 0.3.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.
- 11bee67: **Breaking:** syntax activation and operator, method and do-notation dispatch identify a typeclass by its declaration, not its name (PEP-060 item 13, wave 2). A marker's `@syntax-operators`/`@syntax-methods <TC>` tag is resolved in the marker module, so the module must declare, import or re-export the typeclass; a tag that resolves to nothing activates nothing and the importing file gets a warning. Migration: add `export type { TC } from "<where TC is declared>"` to the marker module (std's and fp's markers do). The typeclass index no longer merges two typeclasses that share a name (`TypeclassOpInfo.conflictedOps` is gone), and `OperatorCandidate`/`MethodCandidate` carry `typeclass: TypeclassRef`. `ResolutionScope`'s activation methods take a `TypeclassRef`. `registerSyntaxMarkerFallback` entries and the typeclass index's built-in seeds name a typeclass as `{ module, name }`, and `findSyntaxMarkerSpecifiers` takes one for operators and methods; these apply only to the declaration of that module and name, and only where the checker can't resolve the marker import (the playground). `let:`/`par:` use instances of std's `FlatMap`/`ParCombine` and `match` uses std's `Destructure`: an instance of a different typeclass with the same name (one declared in your own module) no longer serves them, while a renamed import of std's does. `resolveDoNotationInstance` takes the typeclass (`STD_FLATMAP`, `STD_PAR_COMBINE`). std now declares `Default` and `TypeGuard` as typeclasses, for their markers to re-export. The identity helpers (`TypeclassRef`, `sameTypeclassRef`, `TypeclassRefSet`, `followTypeclassSymbol`, `typeclassModuleOf`) moved to `@typesugar/core`; macros re-exports them. A marker's tag name is looked up in the module's exports before its scope, and a name that means only a default-lib global (lib.dom's `Range`) activates nothing, with the warning. A tag on an `export … from` statement still activates in source but warns, because `.d.ts` bundlers drop comments on export statements (put it on an exported `const`). A typeclass's module is read from package.json through the host the program was created with (`registerProgramHost`, called by the transformer), cached per program, and from the `node_modules/<package>` path where there is no file system. `sameTypeclassRef` compares a `{ module, name }` reference with a declaration's module, as `isSameTypeclass` does, and treats one package's ESM and CommonJS declaration files (`index.d.ts`, `index.d.cts`) of a typeclass as the same typeclass. std's do-notation fallback table (`resolveStdDoFallback`, which now takes the macro context) is consulted only for a marker import the checker can't resolve, like the syntax marker fallback.

### Patch Changes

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

- b722c99: Exhaustiveness: patterns nested across objects and extractors now count. `Ok(v)`, `Err({ kind: "parse" })` and `Err({ kind: "range", value })` cover `Result<T, { kind: "parse" } | { kind: "range"; value: number }>`, and `{ kind: "slot", value: Some(v) }` with `{ kind: "slot", value: None }` covers the `slot` variant, in both `match()` and `match: switch`, instead of reporting TS9226. A pattern that binds an optional field, or tests more than the variant, still covers nothing. Nested object patterns count only under `strictNullChecks`, and a value that may be a primitive (a branded or generic intersection, `{}`, a weak type) is never covered by an object pattern. A function with an object pattern's fields now matches it, in both forms. In `match: switch`, a nested object pattern (`Err({ kind })`, `{ a: { b } }`, an array element `[{ a }]`) now matches only an object, as in `match()`, instead of binding a primitive's fields or destructuring `null`, so a case like `{ items: [{ a }] }` no longer covers its variant on its own (TS9226). A field the type guarantees is an object, always set, is still just destructured; an extractor's payload is tested even then. A field counts as possibly missing when its type admits `undefined` (including `unknown` and `any`) unless it is a parameter property or initialized, when it has no initializer and nothing checks it is assigned (a `declare`, static or quoted-name class field, any class field without `strictPropertyInitialization`, a namespace or module `let`, anything in a file that isn't type-checked), or when it has a setter and no getter. `transformCode` accepts `compilerOptions` to override its defaults. A value typed by an interface is trusted on the interface's declaration.
- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [4226c9b]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [914eeb4]
- Updated dependencies [7b0d998]
- Updated dependencies [12e2681]
- Updated dependencies [11bee67]
- Updated dependencies [b2d8aa4]
  - @typesugar/core@0.3.0
  - @typesugar/macros@0.3.0
  - @typesugar/type-system@0.2.0
  - @typesugar/typeclass@0.3.0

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

- 2ec1797: `@derive(Destructure)` gives your own types extractor patterns. On a product
  interface (or object type alias) it generates a constructor function named
  after the type, `Point(x, y)`, and a `Destructure` instance binding the fields
  in declaration order (`@destructure always -> x, y`). On a discriminated union
  it generates one per variant, named after the variant's interface or, for an
  inline variant, its tag in PascalCase (`{ kind: "circle"; r }` → `Circle(r)`),
  testing the discriminant. So `case Point(x, y)`, `.case(Circle(r))` and
  `Point(1, 2)` all work, in the same file and from other files, and a library's
  `.d.ts` declares the functions and instances for its consumers.

  Patterns compile to field reads and discriminant checks and never reference the
  generated function or instance, so a bundler drops them when only patterns use
  them. Ambiguous cases are compile errors: several candidate discriminants, a tag
  that makes no name or a duplicate one, `extends` clauses, a name some value
  (or global) already has, a class.

  `@derive` now emits derive-generated function declarations before the rest of
  a declaration's derive output, so `@derive(Eq, Destructure)` can merge the
  function `Point` with the companion namespace `Point` (TypeScript requires the
  function first).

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

- 95602ac: The built-in extractors are `Destructure` instances owned by the packages that
  own the types. `@typesugar/fp` ships `destructureSome`/`destructureNone`,
  `destructureLeft`/`destructureRight`, `destructureCons`/`destructureNil` and
  (new) `destructureValid`/`destructureInvalid` next to Option, Either, List and
  Validated, each with a `@destructure` descriptor, so `match(o).case(Some(v))`
  compiles to the same inlined test and binding as before (pinned in tests).

  **Breaking:** `match.ts` no longer special-cases these names. An extractor
  follows the constructor's symbol: a `Some`/`Left`/`Ok`/... that is not fp's
  needs its own instance. The `_tag`-based fallback (used when the scrutinee's
  type had a `_tag` property) and the `Ok`/`Err` extractors for
  `{ ok: true; value }` results are gone: declare instances with
  `@destructure _tag = "Some" -> value` / `@destructure ok = true -> value`, or
  use object patterns. Exhaustiveness for key tests is now general: `has k`
  extractors cover a union when every member has a required `k`.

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

- c3ad41c: **Breaking:** `Range`'s step size field is now `stride` (`{ start, end, stride, inclusive }`).
  While it was `step`, it hid the `step` extension method from the type checker, so
  `(0).to(10).step(2)` failed with TS2349 ("This expression is not callable"). The method keeps its
  name: `(0).to(10).step(2).toArray()` now type-checks. Code that read `r.step` reads `r.stride`.

  `@typesugar/fp`'s `Eq`, `Ord` and `Ordering` are now `@typesugar/std`'s types, re-exported, rather
  than a copy with the same members, and fp depends on `@typesugar/std`. fp's `PartialOrd`,
  `LT`/`EQ`/`GT` and combinators are unchanged.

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

- a070a0c: Every reader of a `@derive` / `@deriving` JSDoc tag uses one parser, `deriveTagNames` (exported
  from `@typesugar/core`), so they agree with the derive macro on what a type derives. Method syntax
  matched the typeclass name anywhere in the tag's comment: with `@derive(Eq)` and a description
  line that mentioned "Show", `p.show()` became `Point.Show.show(p)`, a companion that never
  exists. The TS2339 suppression rule took every word of the comment as a derive name, the
  auto-derive check and std's `Destructure` planner had the same kind of match, and the instance
  scanner dropped the last name of `@derive Eq, Clone` when a description line followed. Tags in
  prose or fenced examples no longer count in any of them.
- 3ae83a6: The values `@derive(Destructure)` declares (the constructor functions `Point`, `Circle` and their
  instances) can be imported, called and re-exported by name before expansion. Checked as written,
  the source reported `export { Circle } from "./shapes"` and `import { Circle }` as TS2305,
  `Point(1, 2)` as TS2693 and `Circle(2)` in the deriving file as TS2304, so `emitDeclarations` (tsup's
  `withTypesugar`) wrote nothing for an index file that re-exports them. A derive macro can now say
  which names it declares (`generatedNames`), and the `DerivedDeclarationReference` suppression rule
  accepts exactly those. `typesugar build` keeps those names in the JavaScript's imports and
  re-exports, which TypeScript dropped as type-only.
- 8f533b0: Do-notation finds a `FlatMap`/`ParCombine` instance by the first bind's type when no instance carries its printed name. With `@impl FlatMap<Result>` for a union `Result = Ok | Err`, a bind typed `Ok<…>`, `Err<…>` or an alias of `Result` used to fail with TS9225 ("No FlatMap instance for 'Ok'"); it now resolves when every class or interface the bind's type is made of is part of the instance's type. Name matches still take precedence.

  `typesugar check` and the language service no longer report TS2348 ("Value of type 'typeof X' is not callable") for a class used as an extractor pattern (`.case(Ok(v))`, `case Ok(v):`); the expansion never calls it. The error is still reported outside patterns, including in an arm's result.

- 7d84596: Docs and comments brought in line with the extractor typing, covering-match,
  marker-type and scoping fixes: the fp README's `Some`/`None` output (the
  assertion, no `MatchError`), the std and macros READMEs on when a match has no
  throw, the umbrella README on markers being types, the reserved TS9702 (no
  "automatic"/"explicit" modes in 1.0), and core's prelude, resolution-scope and
  `ResolutionConfig` comments (the mode and prelude are not read).
- aa8c52f: `import "@typesugar/std/syntax/do"` is removed from the compiled output once the file's comprehensions are expanded, as `syntax/match` already was. It only activates the `let:`/`par:` labels; left in, it made `@typesugar/std` a runtime dependency of every do-notation user and loaded std's instances for nothing. A comprehension that calls one of those instances (static-style `Iterable`/`AsyncIterable`) still imports it by name.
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

- f6e9683: A fluent `match()`'s discriminant switch no longer tests a field the tag guarantees. Inside `case
"circle":`, `if ("radius" in _s)` tested what the type already says (the circle variant requires
  `radius`), so it was dead code in every arm. It is emitted only when the field is optional in that
  variant, or when the tag doesn't pick out one variant (two variants share it, a variant's tag isn't
  a literal, or the scrutinee isn't a discriminated union). The output is smaller, and an arm whose
  fields are all required is the plain field read a hand-written switch has.
- 0079f40: `match()`: no dead `break` or `MatchError` after a discriminant switch that covers every variant
  - A fluent match on a discriminated union compiles to a `switch` on the
    discriminant. When every variant has an arm with no guard and nothing left
    to test (`.case({ kind: "circle", radius })` where `radius` is required), the
    switch can't fall out of a `case`, but every arm was still followed by
    `break;` and the switch by `throw new MatchError(_s)`, which kept
    `import { MatchError } from "@typesugar/std"` in the output (std's showcase
    had it). Both are gone. A `case` whose arms can fall through (a guard, an
    optional field's test, a sub-pattern) keeps its `break;`, and the throw stays
    unless the switch is shown to cover every variant of the type it reads.
  - An `if`-chain match that ends in an arm taking every value with a binding or
    `.as()` (`.case(other).then(...)`) no longer has a dead `MatchError` after it.
    The "unguarded binding" case was meant to be covered already, but the arm's
    block wasn't recognised as returning.
  - The object-handler form `match(value, { ... })` with a handler for every
    member of a literal union, or every variant, calls its last handler with no
    test: no `MatchError.throw` (and its import) or non-exhaustive throw after it.

- f66c14f: `match()`: an extractor's binding has the payload's type, and a covering extractor match has no dead `MatchError`
  - `Some(v)` over `@typesugar/fp`'s `Option` compiled to `const v = _o`, typed
    `Option<number>`: fp's `Option` is `@opaque`, so `_o != null` doesn't narrow
    it for the checker, and the expanded code failed strict type-checking
    (`typesugar build --strict`, the playground's `strictOutput`) on `v * 2`. The
    binding is now asserted to the payload type the `Destructure` instance's
    `extract` declares (`const v = _o as unknown as number`), worked out by
    matching `extract`'s parameter type against the value's type by identity. The
    same goes for `Some(...)` nested in another extractor (`Right(Some(v))`), for
    nested tests (`Some(5)`), and for the `match: switch` form. Left/Right,
    Cons/Nil, Valid/Invalid and `@derive(Destructure)` extractors bind fields of
    transparent types, which TypeScript narrows itself; they were already typed.
  - A match whose extractors cover the type (Some/None, Left/Right, Cons/Nil,
    Valid/Invalid, Ok/Err-style discriminants, derived variant extractors) now
    ends in its last arm with no test: no `throw new MatchError(...)`, so no
    runtime `import { MatchError } from "@typesugar/std"` in the output. The same
    holds for a 7+ literal `switch` that covers its literal union (the last arm
    is the `default:`). A value outside the static type takes the last arm.
  - Arms that bind nothing (`None`, `Nil`, `Some(_)`, literals) compile to a
    conditional instead of an IIFE: `match(o).case(None).then("none").case(Some(_)).then("some")`
    is `o == null ? "none" : "some"`. Arms with bindings keep the IIFE, which
    gives their `const`s a block.

- 4e1787c: `match()`: literal arms compile to a conditional chain, and no dead `MatchError`
  - A match whose arms are all plain literals (with any `.or()` literals), ending
    in `.else()`, a `_` arm or an arm that completes a literal union, now compiles
    to `x === "a" || x === "b" ? 1 : x === "c" ? 2 : 3` when the scrutinee is an
    identifier. It used to compile to an arrow IIFE, a closure per evaluation,
    unless it had exactly one arm and an `.else()`. The guide already documented
    `x === "ok" ? 200 : 500` for this shape. A `yield` or `await` in such a match
    now stays in the enclosing function.
  - On the IIFE path, an arm that returns unconditionally (a fully covering last
    arm, or an unguarded `_` or binding) is now the end of the generated code. A
    `throw new MatchError(...)` used to follow it, which could never run but
    still added `import { MatchError } from "@typesugar/std"` to the output, so a
    library gained a runtime dependency on `@typesugar/std` for dead code.

  Found by the Turf case study (Stage 3), on `@turf/meta`'s `flattenEach`.

- f7e2283: `match()` compiles nested extractor arms to a decision tree. `Ok(Ok(v))`, `Ok(Err(e))`, `Err(e)` used to become three independent `if`s that repeated the outer test (`"value" in _r && (_r.value != null && typeof _r.value === "object" && "value" in _r.value)`) and ended in `throw new MatchError(_r)`, a runtime import of `@typesugar/std`. Adjacent arms with the same outer extractor now share one test, bind the payload to a const that TypeScript narrows, and match the inner patterns on it; the last branch of a level the arms provably cover has no test, so a covering match has no throw and no import, and its output type-checks. The payload's null/object guard is dropped only when its type rules out `null` and primitives. Arm order is kept: a guard, `.or()` or `.as()` between two arms ends the group, and anything the tree can't express keeps the flat form. Single-level matches emit what they did.
- 2f7a375: `match()` sees through nested extractor patterns when checking exhaustiveness. Arms such as `Ok(Ok(v))`, `Ok(Err(e))` and `Err(e)` over a `Result<Result<number, string>, string>` (neverthrow's classes with `has value` / `has error` descriptors, or `ok = true` / `ok = false` ones) were reported as TS9226 "the scrutinee type is not enumerable" although they cover every value; they are now exhaustive, and dropping one of them is still reported.
- 945648a: `match` treated any object type with a literal-typed field as a one-variant
  discriminated union, so `interface Cfg { version: 1; name: string }` got
  "missing variants: 1 (discriminant: "version")" for arms on `name`, and a
  `match: switch` over it reported its `default:` as unreachable. The
  one-variant rule now applies only to what it was for: a variable or property
  declared as a discriminated union and narrowed to one variant
  (`const c: Shape = { kind: "circle", ... }`). A plain object type keeps the
  object diagnostics (it needs `.else()`).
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

- 718090c: `break match;` inside a `match:` switch works: when a case names the label, the
  expanded switch keeps it (renamed, with its `break`s, when a nested `match:`
  switch would clash). It used to be removed, leaving `break match;` a
  `SyntaxError: Undefined label 'match'`.
- be347df: `match: switch` case labels are literals, constants or patterns. A label the switch form didn't recognise used to compile, with no error, as a value compared with `===`, and the names in it threw `ReferenceError` at run time: an attempted guard (`case { kind: "rect", w, h } && w === h:`) or a type test (`case String(s):`). Anything else is now a compile error that names the fix; a call is a pattern only when its callee has an extractor. `typesugar check` no longer reports false errors on pattern cases: TS2678 "not comparable" on a pattern that lacks some of the variant's fields (`case { kind: "rect", w }:`), and errors from an outer declaration whose name a pattern also binds. A pattern that binds the scrutinee's own name (`match: switch (s) { case { kind: "a", s }: ... }`) no longer throws `ReferenceError`: the scrutinee is read from a `const` first.
- e97d2d1: `match: switch` has guards: `case P && cond:`. When the condition is false the switch tries the next case, and the condition can use the names `P` binds (they are read from the scrutinee, `w` → `s.w`). `case _ && cond:` is a condition alone, which is how a value computed at run time is compared (`case _ && n === twice(m):`). The condition is tested for truthiness, as `.if()` does (`case { name } && name:` matches a non-empty name). A guarded case covers nothing for exhaustiveness, as `.if()` in the fluent form. `typesugar check` reports a type error in a guard at the guard, and nothing about the label as written; the ESLint processor drops `no-constant-binary-expression` on a guarded label's pattern.
- 1d81282: `match: switch` tests below the top level: a literal, an extractor, a type test or a regex in a nested position (`{ kind: "a", inner: { tag: "x" } }`, `{ kind: "slot", value: Some(v) }`, `Some(0)`) is now a test instead of an error, reading nested values with `?.` so a missing optional parent fails the case. Object and array shapes with none of those inside still destructure; `[x, y, ...[]]` opts into an exact array length. Type tests (`String(s)`, `Date(d)`, a class without a `Destructure` instance) and regexes (`case /^a/:`) work at the top level, binding the narrowed value. `typesugar check` no longer reports TS2678 on a regex case label.
- 2376483: `match` works through a namespace import: `std.match(value, handlers)`, `std.match(value).case(...)`, and the extension call `shape.match(handlers)` (rewritten to `std.match(shape, handlers)`) expand as their bare-import forms do, and the namespace import is removed once nothing else uses it. The macro took any `x.match(...)` callee for a fluent-chain link and failed with "Fluent match chain does not root in a call expression".
- 5d3d92a: A call pattern whose name has no `Destructure` instance is a type test
  (`value instanceof Name`) that binds the whole value to its one argument. Two
  silent miscompilations of it are now errors: more than one argument
  (`Money(a, c)` bound only `a` and left `c` unbound or captured from an outer
  scope), and a name that is not a class or built-in constructor (an interface
  with a factory function, `Pt(p)`, compiled to an `instanceof` that throws).
  A checker failure while looking up a `Destructure` instance is reported as a
  warning instead of being swallowed.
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
- Updated dependencies [d79d995]
- Updated dependencies [81f31db]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [34850dc]
- Updated dependencies [291dc90]
- Updated dependencies [5f9af12]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [7340c04]
- Updated dependencies [8f533b0]
- Updated dependencies [7d84596]
- Updated dependencies [592d66b]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [eb77b03]
- Updated dependencies [810833a]
- Updated dependencies [c60519f]
- Updated dependencies [4ca9f31]
- Updated dependencies [0435dc6]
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
- Updated dependencies [4b0d84d]
- Updated dependencies [76af80e]
- Updated dependencies [977888e]
- Updated dependencies [ac891d1]
- Updated dependencies [c7fb29f]
- Updated dependencies [508c7d3]
- Updated dependencies [283fe78]
- Updated dependencies [d7d6236]
- Updated dependencies [eb6e5a8]
- Updated dependencies [6659c44]
- Updated dependencies [f4ffc81]
- Updated dependencies [0780883]
- Updated dependencies [b893cb6]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [be347df]
- Updated dependencies [e97d2d1]
- Updated dependencies [1d81282]
- Updated dependencies [05dbbcb]
- Updated dependencies [8b0526f]
- Updated dependencies [6f70351]
- Updated dependencies [dade880]
- Updated dependencies [d0392e0]
- Updated dependencies [babbb30]
- Updated dependencies [a591082]
- Updated dependencies [ffd9d40]
- Updated dependencies [2b2fda8]
- Updated dependencies [89c895b]
- Updated dependencies [c30101d]
- Updated dependencies [4f6ad83]
- Updated dependencies [928566a]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [48b621b]
- Updated dependencies [563e46b]
- Updated dependencies [57d76a1]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [76672a0]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [a252187]
- Updated dependencies [2fb4b62]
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
- Updated dependencies [cf7c08b]
- Updated dependencies [d7b3911]
- Updated dependencies [e40c7e3]
- Updated dependencies [2f1744b]
- Updated dependencies [5d86014]
- Updated dependencies [0c9202a]
- Updated dependencies [5cc34d9]
- Updated dependencies [8204470]
- Updated dependencies [c1e797e]
- Updated dependencies [6edd688]
- Updated dependencies [615d4c1]
  - @typesugar/core@0.2.0
  - @typesugar/macros@0.2.0
  - @typesugar/typeclass@0.2.0
  - @typesugar/type-system@0.1.2

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/macros@0.1.1
  - @typesugar/typeclass@0.1.1
  - @typesugar/type-system@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/macros@0.1.1-rc.0
  - @typesugar/typeclass@0.1.1-rc.0
  - @typesugar/type-system@0.1.1-rc.0
