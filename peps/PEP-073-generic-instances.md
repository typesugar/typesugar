# PEP-073: Generic Instances

**Status:** Accepted: Dean decided the nine [questions](#decisions) on 25 and 27 December 2026. Waves 0 and 1 are built. "Today" in the text means 0.5.0, before Wave 0
**Date:** 2026-12-25
**Author:** Claude (with Dean Povey)
**Related:** [PEP-062](PEP-062-typeclass-dispatch-everywhere.md) (instances found in scope), [PEP-060](PEP-060-architecture-for-1.0.md) (typeclass identity), [PEP-070](PEP-070-one-form-per-feature.md) (one form per feature), [PEP-072](PEP-072-macros-on-typescript-7.md) (the checker layer)
**Diagram:** [flow](PEP-073-generic-instances-flow.html) (open in a browser; click a step)
**Evidence:** [programs, prototype and measurements](reviews/2026-12-generic-instances/README.md)

## Summary

An instance can be written once for every `Set<A>`, and typesugar builds the one a type needs. After this PEP, this compiles:

```typescript
import "typesugar/required";
import type { Eq } from "typesugar";

/** @derive(Eq) */
interface Product {
  name: string;
  tags: Set<string>;
  stock: Map<string, number>;
}
```

The output, shortened (`notEquals` left out):

```typescript
import { eqMap, eqNumber, eqSet, eqString } from "@typesugar/std";

var eqSet_eqString: Eq<Set<string>> | undefined;
var eqMap_eqString_eqNumber: Eq<Map<string, number>> | undefined;

namespace Product {
  export const Eq = {
    equals: (a: Product, b: Product): boolean =>
      a.name === b.name &&
      (eqSet_eqString ??= eqSet(eqString)).equals(a.tags, b.tags) &&
      (eqMap_eqString_eqNumber ??= eqMap(eqString, eqNumber)).equals(a.stock, b.stock),
  };
}
```

Today it stops with TS9106, "Set<string> lacks Eq", even with `eqSet` imported.

The declaration is a tag on a function that `@typesugar/std` already has:

```typescript
/** @impl */
export function eqSet<A>(E: Eq<A>): Eq<Set<A>> { … }
```

Nothing written by hand is used automatically without that tag, constants included. A typed constant without it, which 0.5.0 does use, becomes [an ordinary value](#a-value-without-the-tag).

`eqSet` is a **generic instance**. `Eq<Set<A>>` is its **head** and `Eq<A>` its **requirement**. Scala writes it `given [A](using Eq[A]): Eq[Set[A]]`, Haskell `instance Eq a => Eq (Set a)` and Rust `impl<T: Eq> Eq for Set<T>`.

The rules follow one principle of Dean's: no special rules unless strictly necessary. His [decisions](#decisions) are built in.

## Problem

Checked with the published 0.5.0 packages and TypeScript 5.9.3. Each row is a program in the evidence directory.

| Code                                                                     | 0.5.0                                          |
| ------------------------------------------------------------------------ | ---------------------------------------------- |
| `@derive(Eq)` with a field of `Set<string>`, `Map<…>` or `Record<…>`     | TS9106, with the std functions imported or not |
| `summon<Eq<Set<string>>>()`, or an `= implicit()` parameter of that type | TS9001                                         |
| `/** @impl Eq<Set<A>> */` on a generic function                          | Warning: the tag "was ignored"                 |
| `a === b` on `Set<number>`, with `eq/ops` active and `eqSet` imported    | Compares references, with no message           |
| `@derive(Eq)` with a field of fp's `Option<string>`                      | TS9106                                         |
| `@derive(Eq)` on `interface Box<T> { value: T }`                         | TS9106, "T lacks Eq"                           |
| `derived<Clone<Feature<G>>>()` in a generic function                     | TS9011                                         |
| One hand-written `Eq<Set<string>>` for each element type                 | Works, with two warnings                       |

In the agent benchmark this took more extra turns than anything else: the agent wrote its own instances for `Set` and `Record`, although std has them.

### Faults found on the way

Wave 0 fixes these. The warning about a companion was fixed on `main` before it began, so that one only gets a test.

| Fault                                                                                         | Smallest code                                                          | Result                                                                            |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| A derive ignores an instance in scope for a primitive, an array or a tuple                    | An `Eq<string>` that ignores case; `@derive(Eq)` on `{ name: string }` | "A" and "a" differ, though `summon<Eq<string>>()` calls them equal                |
| A type that extends a built-in container is compared by its size                              | `@derive(Eq) interface Tags extends Set<string> {}`                    | Two sets of one element are always equal. The derived `Clone` is `{ ...a }`       |
| Derived `Eq` skips holes in arrays                                                            | `[, 1]` and `[0, 1]` in a `number[]` field                             | Equal. `eqArray(eqNumber)` says not equal                                         |
| `Clone`, `Debug`, `Json`, and an `Eq` that no field needs `T` for, accept a generic interface | `@derive(Clone)` on `Box<T>`                                           | Copies `T` by reference. The `.d.ts` says `Box` with no argument, which is TS2314 |
| A derive reports two matching instances as none                                               | Two `Eq<Set<string>>` in the file                                      | "Set<string> lacks Eq". `summon` says "Ambiguous"                                 |
| A derive on an interface in a function writes a `namespace` there                             | `@derive(Eq)` on an interface in a function                            | `check --strict` gives TS1235                                                     |
| `@impl` on a type that isn't a plain name warns about a companion                             | `/** @impl Eq<Set<string>> */ const eqTags …`                          | "no 'Set<string>.Eq' companion generated"                                         |
| A tag that names another type than the annotation is accepted                                 | `/** @impl Eq<A> */ const eqB: Eq<B>`                                  | `summon<Eq<A>>()` returns the `Eq<B>`                                             |
| `removeComments: true` strips a library's tags from its `.d.ts`                               | `@derive(Eq)` on `Money`, in a library built that way                  | Users of the library get "Money lacks Eq", or a second copy with TS9009           |

**The test for a built-in container**: a base of the type, or a member of its intersection, is declared in TypeScript's own lib and has a method. What it holds is only reachable through methods, so the derive is refused, with the advice to make it a field. `Error` has none there and isn't refused.

**The new output**, where it changes for a type that is right today:

- An array field uses `findIndex` in place of `every`, because `findIndex` visits holes: `a.tags.length === b.tags.length && a.tags.findIndex((x, i) => !(x === b.tags[i])) === -1`.
- For a type declared in a function, an interface or alias gets a constant, `const Local = { Eq: { … } }`, and a class gets a static member, `static readonly Eq = { … }`. With `@derive(Destructure)` too, `Local` is already a function there, so the instance is set on it: `Local.Eq = { … }`. An `@impl` in a function doesn't write a companion.

## Declaring one

**`@impl` makes a constant or a function an instance.** The bare tag reads the typeclass and the type from what is written: a constant's annotation, or a function's return type. Both are real types, and stay in a published `.d.ts`.

```typescript
/** @impl */ export const eqDate: Eq<Date> = { … };
/** @impl */ export function eqSet<A>(E: Eq<A>): Eq<Set<A>> { … }
```

Calling `eqSet(eqString)` by hand still works. A function has to have its return type written.

The **long tag**, `/** @impl Eq<Point> */`, stays valid. Docs use it only where the bare one can't say it: for a constant without an annotation, or a type constructor (`@impl Functor<Option>`). It has to agree with the checker's type of what is beside it: the annotation, or the value if there is none. Names are compared by what they declare, and aliases are followed. Only where that type isn't a typeclass applied to something does the tag decide alone. A tag with syntax that the check can't follow, such as a conditional type, is never refused, because a false TS9012 would stop a build that works:

| Tag               | Beside it                                                                                  |                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Eq<A>`           | `Eq<B>`, an alias of it (`type ItemEq = Eq<B>`), or no annotation and a value of that type | TS9012                                                                                                                               |
| `Functor<Option>` | `Functor<OptionF>`                                                                         | Agree. TypeScript can't write `Functor<Option>`, and `OptionF` declares its `_` as an `Option<…>`                                    |
| `FlatMap<Box>`    | `FlatMap<Box<unknown>>`                                                                    | Agree. An argument that the tag leaves out is its default or, without one, any type. So `Eq<Box>` beside `Eq<Box<number>>` is TS9012 |
| `Monad<OptionF>`  | `OptionMonad`, a type of its own, or an object literal without an annotation               | Nothing to compare, so the tag decides. 34 of our 70 long tags are like this, most of them in fp                                     |
| `Eq<A>`           | `Ord<A>`, or another type that extends `Eq<A>`                                             | Agree: an instance of `Eq`, not of `Ord`. The tag `Eq<B>` there is TS9012                                                            |
| `FlatMap<Box>`    | `FlatMap<any>`                                                                             | Nothing to compare, so the tag decides. Beside `FlatMap<unknown>` it is TS9012                                                       |
| `FlatMap<Task>`   | `FlatMap<_TaskTag>`, where `_TaskTag` is `{ _tag: "Task" }`                                | TS9012: only a text links the two. Write one of them                                                                                 |

Only two tags of ours have the last form, both in `effect`. They get the type function that the package already has: `/** @impl FlatMap<EffectF> */ … : FlatMap<EffectF>`. So type constructors need no rule of their own.

### A value without the tag

**No automatic use picks it**: not `summon`, `implicit()`, a derive, an operator, a method call or do-notation. It is a value like any other. With `const byName: Eq<Item> = { … }`:

| To                       | Write                                           |
| ------------------------ | ----------------------------------------------- |
| Call it                  | `byName.equals(a, b)`                           |
| Pass it                  | `same(a, b, byName)`                            |
| Build from it            | `eqArray(byName)`                               |
| Make it a file's default | `/** @impl */ const itemEq: Eq<Item> = byName;` |

All four work on 0.5.0, except that the last is "Ambiguous" if `byName` is in the same file, because the annotation makes it an instance too.

This is Scala's difference between `val byName: Eq[Item]`, a value, and `given Eq[Item]`, an instance: the tag is typesugar's `given`. A type can have several comparisons, and the author says which one is the default.

**`@derive(…)` and `derived<…>()` need no tag**, because they already ask for an instance. `derived` writes the tag in its output. Today a library's `.d.ts` says only `eqItem: Eq<Item>`, which would no longer be an instance.

### Generic instances

A tagged function must meet these rules. Otherwise it is a new error, **TS9012**, at the tag. So is a long tag that disagrees with the type beside it, and a bare tag with no type beside it to read. Each example is refused:

| Rule                                                                                                 | Refused                                                                  | Why                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every parameter is a typeclass applied to one of the function's own type parameters                  | `eqBoxBy<A>(f: (a: A, b: A) => boolean)`; `eqBoxOfSet<A>(E: Eq<Set<A>>)` | typesugar can only pass instances, and [resolution has to end](#recursion). A typeclass has a `@typeclass` tag, unless it is the one in the head: the function's own tag says that of it                              |
| Each of those type parameters occurs in the head                                                     | `eqBox<A, B>(E: Eq<B>): Eq<Box<A>>`                                      | Nothing would say what `B` is                                                                                                                                                                                         |
| The head is a named type, an array or a tuple, and so is each part of it with a type parameter in it | `Eq<A>`; `Eq<{ v: A }>`; `Eq<Pair<A, A \| null>>`                        | A bare `A` fits every type, itself included; one with a bound, `S extends ZodType`, can be the head (PEP-076). `{ v: A }` has nothing to match by identity. An alias gives it a name: `Pair<A, Maybe<A>>`             |
| The head isn't a union with `null` or `undefined`                                                    | `Eq<Maybe<A>>`, where `type Maybe<A> = A \| null`                        | TypeScript merges it with the `undefined` of an optional field and forgets the `Maybe`, so the instance would serve some fields and silently not others. A derive [takes such a type apart](#requirements-and-fields) |
| A constraint is either free of the other type parameters or is one of them (`B extends A`)           | `V extends Record<K, number>`                                            | Checking it needs `Record<K, number>` with `K` filled in, and [the checker layer can't make a type](#typescript-7)                                                                                                    |

A function can have several requirements, from different typeclasses, or none (`monoidArray<A>()`). One may have an `= implicit()` default.

The signature alone wouldn't be enough to tell: fp's `Option` has three functions that return `Monoid<Option<A>>`.

### Tagging our own

**The packages have 78 constants that are instances only by their annotation**, 75 of them in std. They are [counted by declaration](reviews/2026-12-generic-instances/README.md#instances-without-a-tag), through the checker. 71 get the tag, before anything else changes: 0.5.0 already reads it on a constant, so this needs no change to the engine, and no later rule needs an exception for our own packages. The other seven are only ever passed: four second names in std (`stdFlatMapArray` and its siblings), `LogWriterMonoid` and the `idApplicative` of the traverse laws in fp, and `numberMonoid` in `graph`. By the engine's own rule, which `tests/untagged-instances.test.ts` uses, there are 44 more, whose interfaces the count didn't take for typeclasses: 14 exported ones, which get the tag too (ten `LegacyMeta` in `sql`, four in `effect`), and 30 that `sql/src/typeclasses.ts` keeps to itself. So 85 of 122 are tagged. Six more in `math`, such as `fixedNumeric2`, have no annotation in the source and are instances only in the built `.d.ts`, so the test reads the built files too. They got their tag in Wave 0's second pull request.

In the examples, the playground, the templates and the READMEs, every instance has a tag already. So do those on 13 branches of the four case-study forks. The guides have one to tag, `eqFeature` in the typeclass guide.

The functions:

| Package                 | Change                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `std`                   | Tag the 15 container functions (`eqSet`, `hashMap`, `ordArray` and so on) and the four for pairs and triples. Add the ones for `ReadonlySet`, `ReadonlyMap`, `readonly A[]` and `[A, B]`, which are other types                                                                |
| `fp`                    | `Option.getEq` and the others are members of an object, where the scan doesn't look. Export each as a tagged function (`eqOption`), and retire the member the [PEP-070](PEP-070-one-form-per-feature.md) way. Its `eqArray` and `ordArray` stay untagged, because std has them |
| `math`                  | Tag those without a value parameter, such as `fixedEq<N>()` and `moneyEq<C>()`. `moneyNumeric<C>(currency: C)` needs a value, so it can't be one                                                                                                                               |
| `collections`, `effect` | None. See [left out](#left-out)                                                                                                                                                                                                                                                |

## Finding one

**There is one lookup rule**, for every typeclass and every use: a derive, `summon`, `implicit()`, methods and operators. For a goal such as `Eq<Set<string>>`, typesugar collects the instances that fit it, concrete and generic, from four places. From the nearest to the farthest:

1. the file
2. the names it imports
3. the other exports of the modules it imports
4. the package that declares the typeclass

**An instance that the typeclass's package declares is always in place 4**, whichever import brings it, unless the file imports it by name. So it makes no difference whether `Eq` is imported from `typesugar`, which re-exports the type without std's instances, or from `@typesugar/std`. What the package exports in a namespace, `TC.eqMoney`, is in place 4 like its other exports, so two instances for one type, `eqMoney` and `alt.eqMoney`, are TS9052. A typeclass that the project declares for itself has no place 4.

**An import names an instance only if it is of the instance itself.** `import { Get }` doesn't name `Get.string`, a member of the typeclass's namespace, nor does `import { Instances }` name `Instances.eqMoney`. So such a member is in place 3, or in place 4 if it is of the typeclass's package. To choose one, the file gives it a name: `/** @impl */ const getString: Get<string> = Get.string`.

What a namespace of the file exports, `Point.show`, is in place 1, as the file's other declarations are.

A type's own companion, `Money.Eq`, an instance for `Money` itself, is found through the type, and is as near as the type's name is. If the file doesn't have the name, it counts as place 4. That of a type declared in a function, or in another block, is usable only where the type's name can be read. There it competes as any other instance does.

### Which instances fit

A generic instance fits if its head can be made the goal by filling in its type parameters. The two types are walked together. At each step:

1. A type parameter of the function takes whatever type is opposite it. If it has one already, they must be the same type. Its constraint must hold.
2. Two uses of one alias match if their arguments match. An alias is followed to the alias that it names: with `type Outcome = Either<string, number>`, `Outcome` matches `Eq<Either<E, A>>`.
3. Two uses of one generic interface or class, `Set` and arrays included, match if their arguments match. So do two tuples of the same shape, whatever their labels (`[key: string, count: number]`), by the test `one-type.ts` has now.
4. A `Record<K, V>` head also matches a plain index signature, `{ [sku: string]: number }`. An instance for a concrete `Record` already does.
5. Anything else must be the same type.

"The same" means the checker's own symbol or type object, never a printed name. So `type Tags = Set<string>` matches, and a user's own `Set2<A>` doesn't.

**Following an alias needs no new type** if each argument is one of the alias's own parameters or has none in it: `type Res<T> = Either<Error, T>`. `type Later<T> = Either<Error, T[]>` would need the type `string[]` made for it, which [the checker layer can't do](#typescript-7). If an instance for `Either` is in scope, `Eq<Later<string>>` is an error that says to write out the `Either`, or to declare an instance for `Later<T>`.

A concrete instance fits its own type, and also **covers** two kinds of others:

- **A type that is assignable to its own in both directions**, as today: one with the same fields and another name, or an enum of numbers. So `Clone<number>` serves `Color`. An instance for the type itself is still the better match: `Eq<Color>` beats a nearer `Eq<number>`, and for a `Color[]` std's `eqArray` beats the file's own `Eq<number[]>`. `Eq<any>` serves only `any`.
- **A narrower primitive**: a type whose values are all of one primitive (a literal, an enum, a branded or template string, a union of those), if the typeclass never returns an `A`. So `Eq<string>` serves `Set<"s" | "m">`, which nothing does today. `Eq`, `Hash`, `Ord`, `Show` and `Debug` allow it; `Clone` and `Json` don't.

### Which one wins

1. **The best match.** An instance for the type itself beats one for another type that it covers. A more specific head beats a more general one: the general one fits the specific head too, and not the reverse. An instance for a bound covers what meets it, and is as general as the bound (PEP-076). With a typeclass of several types, `Conv<A, B>`, an instance is better if it is at least as good for every type and better for one.
2. **If neither matches better, the nearest**, by the list above.
3. **If they are equally near, TS9052**, which names both.

The winner is final. If one of its requirements is missing, that is an error, and the next one isn't tried.

| In scope                                                                           | Goal                      | Used                                        | Step |
| ---------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------- | ---- |
| The file's `Eq<number>`; `Eq<Color>` from the module of the enum `Color`           | `Eq<Color>`               | `Eq<Color>`                                 | 1    |
| The file's `Eq<Set<A>>`; an exact `Eq<Set<string>>` that comes with another import | `Eq<Set<string>>`         | The exact one, with TS9053                  | 1    |
| `Eq<Pair<A, B>>` and `Eq<Pair<A, string>>`                                         | `Eq<Pair<Date, string>>`  | The second                                  | 1    |
| `Eq<Deep<A>>` and `Eq<Deep<Set<A>>>`; `Money` has no `Eq`                          | `Eq<Deep<Set<Money>>>`    | The second, so an error: `Money` lacks `Eq` | 1    |
| The file's `Eq<Set<A>>`; std's                                                     | `Eq<Set<number>>`         | The file's                                  | 2    |
| `Eq<string[]>` from each of two modules imported for something else                | `Eq<string[]>`            | TS9052                                      | 3    |
| `Eq<Row<A, string>>` and `Eq<Row<string, B>>`, both in the file                    | `Eq<Row<string, string>>` | TS9052: neither is more specific            | 3    |

**Why this order.**

- **Match before distance**, because how an import is written shouldn't silently override an instance written for exactly this type. Otherwise importing `eqSet` by name, to call it by hand, would replace an exact `Eq<Set<string>>`.
- **The typeclass's package last**, because its instances are defaults. Yours override them.
- **Scala** looks in the innermost scope first. That suits instances declared in nested blocks; here nearly all are at the top of a file, and nearness says only how an import was written. **Haskell and Rust** have no distance: a type has one instance in the whole program. typesugar checks file by file, so it can't enforce that.

**TS9053 warns when an import made for something else changes the answer.** Someone adds `import { helper } from "./tags.js"`, and that module also exports an `Eq<Set<string>>` or an `Eq<string>`. The instance used is in place 3, and without what comes in that way another would be used. All such exports are left out for the comparison, so an instance that arrives by two routes, through a barrel for example, is reported too. Importing it by name ends the warning. There is none if nothing else could have been used: without the import, the code wouldn't compile. Nor is there one for an instance that comes with its own type, `eqColor` with `Color`, unless it beats another for that type.

### Getting the instance you want

| To                                       | Do this                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Settle it for one type                   | Declare the exact instance in the file. It can be made from your own general one: `/** @impl */ const eqTags: Eq<Set<string>> = mySet(eqString)` |
| Choose between two that are equally good | Import one by name                                                                                                                               |
| Keep one from being used                 | Leave off the tag                                                                                                                                |
| Decide for one use only                  | Call the instance, `eqTags.equals(a, b)`, or pass it to the `= implicit()` parameter                                                             |

**Three limits:**

- A file's own general instance loses to an exact one that arrives with an import. TS9053 warns, and the first row above settles it.
- Generic code chooses before it knows the type. In a function with an `Eq<A>` parameter, `Eq<Set<A>>` is `eqSet(E)`, even if a caller's `A` is `string` and an exact `Eq<Set<string>>` exists.
- An operator written directly on primitives stays native ([below](#requirements-and-fields)).

### Requirements and fields

**A requirement is a new goal**, resolved where the instance is used, not where `eqSet` is declared. std can't know `Money`; the file that uses `Set<Money>` can.

**So is each field of a derived type**, whatever its type and whichever typeclass is derived. A `name: string` uses the `Eq<string>` that `summon` would find, one that ignores case for example. When std's own is found, or none, the output stays a plain `===`, as today. The same goes for arrays. An optional field's goal is the type written for it, without the `undefined` that `?` adds.

**What nothing fits, a derive takes apart**, wherever it is in the field's type: `string | null` into `string` and `null`, a tuple into its elements, and a primitive into the comparison itself. So `(string | null)[]`, `[string, number][]` and `Set<string | null>` need no instance of their own. `Clone`, `Debug` and `Json` also take apart a plain object without an instance, as today. `summon` and `implicit()` only find instances, and build none from such parts.

**A class, a function and a type of TypeScript's own lib aren't taken apart**, at any depth. For `Clone`:

| In `Set<…>`, or in a field | 0.5.0                                | After                       |
| -------------------------- | ------------------------------------ | --------------------------- |
| A class without a `Clone`  | Copied by reference, with a warning  | The same                    |
| A `Promise` or the like    | Copied by reference, with no message | The same, with that warning |
| A function                 | TS9101                               | TS9106                      |

`Debug` and `Json` write what `JSON.stringify` makes of them, without a message, as today: a class as its fields, a `Promise` as `{}`, a function in a `Set` as `null`.

**One exception: an operator on a primitive is never replaced.** The file's `Eq<string>` is itself written with `===`, and would call itself. A primitive here is a value typed as a string, number, bigint or boolean, a literal, or an enum: code compares those with each other all the time (`c === "x"`, `color === Color.Red`). A brand, `string & { … }`, isn't one: `===` on two `Sku`s calls the file's `Eq<Sku>`. The exception isn't needed there, because the `===` inside an `Eq<string>` compares strings, not `Sku`s.

**Operators keep 0.5.0's lookup until Wave 5**: no generic instances, no narrower primitives and no place 4. Only the need for a tag comes with Wave 1. Between typeclasses they don't have the one rule either: `a + b` is the error "Ambiguous operator" as soon as two typeclasses with active syntax have an instance for the type, however near or good each is. With a file's own `Semigroup<P>` and an imported `Group<P>`, `p + q` is that error, and `extend(p).combine(q)` runs the file's own.

**A method has the rule from Wave 1**: `a.equals(b)` and `extend(a).equals(b)` run the instance that `summon` gives for the type of `a`, or give its error. That an instance is imported says only that `a` has the method. With `/** @extension */` on the import, the call is one of that object.

**The rule also holds across typeclasses.** If several have a method of one name and an instance for the type, their instances are compared as those of one typeclass are: the best match, then the nearest, and an error for two that are equal in both. `a.m()` compares the typeclasses whose methods the file has. `extend(a).m()` also compares each typeclass that the file declares or that a module it imports exports, under any name, each that the file has an instance of, and each that the type of `a` has in its companion. So a file's own imports decide, and what another file imports doesn't change a call. A method that overrides an inherited one is the inherited method: if a tie has the instance of the typeclass that declares the method first, and the others all extend that typeclass, that instance is called. So for a type with a `Semigroup` and a `Monoid`, `p.combine(q)` runs the `Semigroup`'s.

**An instance for a union isn't one for a part of it**, for a method as for `summon`: a `Name<string | number>` gives `"a"` no method. A value that is narrowed from the union is looked up by its declared type too, as an operand is.

**Where no instance fits and the value has the method, the call is the value's own**, and no error: TypeScript takes `lib.equals(1)` on a `Record<string, any>`, or on a type parameter that extends one, and so does `extend(lib).equals(1)`. None fits if there is none, if it is only for a union with the type, or if it is a generic one, an `Eq<Record<string, V>>`, whose part, here an `Eq<any>`, is missing. The value has the method if its type declares it, other than by `declare global`, or if an entry can be it: its key can be the name (not ``[key: `data-${string}`]``) and its value can be called. `x.m()` with a method that the type declares asks for no instance. In every other call an instance that fits runs, and two that tie or one that comes too late are the error that `summon` gives.

Two exceptions are left. The import of an instance of a higher-kinded typeclass, `Functor<OptionF>`, is called itself, even if the file has a nearer one, because no type of a value says what it is for. And where `summon` finds nothing and derives a copy (TS9009), a method is an error.

### When the typeclass's package can't be imported

With pnpm and only `typesugar` installed, the user's file can't import `@typesugar/std`, and even `summon<Eq<Date>>()` gives TS9001. So any package that re-exports typeclasses can have an **`/instances` entry**, which is another path to the instances of the typeclass's package:

- Where the file can't import that package, place 4 is read through `<package>/instances` of each package the file does import. Emitted code imports from there.
- Only what the typeclass's package declares counts. Anything else exported there isn't in place 4, so the answer doesn't depend on how the project was installed.
- The package's main type file has to mention the entry, `export type {} from "./instances.js"`. Otherwise it isn't part of the user's program, and the checker can't read it.

`typesugar/instances` is the first. Nothing in typesugar names it.

## Recursion

**A requirement is always about a part of the goal's type**, the part that a type parameter took. `Eq<Map<string, Set<Money>>>` leads to `Eq<string>` and `Eq<Set<Money>>`, and then to `Eq<Money>`. Except in recursive aliases, the parts get smaller, so this ends.

**Recursive interfaces work.** For `Tree { children: Set<Tree> }`, the goal `Eq<Set<Tree>>` leads to `Eq<Tree>`, which is `Tree.Eq`, the instance being derived. It is [filled on first use](#what-is-emitted), so in derived methods the order of declarations doesn't matter.

**`summon`, `implicit()` and operators run where they are written**, perhaps before an instance below them has its value. The check for that covers derived types, requirements and hand-written constants:

| Declared below the use                              | Result                                                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A derived type, asked for directly: `Eq<Tree>`      | As today. `summon` and `implicit()` derive a copy, with TS9009. An operator or a method gives TS9001                 |
| A derived type, as a requirement: `Eq<Set<Tree>>`   | TS9001: move the declaration up                                                                                      |
| A hand-written constant that the emitted code reads | TS9001. Today it passes `check` and throws at load. Where the instance is inlined, as `===` often is, it still works |

**A recursive type alias can be a part of itself, or have parts that grow.** Both are errors that show the chain:

| Type                            | Found by                                           | Message says                                                                                |
| ------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `type Loop = Map<string, Loop>` | The goal comes up again while it is being resolved | `Eq<Loop>` needs itself. Make the map a field: `interface Node { kids: Map<string, Node> }` |
| `type Grow<A> = Set<Grow<A[]>>` | 32 levels, and the type still grows                | The type has no end                                                                         |

Resolution stops at the first failure, so a `Map` that grows on both sides also takes 32 steps.

## What is emitted

One variable for each distinct instance, filled on first use. Two fields of type `Set<string>`, or a derive and a `summon`, share it. For `A { n: number; bs: Set<B> }`, with `notEquals` left out:

```typescript
var eqSet_B: Eq<Set<B>> | undefined;

namespace A {
  export const Eq = {
    equals: (a: A, b: A): boolean => a.n === b.n && (eqSet_B ??= eqSet(B.Eq)).equals(a.bs, b.bs),
  };
}
```

**Why not a constant, or `let`?** Files of a project can import each other, so one may run while another isn't ready:

| Situation                                                                       | `const`                         | `let` with `??=` | `var` with `??=` |
| ------------------------------------------------------------------------------- | ------------------------------- | ---------------- | ---------------- |
| `B { n: number; as: Set<A> }` is in another file, and the two import each other | Throws at load, from either end | Works            | Works            |
| `eqSet` comes through a barrel that also re-exports this file                   | Throws at the first comparison  | Works            | Works            |
| A file that this one imports calls one of its functions while loading           | Throws                          | Throws           | Works            |

- **An import that typesugar adds from a package goes before the file's first import of a project file.** So the package is loaded when a call like the one in the last row comes. An import without names, `import "./setup.js"`, is written first to run first, and nothing goes before it.
- **A type inside a container that is [taken apart](#requirements-and-fields)** gets a function that builds its instance, one for each distinct type: `function eq_string_or_null(): Eq<string | null> { return { … }; }`, used as `(eqSet_eq_string_or_null ??= eqSet(eq_string_or_null()))`. The object holds the comparison that a field of that type would get. The name comes from the type's text, with a number if two would be the same. It is only a label.
- **Placement.** The variable goes at the start of the module. If it uses something declared in a block around the use, a local type for example, it goes at the start of the innermost such block, as a `let`: nothing can call into a block before it starts. A type can also come out of a block, as `ReturnType<typeof make>`. Where only that block can write the type, the instance is built at each use. A `switch` clause without braces has no start that always runs, so there the instance is built at each use, `eqSet(Local.Eq).equals(…)`.
- **One limit: a part that isn't ready when a file is called while it loads.** That can be a part from the other file of a cycle, or std's if the file imports it by hand after the project file that calls back. In CommonJS such a part is `undefined`, and in an ES module a `var` is too: bundled packages have those, std included. `eqSet(eqString)` then keeps the `undefined`, and each later use throws. For a `const` of an ES module the first use throws, nothing is kept, and later uses work. Importing the package first avoids it.
- **Not exported**, so not in the `.d.ts`. The tag on a library's `eqSet` does stay in its `.d.ts`.
- **An unused one costs nothing.** esbuild drops it.
- **Arrays stay in place** in derived code when the instance found is std's own, as do the containers that a derived `Clone` copies. The in-place code must agree with that instance, holes included.
- **Caching and `watch`.** As today, derived code that refers to an instance in scope isn't cached, and a function read from another file is recorded (`recordCrossFileRead`). So is the typeclass's package (`packageModule`): no import of the file has to lead there, and an import in another file can bring it into the program or take it out.

**Run-time cost.** Comparing two sets of three strings takes 104 ns filled on first use and 105 ns with a constant. On two numbers, where the instance does almost nothing, it is 4.3 and 3.9 ns, with overlapping ranges. A loop written by hand takes 12 ns, because `eqSet` allocates two arrays even when nothing is left over. Wave 1 fixes that in `eqSet` and `eqMap`.

## Generic code

| Code                                                         | Today                              | After                                                                                                                      |
| ------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `x === y` on `A`, in a function with an `Eq<A>` parameter    | Works                              | The same                                                                                                                   |
| `summon<Eq<A>>()` there                                      | TS9001                             | The parameter                                                                                                              |
| `Eq<Set<A>>` there, by `summon`, `implicit()` or an operator | TS9001 (`===` compares references) | `eqSet(E)`, built at most once for each call of the function                                                               |
| `@derive(Eq)` on `Box<T>`                                    | TS9106                             | `Box.Eq` is a function, `Box.Eq(eqNumber)`, and a generic instance for `Eq<Box<T>>`                                        |
| `derived<Clone<Feature<G>>>()` in a generic function         | TS9011                             | Works if `@derive(Clone)` is on `Feature` and the function has a `Clone<G>`. Otherwise an error that says which is missing |

**A derived `Box.Eq` takes one instance for each type parameter that the fields use**, in the order they are declared. So `Tagged<Unit, T> { value: T }` gives `Tagged.Clone(cloneNumber)`, and `Tagged<"km", number>` can have a `Clone` although nothing clones a `"km"`. It is a function even when no parameter is used: `Phantom.Eq()`.

A parameter is **used** if it is the type of a field, or a part of one:

- **Which fields.** The type's own and those it inherits, with `extends Tagged<"km", T>` filled in. A field that overrides an inherited one replaces it. Private fields don't count, because a `.d.ts` leaves out their types.
- **Which parts.** An element of an array or tuple, a member of a union, a part of a function type, `keyof T` or `T["id"]`. An alias counts as what it stands for.
- **Passed to another generic type**, `other: Tagged<U, T>`, a parameter is used if that type uses it: `T` here, not `U`. Types that refer to each other are followed until nothing new turns up, so passing `T` only to itself, `Chain<T> { next?: Chain<T> }`, isn't a use.

All of it is read from declarations, so other files and a published `.d.ts` give the same answer. Nothing is read from another file's expansion, so files can be transformed in any order ([PEP-060](PEP-060-architecture-for-1.0.md), item 6).

Two types are refused, each with an error that names the field:

- `Nest<T> { value: T; next?: Nest<Set<T>> }` needs a new instance at each level at run time.
- `Holder<T> { unit: Unit<T> }`, if `Unit<A>` doesn't use `A` but its hand-written instance asks for an `Eq<A>`. `Holder.Eq` doesn't get one.

### Left out

- Type constructors (`Monad<OptionT<M>>`) and, until PEP-076, typeclasses with several parameters.
- `a.equals(b)` on a `Set` or a `Date`, which is TS2339 even with an instance.

## Errors

For `lines: Map<string, Set<Money>>`, where `Money` has no `Eq`:

```text
error TS9106: Cannot derive Eq for 'Order'
  = note: field `lines`: Eq<Map<string, Set<Money>>> uses eqMap, which needs Eq<Set<Money>>
  = note:   Eq<Set<Money>> uses eqSet, which needs Eq<Money>
  = note:   Eq<Money> — no instance in scope
  = help: Add `/** @derive(Eq) */` to Money (money.ts:3)
```

TS9052 and TS9053 name the instances, say which step decided, and give the fix that applies from [the list above](#getting-the-instance-you-want):

```text
warning TS9053: `tags` compares with eqTags, which "./tags.js" also exports, not with mySet
  = note: eqTags is for exactly Set<string>. The best match wins, however it was imported
  = help: To keep it, import eqTags by name. Other uses in this file can change too
  = help: To use mySet, declare: /** @impl */ const eqSetString: Eq<Set<string>> = mySet(eqString);

error TS9052: Two instances fit Eq<string[]> equally well
  = note: eqBag ("./bag.js") and eqBagToo ("./bag-too.js") are both for string[], and both came with an import of something else
  = help: Import the one to use by name
```

| Code           | Change                                                                                                                                                                                                                         | `typesugar fix`                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS9001, TS9106 | Show the chain, and one thing to add: the instance at its end. Name each value of the right type that has [no tag](#moving-to-the-tag)                                                                                         | Adds the tag, if one value lacks it. Otherwise adds the import of a shipped instance, or `@derive` on a type of the project, as it does today for a direct field |
| TS9107, TS9009 | The same                                                                                                                                                                                                                       | The same                                                                                                                                                         |
| TS9052         | Emitted for the first time (0.5.0 only reserves it): two instances fit, equally near, and neither is more specific. Replaces the TS9999 "Ambiguous" text and the derive's wrong "lacks Eq"                                     | None: the choice is the author's                                                                                                                                 |
| TS9011         | Only for the case still refused under [Generic code](#generic-code). Says what to add                                                                                                                                          | None                                                                                                                                                             |
| TS9012         | New: a tag that can't work. On a constant, from Wave 0: it disagrees with the type beside it, or is bare with no type beside it (an error without a code on 0.5.0). On a function, from Wave 1: it can't be a generic instance | None                                                                                                                                                             |
| TS9013         | New, a warning when declarations are built: [`removeComments` drops the tags](#moving-to-the-tag) from the `.d.ts`                                                                                                             | None                                                                                                                                                             |
| TS9053         | New, a warning: an instance that came with an import made for something else changes the answer, for a field of any type, `summon` or `implicit()`                                                                             | Imports the instance by name                                                                                                                                     |
| TS9054         | New, a [temporary](#moving-to-the-tag) warning, with a part in each of Waves 0, 1 and 2: the answer isn't the one before that wave                                                                                             | Adds the tag, where a value of the project without one was used                                                                                                  |
| TS9109         | New, a warning: a type derives `Eq` and `Hash`, and a field, primitive ones included, takes an `Eq` that isn't std's but std's `Hash`                                                                                          | None: write the `Hash` that agrees                                                                                                                               |

### Moving to the tag

**Where nothing is found, the message names what lacks a tag.** That goes for TS9001, TS9106, TS9107, and for TS9009, where `summon` still derives a copy:

```text
error TS9001: No instance found for `Eq<Item>`
  = note: byName (items.ts:5) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
  = help: Add /** @impl */ above it
```

| In scope for that type            | The message                                                        | `typesugar fix`              |
| --------------------------------- | ------------------------------------------------------------------ | ---------------------------- |
| One value without a tag           | As above                                                           | Adds the bare tag            |
| Two or more                       | Names them all: "Tag the one to use"                               | None: the author chooses     |
| A value from an installed package | "Declare it here: `/** @impl */ const itemEq: Eq<Item> = eqItem;`" | None: packages aren't edited |

**A library built with 0.5.0 or earlier** has such values in its `.d.ts`: constants that its author annotated and didn't tag, and every `derived<…>()`. The line in the last row makes one the default for a file. To share it, export that constant from a module of the project and import it by name. What the library itself does isn't affected, because it is already compiled. Its next build has the tags of its `derived` constants, and its author adds the others.

**A package of typesugar's own** can be such a library too. A project that installs `@typesugar/std` itself can have an old one beside a new `typesugar`, and then none of std's constants has a tag. There the message says to update it, and not to declare anything:

```text
error TS9001: No instance found for `Eq<Date>`
  = note: eqDate in @typesugar/std 0.5.0 has no @impl tag. This version of typesugar needs one
  = help: Update @typesugar/std to its latest version
```

**A library built with `removeComments: true`** loses its tags from the `.d.ts`, though 0.5.0 could still read its annotations. Only its author can fix that, so the build warns, once, with the first instance and the number of them:

```text
warning TS9013: removeComments drops the @impl tags of 12 exported instances from the .d.ts files, eqMoney first
  = note: A project that installs this package won't find them
  = help: Turn removeComments off, and let the bundler or minifier remove comments from the JavaScript
```

**Where something else is found, there would be no error, so TS9054 warns.** typesugar works out what the release before the change would have used, 0.5.0 in these examples, a tag or no tag. It warns wherever another instance is used now. It says nothing where 0.5.0 found none and derived one in place, with the warning TS9009:

```text
warning TS9054: This Eq<string> is now eqString. typesugar 0.5 used caseless
  = note: caseless (text.ts:3) has no @impl tag
  = help: To use it, add /** @impl */ above it
  = help: To keep eqString, declare: /** @impl */ const myEqString: Eq<string> = eqString;
```

Where the old one comes from a package, a tag can't be added, and the help says so:

```text
warning TS9054: This Eq<number> is now eqNumber. typesugar 0.5 used oldClose
 = note: oldClose in "old-library" has no @impl tag, and only its author can add one
 = help: To use it here, declare: /** @impl */ const myEqNumber: Eq<number> = oldClose;
 = help: To keep eqNumber, import it by name. Other uses in this file can change too
```

An instance that is built, such as `eqSet(eqDate)`, has no name to import. The help then gives the constant to declare.

**A help line is given only if following it does what it says.** typesugar looks the instance up again as if the line were there. No line works for an `Eq<X | undefined>` that an optional `a?: X` used, for example. A note then says which type each instance is for.

It doesn't matter how near the new instance is, or whether the old one was for the type itself:

| In the file, without a tag                                        | Goal                                          | 0.5.0      | Now                 |
| ----------------------------------------------------------------- | --------------------------------------------- | ---------- | ------------------- |
| `caseless: Eq<string>`, and an import of `eqString` by name       | `Eq<string>`                                  | `caseless` | `eqString`          |
| `eqMine: Eq<Money>`, and an import of `Money`, which derives `Eq` | `Eq<Money>`: `summon`, `===`, a derived field | `eqMine`   | `Money.Eq`          |
| `close: Eq<number>`                                               | `Eq<Color>`, an enum of numbers               | `close`    | `eqNumber`          |
| `eqMine: Eq<Money>`, where nothing else has an `Eq<Money>`        | `===`                                         | `eqMine`   | Compares references |

**It is an upgrade check, not a permanent warning.** It comes with the release that changes an answer and goes in the next minor one. The compiler can't tell a forgotten tag from one left off on purpose, so a permanent warning would nag about the second. Even in that release it is silent about a `byName` in the same file as a tagged `byPrice` or a derived `Item.Eq`: 0.5.0 called those "Ambiguous", so no program relied on `byName`. That is also why declaring the one you want in the file ends the warning. For an operator that is meant to compare references, `Object.is(a, b)` does.

**Declaring what a "To keep …" line names starts no other warning.** A constant whose value only names another instance, such as `eqText = eqString`, counts as that instance for TS9053, TS9054 and TS9109. typesugar follows the name to its declaration. So a derived `name: string` beside `eqText` still compares as it did, and says nothing. The "To use it" lines do change such a field, so TS9054 then reports it.

Two constants can't be followed, though they compare as std's do:

| Constant                                                                                                         | What it starts                                                                                                                                                  | Way out                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `eqText` from a library's `.d.ts`, imported by name. Its source says `= eqString`, the `.d.ts` only `Eq<string>` | TS9054 on a derived `name: string`, and TS9109 if the type derives `Hash` too. TS9109 stays for good, and its advice, to write a matching `Hash`, is wrong here | Declare `/** @impl */ const eqName: Eq<string> = eqString;` in the file. It is nearer, and its value can be read |
| One that is built: `const eqDays: Eq<Set<Date>> = eqSet(eqDate)`                                                 | TS9109, if a type with that field derives `Hash` too                                                                                                            | Leave it out. TS9054 goes by itself                                                                              |

**TS9054 also reports a derived field that now uses an instance which was ignored before.** Tagging `caseless` brings `summon` back to its old answer, but a derived `name: string` gets a new one. Doing nothing is a fine reply, so the message says that:

```text
warning TS9054: `name` is now compared by caseless. typesugar 0.5 ignored it
 = help: To keep the new comparison, do nothing. This warning goes in a later release
 = help: To go back to ===, remove the @impl tag from caseless. Other uses of caseless change too
```

For `Json` it says what is at stake:

```text
warning TS9054: `price` is now written by jsonMoney. typesugar 0.5 ignored it
 = note: JSON stored by an earlier version may no longer be read back
 = help: To keep the new form, do nothing. This warning goes in a later release
 = help: To go back to the old form, remove the @impl tag from jsonMoney. Other uses of jsonMoney change too
```

There is one warning for each type, and a field that TS9053 reports doesn't get this one too.

**Three waves have a part in TS9054, and they may ship in different releases:**

| Wave | What it reports                                                                           |
| ---- | ----------------------------------------------------------------------------------------- |
| 0    | Derived fields that are primitives, brands, literals, arrays or tuples, and such elements |
| 1    | Every use of a value without a tag                                                        |
| 2    | Derived `Json` and `Debug` fields of any other type, and such elements                    |

**Who skips a release that has it gets no warning about that release's changes.** The answers change without a word. The upgrade notes of each such release, and of the one after it, and the page of TS9054 say so first: stop at each release that has TS9054, clear its warnings, then go on.

**A `remove-in` marker makes sure that it goes.** Each wave marks its part (the lookup of the old answer, the message, the page and the fix) with the minor release after the one it ships in, and `pnpm run version` fails when it reaches that release with the marker still there ([#315](https://github.com/typesugar/typesugar/pull/315)).

**Wave 0's part goes only after Wave 1's release.** Suppose Wave 1 ships one release later. It asks for a tag on `caseless`, and that tag is what changes a derived `name: string`. Without Wave 0's part nothing would say so. If they ship apart, Wave 1 therefore moves that marker by a release.

## TypeScript 7

The matching takes apart types the program already has and never makes one, because PEP-072's layer has no call for it. The layer has all the [calls the prototype uses](reviews/2026-12-generic-instances/README.md#prototype) (checked in its source, not run). A question there can be a message to another process, so Wave 1 caches the answer for each type in a file.

## What it breaks, and what it costs

| Change                                                                                                                                                                                                                                                         | Who notices                                                                                                                                                                                                      | Wave |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| A primitive, brand, literal, array or tuple field, or such an element, uses the instance in scope, if it has a tag. TS9054                                                                                                                                     | Types that derive in a file with its own `Eq<string>` or the like, or that import one without knowing (TS9053). With an own `Json<string>`, **stored JSON** changes too                                          | 0    |
| A derive on a type that extends a built-in container is refused                                                                                                                                                                                                | Types whose instance was wrong                                                                                                                                                                                   | 0    |
| A long tag that disagrees with the type beside it is TS9012                                                                                                                                                                                                    | Code with the wrong type in the tag, an alias or a value without an annotation included, and a tag `FlatMap<Task>` beside `FlatMap<_TaskTag>`, which do-notation finds today                                     | 0    |
| `@derive` on a generic interface is TS9106 in Wave 0, and a function from Wave 4                                                                                                                                                                               | Code that calls `Box.Clone.clone(x)` or `Tagged.Eq.equals(x, y)`, which compiles and runs today. Until Wave 4 only a hand-written instance replaces it                                                           | 0, 4 |
| A value without a tag is never used by itself. An error, or TS9054                                                                                                                                                                                             | Code that relies on an annotation alone, its own or an installed library's, for any use: `summon`, a derive, an operator, a method, do-notation, or a class pattern in `match` with an untagged `Destructure`    | 1    |
| `===` in a generic function doesn't use an untagged constant declared there, only a parameter. TS9054                                                                                                                                                          | `const E: Eq<A> = make(); … a === b`                                                                                                                                                                             | 1    |
| An `@impl` tag on a function counts                                                                                                                                                                                                                            | Third-party functions with a tag that is ignored today                                                                                                                                                           | 1    |
| A field of an enum of numbers uses the instance for `number` of every typeclass, not only of `Eq`, `Ord` and the like: it is assignable in both directions. TS9054                                                                                             | Types with a `Color` field, in a file with a tagged `Clone<number>` or `Json<number>` of its own                                                                                                                 | 1    |
| An instance for the type itself, a generic one included, beats a nearer one that only covers the type. TS9054 where nothing else says so                                                                                                                       | A tagged `Eq<number[]>` that served `Color[]`: std's `eqArray` does now. A tagged `Eq<Set<Point>>` that served `Set<Vec>`, a type with the same fields: `eqSet` fits it, and needs an `Eq<Vec>`, so it is TS9001 | 1    |
| An optional field `a?: X` uses the `Eq<X>`, not an `Eq<X \| undefined>`. TS9054, or TS9106 with only the second                                                                                                                                                | A field that used an instance for its type with `undefined`                                                                                                                                                      | 1    |
| A derived `Clone` doesn't copy a field with the instance of a type that is only similar. TS9054                                                                                                                                                                | A field whose copy lost what the instance's type doesn't have                                                                                                                                                    | 1    |
| Where a `Codec<User, null>` is meant and only a `Codec<User, string>` is there, the call is an error about the `null`: TS9014 for an argument, TypeScript's for the result (PEP-076). `summon()` says TS9001. `codec(user, null)`, an empty argument, is right | A call that got a string where its type says null                                                                                                                                                                | 1    |
| A use above a hand-written constant is TS9001 if it may run first                                                                                                                                                                                              | A `summon` there in a callback passed to a call, which works today if the callback runs later                                                                                                                    | 1    |
| **A derived `Json` writes a field with that type's own `Json`**, and `Debug` prints it with its `Debug`. TS9054                                                                                                                                                | With a tagged `Json<Money>` that writes `"USD5"`, a `Money` field was `{"cents":5}`. **JSON already stored may no longer be read back**                                                                          | 2    |
| std's `debugArray` and `debugDate` print what a derive prints: `["a","b"]`, without the space, and `"2026-12-25T00:00:00.000Z"`, without `Date(…)`                                                                                                             | Code that compares that text                                                                                                                                                                                     | 2    |
| A derived `Debug` prints `NaN` and `Infinity`, as `debugNumber` does                                                                                                                                                                                           | Code that compares that text: a `number[]` field printed `[null,1,null]`. `Json` still writes `null`, which is all JSON has                                                                                      | 2    |
| `===` and `<` on containers use the instance, and on a `Date` whatever the file imports, where `eq/ops` or `ord/ops` is active                                                                                                                                 | Code that compares two arrays, sets or dates by reference. On a `Money[]` whose `Money` has no `Eq`, `===` is an error                                                                                           | 5    |
| `===` on a brand without an instance of its own uses the file's instance for the primitive                                                                                                                                                                     | `===` on two `Sku`s in a file with its own `Eq<string>`, where `eq/ops` is active                                                                                                                                | 5    |

**The operator change comes without a release that warns first, so what it affects was counted.** In the repo's examples and docs, and on every branch of the four case-study forks (Turf, neverthrow, dinero, remeda), one affected `===` was found: `cloned !== original` on a `number[]` in std's `showcase.ts`. It means "not the same reference", so Wave 5 changes it to `!Object.is(cloned, original)`. None is on a `Date`. No fork activates the operators. If Turf did, two more would change: one means "same reference", and one, `coord > coord` on arrays, is a bug that `Ord` would fix. The [evidence](reviews/2026-12-generic-instances/README.md#what-the-operator-change-affects) has the list.

**An instance that uses `===` on its own type calls itself**, where the operators are active: `equals: (a, b) => a === b || …` in an `Eq<Money>` never ends. That happens today for any type with an instance; Wave 5 extends it to containers. Such a shortcut has to be `Object.is(a, b)`, which the guide says; nothing reports it.

**Compile time.** Finding instances takes 0.1–2.6% of `typesugar check` on three examples, nearly all of it to read modules' exports. The prototype matched 26 goals in 19–42 ms.

## Decisions

Decided by Dean, 25 December 2026, and D9 on 27 December 2026.

| #      | Question                                                                             | Decision                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | How does a library say that `eqSet` makes an `Eq<Set<A>>` from an `Eq<A>`?           | A tag on the function, `/** @impl */`.                                                                                                                                                                                           |
| **D2** | Where are instances looked for?                                                      | One rule for every typeclass and every use, operators included: the file, its imports, the typeclass's package. `/instances` is a convention that any package can follow.                                                        |
| **D3** | Several instances fit. Which is used?                                                | The best match: the type's own over one that covers it, the more specific over the more general. Then the nearest, with the typeclass's package always last. Then an error. No falling back when the winner lacks a requirement. |
| **D4** | With `eq/ops` active, does `===` on arrays, sets, maps and records compare contents? | Yes, without a release that warns first.                                                                                                                                                                                         |
| **D5** | What does `@derive(Eq)` on `Box<T>` give?                                            | A function, itself a generic instance, that takes instances only for the parameters its fields use.                                                                                                                              |
| **D6** | Does a derived `name: string` use the file's own `Eq<string>`?                       | Yes. A primitive field is looked up like any other. The one exception is an operator written directly on primitives.                                                                                                             |
| **D7** | What about a type inside a container that nothing fits, `(string \| null)[]`?        | A derive takes it apart, as it does a field of that type. `summon` and `implicit()` don't.                                                                                                                                       |
| **D8** | Is a value written by hand ever used without a tag?                                  | "No tag, no automatic use", for constants and functions, with the short tag on functions too.                                                                                                                                    |
| **D9** | Does a `Monoid<P>` count where a `Semigroup<P>` is asked for?                        | Yes, [from Wave 5 on](#wave-5-an-instance-also-counts-for-what-its-typeclass-extends).                                                                                                                                           |

**Chosen in this PEP, not by Dean:**

- how near a type's companion is, and that a field which nothing fits is taken apart, as today
- what else is taken apart inside a container: enums, and plain objects for `Clone`, `Debug` and `Json`. Dean's D7 is about types without a name
- an instance covers a narrower primitive only if its typeclass never returns an `A`
- a brand isn't a primitive to an operator, for the reason given [above](#requirements-and-fields)
- `/instances` counts only what the typeclass's own package declares
- the long tag stays, and has to agree with the type beside it where that is a typeclass applied to something
- a `Promise` or another type of TypeScript's lib gets the warning "copied by reference" from `Clone`, as a class does
- TS9013, for a build with `removeComments`
- **a parameter `E: Eq<A>` of a generic function needs no tag**, as today: it can't be mistaken for a default, because each caller passes it. A constant inside the function needs one
- TS9054 is temporary, and also covers derived fields. Each wave's part lasts one release, except that Wave 0's stays for Wave 1's release. Wave 5 has no such warning, by D4
- a constant that only names another instance counts as that instance for the warnings
- following an alias to the alias it names, and refusing a head that is a union with `null` or `undefined`
- one form of output, a variable filled on first use
- Wave 2's formats, and `NaN` in `Debug`. The formats are those of [#312](https://github.com/typesugar/typesugar/pull/312), and no `Ord` for sets, maps and records

## Plan

| Wave                         | Size | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Stop and rethink if                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0, first PR. Tag our own** | S    | The bare tag on [85 constants](#tagging-our-own), and `eqFeature` in the guide. `effect`'s two long tags [name `EffectF`](#declaring-one). The tag types of std's eight do-notation instances (`_ArrayTag`) move to a file of their own, because they don't need a companion.                                                                                                                                                                                                                                                                                                                                                                                                                   | Nothing resolves differently: the built JavaScript of every package and the expansion of every example are the same, comments aside, but for two things. `Range.Eq` and `Range.Ord` exist at run time, because a tag gives a type of the same file a companion. And 30 more constants give TS9602, which `typesugar expand` and an editor hint show ([#318](https://github.com/typesugar/typesugar/pull/318)), when they are passed to a function, as std's others do. A test counts the untagged instances in the packages, and fails on one that isn't among the 37 listed. It runs on the result of the merge, with `main` as it is then: another pull request may add an instance meanwhile. Wave 1 runs it again. `seq:` and `par:` over an `Effect` expand as before; `par:` needs a new test for that, because no example or test has one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | A tag changes the output of an instance in any other way.                                                                                                                                                                                                                                                            |
| **0, second PR. Faults**     | M    | The [faults](#faults-found-on-the-way). Every derive looks up concrete instances for its primitive fields, brands and literals included, and for the array and tuple fields it accepts today (D6), with the typeclass's package last. An element is looked up exactly where a field of its type is: that of `string[]` now, that of `Money[]` for `Json` in Wave 2. Only lookups that 0.5.0 didn't make need a tag, so that Wave 1 doesn't take one back. An element that 0.5.0 already looks up, such as `Coin` in `Coin[]`, keeps that lookup until Wave 1. What `derived<…>()` writes gets the tag. TS9052, TS9053 and TS9054 for fields, TS9012 for a tag on a constant, TS9013 and TS9109. | Each program in that table gives the right answer, an error or a warning, as a test that fails on 0.5.0. No long tag in the repo gives TS9012, the examples of an error in the pages of TS9004 and TS9012 aside. Tests of TS9052, TS9053 and TS9054 check the text: the instances, the step that decided, and the fix. Beyond the faults, a type that derives on 0.5.0 still does, with the same answers, unless a tagged instance that isn't from the typeclass's package is in scope for one of its fields or their elements. That is tested for array and tuple fields too, with an untagged `Eq<Coin>` for a `coins: Coin[]`. For a type with neither, not declared in a function, the output is also the same text. This wave's part of TS9054 has its [`remove-in` marker](#moving-to-the-tag).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Refusing the built-in containers breaks an example or a case study that is right today, or TS9052, TS9053 or TS9054 turns up in one that has no fault.                                                                                                                                                               |
| **1. Declare, find, emit**   | L    | The rule that [nothing is used without a tag](#a-value-without-the-tag), for every use, with its [messages and fix](#moving-to-the-tag). The bare tag on functions, and std's functions tagged, with the readonly ones, `cloneSet`, `cloneMap` and `cloneRecord` added. TS9012 for functions, matching, the [order](#which-one-wins), the rest of TS9053, the output and the check for uses that run too early; for `summon`, `implicit()` and derived `Eq` and `Clone`. Place 4 for derives. Narrower primitives for `summon` and `implicit()`; `/instances`; faster `eqSet` and `eqMap`; chains and fixes. The documentation of the tag and the order.                                        | The example at the top compiles and runs, also in a project that can import only `typesugar`, and against a library built there. Two files that import each other load from each end, with the right answers, and so do the other rows of the [table](#what-is-emitted). The prototype's 167 goals, 21 refused declarations and 83 derived types are tests, without those of Wave 4. `check-corpus` passes with both checkers. Every row of [Moving to the tag](#moving-to-the-tag) is a test of the text, each row of its table of changed answers gives TS9054, and `typesugar fix` tags the constants of a project that compiled on 0.5.0, after which it gives the same answers, except the derived fields that TS9054 reports. This wave's part of TS9054 has its `remove-in` marker, and Wave 0's part has the same one. One guide section gives the order with an example for each step, why, [how to get the instance you want](#getting-the-instance-you-want) with each way as a tested example, and the three limits. The [pages that say an annotation is enough](reviews/2026-12-generic-instances/README.md#instances-without-a-tag) say otherwise. The upgrade notes and TS9054's page say to stop at each release that has the warning. The guide for library authors says to leave `removeComments` off. The error pages link to these, and `AGENTS.md` has the short version. | `typesugar check` asks the type checker over 10% more questions on `fp-domain` (12,999 before this wave) or `rest-api` (5,247), or an existing program resolves to another instance for a reason other than a missing tag. The [evidence](reviews/2026-12-generic-instances/README.md#measurements) has the command. |
| **2. The other derives**     | L    | `Hash`, `Ord`, `Show`, `Debug` and `Json` look up instances for all their fields, with TS9054. Today they look up none, and `Hash` and `Show` decide from the field type's text. std gains the [missing instances](#the-other-derives). `Debug` prints `NaN` and `Infinity`.                                                                                                                                                                                                                                                                                                                                                                                                                    | Each derives on each container that has an instance, tested by round trip (`Json`) and by "equal means equal hash". No derive reads a type's text to decide. A `Json` field that changes gives the TS9054 about stored JSON. This wave's part of TS9054 has its `remove-in` marker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | A derive's output changes for a type that derives today, unless an instance that isn't from the typeclass's package is in scope for one of its fields. `NaN` and `Infinity` in `Debug` don't count.                                                                                                                  |
| **3. Packages and guides**   | M    | fp's and `math`'s instances tagged and exported. Guides, `AGENTS.md` and the error pages for the rest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Fields of `Option<string>`, `Either<string, number>` and an alias of each derive `Eq`, optional ones too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | An instance of fp's or `math`'s can't be found without a rule of its own.                                                                                                                                                                                                                                            |
| **4. Generic code**          | L    | Instances from a function's parameters, derives on generic interfaces (D5), `derived` in generic functions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | The table under [Generic code](#generic-code) is tested, in one file and across two, transformed in either order, and against a built `.d.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | A type's used parameters come out differently from its source and from its `.d.ts`.                                                                                                                                                                                                                                  |
| **5. Operators**             | M    | `===` and `<` use the one lookup rule: generic instances (D4), place 4 (D2) and narrower primitives, for brands. Between typeclasses they take the best match and then the nearest too, instead of "Ambiguous operator" wherever two have an instance. An instance [also counts for each typeclass that its own one extends](#wave-5-an-instance-also-counts-for-what-its-typeclass-extends) (D9), for every use.                                                                                                                                                                                                                                                                               | `===` on `Set<number>` and on a `Date` compares contents with `eq/ops` active, wherever `Eq` is imported from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The count above, repeated, finds more than a few `===` that mean "same reference".                                                                                                                                                                                                                                   |

Dean has approved building Waves 0 to 3 once this PEP is merged. They answer the benchmark's problem. Waves 4 and 5 each need a separate yes. No earlier wave needs their code, but **Wave 0 takes away something that only Wave 4 gives back**: the instances derived on generic interfaces, such as `Box.Clone.clone(x)`. In between, only a hand-written instance replaces them.

**Wave 0 is two pull requests, our own tags first**, so that `main` never has a lookup that takes only tagged instances while its own lack the tag. The first changes no answers, which one comparison of the built packages can show, and no code of the engine. The second is what needs a careful review. Functions get their tag in Wave 1, because 0.5.0's code warns that a tag on a function is ignored.

**Between Waves 0 and 1**, `summon` can still say "Ambiguous" where a derived field of the same type resolves, with TS9053.

### Wave 5: an instance also counts for what its typeclass extends

Decided by Dean, 27 December 2026 (D9).

**An instance counts for each typeclass that its own one extends**, a `Monoid<P>` for a `Semigroup<P>` and an `Ord<P>` for an `Eq<P>`. An instance of the typeclass itself is the better match. Two that fit equally well and are equally near are an error, such as a `Monad<F>` and a `Traverse<F>` where a `Functor<F>` is asked for.

Until then only the typeclass that is asked for is looked at. Beside a hand-written `Monoid<P>`, `summon<Semigroup<P>>()` derives a second instance from the fields of `P`, with TS9009. With only an `Ord<P>`, `v === w` compares references without a message, while `v <= w` uses the `Ord`.

**It also ends a second lookup.** For some instances only their own members say what they are for, because the tag can't be read as a type. Today a lookup of its own finds those, after all the others, and with an order of its own: the file, then the imports. From Wave 5 on they compete as every other instance does, by the best match and then by place. That changes answers: one for exactly this type is then taken before one that only covers it, and two that are equal in both are TS9052. So it belongs to the wave that changes answers.

It is built with Wave 5, as operators get the common lookup there, and Wave 5 still needs its own yes. **A small pull request before it improves the messages**: TS9009, TS9001 and TS9106 name the instance that was passed over, and `===` and `!==` warn where a type has only an instance of a typeclass that extends `Eq`. Wave 5 takes these messages out again, because the rule makes them unnecessary.

### The other derives

**Wave 2's first commit changes no behaviour: a method that an instance offers is no longer passed around as an extension.** An import can be an `@extension`, which is the function to call, or an instance, which only says that there is such a method while the lookup finds what runs. Today both are a `StandaloneExtensionInfo`, and an optional field `offers` tells them apart. A reader that doesn't test it writes a call of the wrong function. They become one list whose items are either an extension or an offer, told apart by a `kind`, so that such a reader doesn't compile. It stays one list, because the two are compared with each other: for the "ambiguous" error, and for one declaration that is imported twice. The readers are `chooseExtensionMatch` and `extensionImportUses`, `scanImportsForExtension` with the cache in `transformer.ts`, `rewriting.ts`, `method-sugar.ts`, `function-calls.ts`, `left-method-calls.ts`, `rewritten-syntax.ts` and the suppression rules. [#355](https://github.com/typesugar/typesugar/pull/355) changes some of them too and goes in first.

Wave 2's instances for containers:

|         | Array                                  | `Set`                         | `Map`                                 | `Record`           |
| ------- | -------------------------------------- | ----------------------------- | ------------------------------------- | ------------------ |
| `Hash`  | `hashArray`                            | `hashSet`                     | `hashMap`                             | `hashRecord`       |
| `Json`  | `jsonArray`                            | New: an array of the elements | New: an array of `[key, value]` pairs | New: an object     |
| `Debug` | `debugArray`, printed as a derive does | New: as the array             | New: as the array of pairs            | New: as the object |
| `Show`  | `showArray`                            | New: as the array             | New: as the array of pairs            | New: as the object |
| `Ord`   | `ordArray`                             | None                          | None                                  | None               |

`Json` and `Debug` give what a derive on `main` writes, since [#312](https://github.com/typesugar/typesugar/pull/312). What a derived `Json` refuses there stays refused, such as `Set<string> | string[]`. A set, map or record has no order that everyone would expect, so `@derive(Ord)` on a type with one stays TS9106 until someone writes the `Ord`.

### Special cases that can become general

Two rules hold for a fixed list today, and no wave replaces them:

- **Built-in types keep their own methods.** `isBuiltinMethodReceiver` lists 19 global types, such as `Array` and `Map`, whose methods no active typeclass syntax replaces. The general rule would be: a type that TypeScript's default library declares.
- **`Eq` and `Hash` have to agree.** TS9109 knows std's two typeclasses. A tag on a typeclass could say which other one it has to agree with, for a user's own pair too.

## Risks

- **An instance is chosen that the reader didn't expect.** TS9053 reports the case that nobody asked for. `typesugar expand` and the variable's name show the rest.
- **`Eq` on large containers is slow if keys aren't found by `has()`.** A derive hides that. The guide points to the `Hash`-based sets in `collections`.
- **A forgotten tag can be silent.** Someone writes `const caseless: Eq<string>` without it, and a derive uses std's `eqString`. TS9054 only catches this in the release that brings the rule. After that it is what "no tag, no automatic use" means, and `typesugar expand` shows which instance was used. A misspelt tag is no tag, so it is the same.
- **A wrong long tag beside a type such as `OptionMonad`, or an object literal without an annotation, registers a wrong instance, with no message.** There is nothing to compare it with. 0.5.0 has the same gap.
- **`Eq` and `Hash` can disagree.** TS9109 sees a derived pair. It doesn't see a hand-written `Eq<Money>` beside a derived `Hash<Money>`. The guide says to write both.
- **The prototype isn't the engine.** It finds, matches and chooses, for fields too, on TypeScript 5.9's checker. The output was written by hand and run. `watch`, a built `.d.ts` and the TypeScript 7 layer weren't tried.

## Alternatives

- **A typed constant stays an instance without the tag**, as in 0.5.0. Less to write, but a second comparison for a type is then "Ambiguous" as soon as both are in scope, and the only way out is to write the constant in an unusual form.
- **A release that warns before the rule changes.** One more release in which both rules hold. TS9054 gives the same message in the release that switches, and `typesugar fix` adds the tags.
- **A table of built-in containers in the compiler.** It would be the least work (S), and it could inline the comparison. But it decides by name what a type is, which the repo's rules forbid, does nothing for `Option`, and ignores a user's own `Eq<Set<A>>`.
- **Users write each instance.** It caused the extra turns in the benchmark, and importing two modules that each have an `Eq<Set<string>>` is ambiguous.
