---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/testing": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"typesugar": minor
---

**Before you upgrade: stop at each release that has the warning TS9054, clear its warnings, then go on.** Some code now uses another instance than it did, or none, and only TS9054 says where. It goes in a later release. In this one:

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
