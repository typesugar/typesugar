# PEP-073: Generic Instances

**Status:** Draft. D1–D6 decided by Dean on 25 December 2026; [two questions](#open-questions) are open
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

const eqSet_eqString = /*#__PURE__*/ eqSet(eqString);
const eqMap_eqString_eqNumber = /*#__PURE__*/ eqMap(eqString, eqNumber);

namespace Product {
  export const Eq = {
    equals: (a: Product, b: Product): boolean =>
      a.name === b.name &&
      eqSet_eqString.equals(a.tags, b.tags) &&
      eqMap_eqString_eqNumber.equals(a.stock, b.stock),
  };
}
```

Today it stops with TS9106, "Set<string> lacks Eq", even with `eqSet` imported.

The declaration is a tag on a function that `@typesugar/std` already has:

```typescript
/** @impl Eq<Set<A>> */
export function eqSet<A>(E: Eq<A>): Eq<Set<A>> { … }
```

This is a **generic instance**. `Eq<Set<A>>` is its **head** and `Eq<A>` its **requirement**. Scala writes it `given [A](using Eq[A]): Eq[Set[A]]`, Haskell `instance Eq a => Eq (Set a)` and Rust `impl<T: Eq> Eq for Set<T>`.

The rules follow one principle of Dean's: no special rules unless strictly necessary. His six [decisions](#decisions) are built in. Two rules gave a result he should see before Wave 1 starts: the [open questions](#open-questions).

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

Wave 0 fixes these, except the loss in `Debug` and `Json`, which waits until Wave 2 has instances to offer.

| Fault                                                                                         | Smallest code                                                          | Result                                                                                  |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A derive ignores an instance in scope for a primitive, an array or a tuple                    | An `Eq<string>` that ignores case; `@derive(Eq)` on `{ name: string }` | "A" and "a" differ, though `summon<Eq<string>>()` calls them equal                      |
| A type that extends a built-in container is compared by its size                              | `@derive(Eq) interface Tags extends Set<string> {}`                    | Two sets of one element are always equal. The derived `Clone` is `{ ...a }`             |
| Derived `Eq` skips holes in arrays                                                            | `[, 1]` and `[0, 1]` in a `number[]` field                             | Equal. `eqArray(eqNumber)` says not equal                                               |
| `Debug` and `Json` accept a `Set` and lose its contents                                       | `@derive(Debug, Json)` on `{ tags: Set<string> }`                      | Prints `P { tags: {} }`. Writes `{"tags":{}}`, and reads back a plain object as a `Set` |
| `Clone`, `Debug`, `Json`, and an `Eq` that no field needs `T` for, accept a generic interface | `@derive(Clone)` on `Box<T>`                                           | Copies `T` by reference. The `.d.ts` says `Box` with no argument, which is TS2314       |
| A derive reports two matching instances as none                                               | Two `Eq<Set<string>>` in the file                                      | "Set<string> lacks Eq". `summon` says "Ambiguous"                                       |
| A derive on an interface in a function writes a `namespace` there                             | `@derive(Eq)` on an interface in a function                            | `check --strict` gives TS1235                                                           |
| `@impl` on a type that isn't a plain name warns about a companion                             | `/** @impl Eq<Set<string>> */ const eqTags …`                          | "no 'Set<string>.Eq' companion generated"                                               |

**The test for a built-in container**: a base of the type, or a member of its intersection, is declared in TypeScript's own lib and has a method. What it holds is only reachable through methods, so the derive is refused, with the advice to make it a field. `Error` has none there and isn't refused.

## Declaring one

`@impl` on a function declaration makes it a generic instance. Calling `eqSet(eqString)` by hand still works.

**The return type is what typesugar reads**, because it is a real type and stays in a published `.d.ts`. The tag must say the same, as it does on a `const`. A mismatch, or no written return type, is an error.

A tagged function must meet these rules, or it is a new error, **TS9012**, at the tag. Each example is refused:

| Rule                                                                                       | Refused                                                                  | Why                                                                                                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Every parameter is a typeclass applied to one of the function's own type parameters        | `eqBoxBy<A>(f: (a: A, b: A) => boolean)`; `eqBoxOfSet<A>(E: Eq<Set<A>>)` | typesugar can only pass instances, and [resolution has to end](#recursion)                                         |
| Each of those type parameters occurs in the head                                           | `eqBox<A, B>(E: Eq<B>): Eq<Box<A>>`                                      | Nothing would say what `B` is                                                                                      |
| The head is a named type, an array or a tuple                                              | `Eq<A>`; `Eq<{ v: A }>`                                                  | A bare `A` fits every type, itself included. `{ v: A }` has nothing to match by identity                           |
| A constraint is either free of the other type parameters or is one of them (`B extends A`) | `V extends Record<K, number>`                                            | Checking it needs `Record<K, number>` with `K` filled in, and [the checker layer can't make a type](#typescript-7) |

A function can have several requirements, from different typeclasses, or none (`monoidArray<A>()`). One may have an `= implicit()` default.

**A function without the tag is never used.** Its signature isn't enough to tell: fp's `Option` has three functions that return `Monoid<Option<A>>`. When one in scope has the right return type but no tag, the TS9001 and TS9106 note names it.

What happens to the existing functions:

| Package                 | Change                                                                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `std`                   | Tag the 15 container functions (`eqSet`, `hashMap`, `ordArray` and so on) and the pair and triple ones. Add the ones for `ReadonlySet`, `ReadonlyMap`, `readonly A[]` and `[A, B]`, which are other types                                                                      |
| `fp`                    | `Option.getEq` and the others are members of an object, where the scan doesn't look. Export each as a tagged function (`eqOption`), and retire the member the [PEP-070](PEP-070-one-form-per-feature.md) way. Its `eqArray` and `ordArray` stay untagged, because std has them |
| `math`                  | Tag those without a value parameter, such as `fixedEq<N>()` and `moneyEq<C>()`. `moneyNumeric<C>(currency: C)` needs a value, so it can't be one                                                                                                                               |
| `collections`, `effect` | None. See [left out](#left-out)                                                                                                                                                                                                                                                |

## Finding one

**There is one lookup rule**, for every typeclass and every use: a derive, `summon`, `implicit()` and operators. For a goal such as `Eq<Set<string>>`, typesugar collects the instances that fit it, concrete and generic, from four places, the nearest first:

1. the file
2. the names it imports
3. the other exports of the modules it imports
4. the package that declares the typeclass

A type's own companion, `Money.Eq`, is found through the type, and is as near as the type's name is. If the file doesn't have the name, it counts as place 4.

Place 4 is what makes the example at the top work: `typesugar` re-exports the `Eq` type but not std's instances. Today `summon` and `implicit()` look there, and derives and operators don't. So with `eq/ops` active, `===` on two `Date`s compares contents if the file imports the `Eq` type from `@typesugar/std`, and references if it imports it from `typesugar`.

### Which instances fit

A generic instance fits if its head can be made the goal by filling in its type parameters. The two types are walked together. At each step:

1. A type parameter of the function takes whatever type is opposite it. If it has one already, they must be the same type. Its constraint must hold.
2. Two uses of one alias match if their arguments match.
3. Two uses of one generic interface or class, `Set` and arrays included, match if their arguments match. So do two tuples of the same shape, whatever their labels (`[key: string, count: number]`), by the test `one-type.ts` has now.
4. A `Record<K, V>` head also matches a plain index signature, `{ [sku: string]: number }`. An instance for a concrete `Record` already does.
5. Anything else must be the same type.

"The same" means the checker's own symbol or type object, never a printed name. So `type Tags = Set<string>` matches, and a user's own `Set2<A>` doesn't.

A concrete instance fits its own type, and also **covers** two kinds of others:

- **A type with the same fields** and another name, as today.
- **A narrower primitive**: a type whose values are all of one primitive (a literal, an enum, a branded or template string, a union of those), if the typeclass never returns an `A`. So `Eq<string>` serves `Set<"s" | "m">`, which nothing does today. `Eq`, `Hash`, `Ord`, `Show` and `Debug` allow it; `Clone` and `Json` don't.

### Which one wins

1. **The nearest**, by the list above.
2. **At one distance, the more specific.** An instance is more specific than another if the other fits its head too, and not the reverse. A concrete one is the most specific case.
3. **Otherwise TS9052**, which names both.

**The winner is final.** If one of its requirements is missing, that is an error, not a reason to try the next.

| In scope                                                                                | Goal                      | Used                                        |
| --------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------- |
| The file's own generic `Eq<Set<A>>`; an imported `Eq<Set<string>>`                      | `Eq<Set<string>>`         | The file's own, with an `Eq<string>`        |
| `Eq<Pair<A, B>>`, `Eq<Pair<A, string>>` and `Eq<Pair<number, string>>`, all in the file | `Eq<Pair<Date, string>>`  | The second                                  |
| `Eq<Row<A, string>>` and `Eq<Row<string, B>>`, both in the file                         | `Eq<Row<string, string>>` | TS9052: neither is more specific            |
| `Eq<Deep<A>>` and `Eq<Deep<Set<A>>>`, both in the file; `Money` has no `Eq`             | `Eq<Deep<Set<Money>>>`    | The second, so an error: `Money` lacks `Eq` |

The way out of TS9052 is to say which: import the one you want by name, or declare a concrete one in the file, `/** @impl Eq<Row<string, string>> */ const … = eqRow(…)`.

**TS9053 warns when an import made for something else changes the answer.** Someone adds `import { helper } from "./tags.js"`, and that module also exports an `Eq<Set<string>>` or an `Eq<string>`. The instance used came from there (place 3), and without that module's other exports another would be used. Importing the instance by name ends the warning. The module that declares the type isn't something else: `import { Color }` may bring `eqColor` without a warning.

### Requirements and fields

**A requirement is a new goal**, resolved where the instance is used, not where `eqSet` is declared. std can't know `Money`; the file that uses `Set<Money>` can.

**So is each field of a derived type**, whatever its type and whichever typeclass is derived. A `name: string` uses the `Eq<string>` that `summon` would find, one that ignores case for example. When std's own is found, or none, the output stays a plain `===`, as today. The same goes for arrays.

**A field that nothing fits is taken apart**, as today: a tuple into its elements, `string | null` into `string` and `null`.

**One exception: an operator on two primitives is never replaced.** The file's `Eq<string>` is itself written with `===`, and would call itself.

### When the typeclass's package can't be imported

With pnpm and only `typesugar` installed, the user's file can't import `@typesugar/std`, and even `summon<Eq<Date>>()` gives TS9001. So any package that re-exports typeclasses can have an **`/instances` entry** that re-exports their instances:

- Where the file can't import the typeclass's own package, place 4 is `<package>/instances` of each package the file does import. Emitted code imports from there.
- The package's main type file has to mention the entry, `export type {} from "./instances.js"`. Otherwise it isn't part of the user's program, and the checker can't read it.

`typesugar/instances` is the first. Nothing in typesugar names it.

## Recursion

**A requirement is always about a part of the goal's type**, the part that a type parameter took. `Eq<Map<string, Set<Money>>>` leads to `Eq<string>` and `Eq<Set<Money>>`, and then to `Eq<Money>`. Except in recursive aliases, the parts get smaller, so this ends.

**Recursive interfaces work.** For `Tree { children: Set<Tree> }`, the goal `Eq<Set<Tree>>` leads to `Eq<Tree>`, which is `Tree.Eq`, the instance being derived. It is [filled on first use](#what-is-emitted), so in derived methods the order of declarations doesn't matter.

**`summon`, `implicit()` and operators run where they are written**, perhaps before an instance below them has its value. Today's check for that, `companionAssignedBefore`, will cover requirements and hand-written constants too:

| Declared below the use                              | Result                                                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A derived type, asked for directly: `Eq<Tree>`      | As today. `summon` and `implicit()` derive a copy, with TS9009. An operator gives TS9001                             |
| A derived type, as a requirement: `Eq<Set<Tree>>`   | TS9001: move the declaration up                                                                                      |
| A hand-written constant that the emitted code reads | TS9001. Today it passes `check` and throws at load. Where the instance is inlined, as `===` often is, it still works |

**A recursive type alias can be a part of itself, or have parts that grow.** Both are errors that show the chain:

| Type                            | Found by                                           | Message says                                                                                |
| ------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `type Loop = Map<string, Loop>` | The goal comes up again while it is being resolved | `Eq<Loop>` needs itself. Make the map a field: `interface Node { kids: Map<string, Node> }` |
| `type Grow<A> = Set<Grow<A[]>>` | 32 levels, and the type still grows                | The type has no end                                                                         |

Resolution stops at the first failure, so a `Map` that grows on both sides also takes 32 steps.

## What is emitted

One variable for each distinct instance: two fields of type `Set<string>`, or a derive and a `summon`, share it. What it is made from decides its form:

| Made from                                                                                                                                 | Emitted                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Instances from packages only, each imported from a package directly                                                                       | A constant after the imports: `const eqSet_eqString = /*#__PURE__*/ eqSet(eqString);` |
| Anything else: a companion, a hand-written instance, a tagged function of the project's, or std's `eqSet` through a module of the project | A variable, filled on first use                                                       |

The second form, for `A { n: number; bs: Set<B> }`, with `notEquals` left out:

```typescript
let eqSet_B: Eq<Set<B>> | undefined;

namespace A {
  export const Eq = {
    equals: (a: A, b: A): boolean => a.n === b.n && (eqSet_B ??= eqSet(B.Eq)).equals(a.bs, b.bs),
  };
}
```

**Why not a constant?** Say `B { n: number; as: Set<A> }` is in another file. The two files import each other, so one runs while the other's companion is still undefined. With constants, loading throws a `TypeError` from either end. The second form is right from both.

A package can't import the project, so what a file imports from one directly is ready before the file runs. Through a module of the project it may not be: if `barrel.ts` re-exports std's `eqSet` and also `model.ts`, which imports `eqSet` from the barrel, a constant in `model.ts` is made too early and the first comparison throws. A linked workspace package counts as the project.

- **Placement.** The variable goes at the start of the innermost block that declares something it uses: the module, or a function if the type is local to it.
- **Not exported**, so not in the `.d.ts`. The tag on a library's `eqSet` does stay in its `.d.ts`.
- **An unused one costs nothing.** Bundlers drop both forms.
- **Arrays stay in place** in derived code when the instance found is std's own, as do the containers that a derived `Clone` copies. The in-place code must agree with that instance, holes included.
- **Caching and `watch`.** As today, derived code that refers to an instance in scope isn't cached, and a function read from another file is recorded (`recordCrossFileRead`).

**Run-time cost.** The two forms cost the same, within the noise: 105 and 104 ns to compare two sets of three strings. A loop written by hand takes 12 ns, because `eqSet` allocates two arrays even when nothing is left over. Wave 1 fixes that in `eqSet` and `eqMap`.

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

- Type constructors (`Monad<OptionT<M>>`) and typeclasses with several parameters.
- `Eq<string | null>` as an element (`Set<string | null>`). It needs a hand-written instance, except as [Q2](#q2-what-about-a-type-inside-a-container-that-nothing-fits) decides.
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

And when an import changes a field:

```text
warning TS9053: `name` compares with eqAnyCase, which "./text.js" also exports, not with ===
  = help: To keep it, import eqAnyCase by name. To compare with ===, import eqString by name
```

| Code           | Change                                                                                                                                                                                   | `typesugar fix`                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| TS9001, TS9106 | Show the chain, and one thing to add: the instance at its end                                                                                                                            | Adds the import of a shipped instance, or `@derive` on a type of the project, as it does today for a direct field |
| TS9107         | The same chain                                                                                                                                                                           | The same                                                                                                          |
| TS9052         | Emitted for the first time (it is reserved today): two instances fit, equally near, and neither is more specific. Replaces the TS9999 "Ambiguous" text and the derive's wrong "lacks Eq" | None: the choice is the author's                                                                                  |
| TS9011         | Only for the case still refused under [Generic code](#generic-code). Says what to add                                                                                                    | None                                                                                                              |
| TS9012         | New: a tagged function that can't be a generic instance                                                                                                                                  | None                                                                                                              |
| TS9053         | New, a warning: an instance that came with an import made for something else changes the answer, for a field of any type, `summon` or `implicit()`                                       | Imports the instance by name                                                                                      |
| TS9109         | New, a warning: a type derives `Eq` and `Hash`, and a field, primitive ones included, takes an `Eq` that isn't std's but std's `Hash`                                                    | None: write the `Hash` that agrees                                                                                |

## TypeScript 7

The matching takes apart types the program already has and never makes one, because PEP-072's layer has no call for it. The layer has all the [calls the prototype uses](reviews/2026-12-generic-instances/README.md#prototype) (checked in its source, not run). A question there can be a message to another process, so Wave 1 caches the answer for each type in a file.

## What it breaks, and what it costs

| Change                                                                                                                         | Who notices                                                                                                                                                                                                            | Wave |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| A primitive, array or tuple field uses the instance in scope                                                                   | Types that derive in a file with its own `Eq<string>` or the like, or that import one without knowing (TS9053)                                                                                                         | 0    |
| Two equally near instances for such a field are TS9052                                                                         | A file that imports the `Eq` type from `@typesugar/std`, and a module that also exports an `Eq<string>`: both are place 3, so each derived `string` field is an error until one is imported by name. It compiles today | 0    |
| A derive on a type that extends a built-in container is refused                                                                | Types whose instance was wrong                                                                                                                                                                                         | 0    |
| `@derive` on a generic interface is TS9106 in Wave 0, and a function from Wave 4                                               | Code that calls `Box.Clone.clone(x)` or `Tagged.Eq.equals(x, y)`, which compiles and runs today. It has no replacement but a hand-written instance until Wave 4                                                        | 0, 4 |
| A nearer generic instance beats a farther concrete one                                                                         | A file that imports `eqSet` by name and gets an `Eq<Set<string>>` through another import: it uses `eqSet(eqString)` from then on, with no message                                                                      | 1    |
| An `@impl` tag on a function counts                                                                                            | Third-party functions with a tag that is ignored today                                                                                                                                                                 | 1    |
| A use above a hand-written constant is TS9001 if it may run first                                                              | A `summon` there in a callback passed to a call, which works today if the callback runs later                                                                                                                          | 1    |
| `Debug` and `Json` use instances for `Set` and `Map` fields, and are refused without one                                       | Code that lost the contents without knowing                                                                                                                                                                            | 2    |
| `===` and `<` on containers use the instance, and on a `Date` whatever the file imports, where `eq/ops` or `ord/ops` is active | Code that compares two arrays, sets or dates by reference. On a `Money[]` whose `Money` has no `Eq`, `===` is an error                                                                                                 | 5    |

**The operator change comes without a release that warns first, so what it affects was counted.** In the repo's examples and docs, and on every branch of the four case-study forks (Turf, neverthrow, dinero, remeda), one affected `===` was found: `cloned !== original` on a `number[]` in std's `showcase.ts`. It means "not the same reference", so Wave 5 changes it to `!Object.is(cloned, original)`. None is on a `Date`. No fork activates the operators. If Turf did, two more would change: one means "same reference", and one, `coord > coord` on arrays, is a bug that `Ord` would fix. The [evidence](reviews/2026-12-generic-instances/README.md#what-the-operator-change-affects) has the list.

**An instance that uses `===` on its own type calls itself**, where the operators are active: `equals: (a, b) => a === b || …` in an `Eq<Money>` never ends. That happens today for any type with an instance; Wave 5 extends it to containers. Such a shortcut has to be `Object.is(a, b)`, which the guide says; nothing reports it.

**Compile time.** Finding instances takes 0.1–2.6% of `typesugar check` on three examples, nearly all of it to read modules' exports. The prototype matched 26 goals in 30 ms.

## Decisions

Decided by Dean, 25 December 2026.

| #      | Question                                                                             | Decision                                                                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | How does a library say that `eqSet` makes an `Eq<Set<A>>` from an `Eq<A>`?           | A tag on the function, `/** @impl Eq<Set<A>> */`. A function without it is never used.                                                                                    |
| **D2** | Where are instances looked for?                                                      | One rule for every typeclass and every use, operators included: the file, its imports, the typeclass's package. `/instances` is a convention that any package can follow. |
| **D3** | Two instances fit. Which is used?                                                    | The nearest; at one distance, the more specific; otherwise an error. No falling back when the winner lacks a requirement.                                                 |
| **D4** | With `eq/ops` active, does `===` on arrays, sets, maps and records compare contents? | Yes, without a release that warns first.                                                                                                                                  |
| **D5** | What does `@derive(Eq)` on `Box<T>` give?                                            | A function, itself a generic instance, that takes instances only for the parameters its fields use.                                                                       |
| **D6** | Does a derived `name: string` use the file's own `Eq<string>`?                       | Yes. A primitive field is looked up like any other. The one exception is an operator written directly on primitives.                                                      |

## Open questions

Each is a rule above that breaks code which is right today. The rules are written, and prototyped, as decided; the recommendations are prototyped as options. Wave 0 needs neither answer. Wave 1 needs both.

### Q1. May a nearer instance for another type beat the type's own?

```typescript
import { Color } from "./color.js"; // enum Color, with an exported eqColor: Eq<Color>
/** @impl Eq<number> */ const eqClose: Eq<number> = …;

summon<Eq<Color>>(); // 0.5.0: eqColor. Nearest wins: eqClose
```

`eqClose` covers `Color`, because an enum's values are numbers, and it is nearer. The same happens with a branded `Sku` beside the file's own `Eq<string>`, and with two interfaces that have the same fields. No message appears.

| Answer                                                                                      | Effect                                                                                                                                                                |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A covering instance is used only when none is written for the type itself** (recommended) | What 0.5.0 does. One more step before "the nearest wins"                                                                                                              |
| Nearest wins, as decided                                                                    | No extra step. A type's own instance can be replaced from outside it, without a word                                                                                  |
| An instance never covers another type                                                       | The simplest rule, but `Set<"s" \| "m">` and an enum field then need their own instances, and code that shares one between types with the same fields stops compiling |

### Q2. What about a type inside a container that nothing fits?

```typescript
/** @derive(Eq) */
interface Row {
  cells: (string | null)[]; // 0.5.0: compares each cell with ===. By the rules: an error
}
```

`eqArray` wins for the field, and lacks an `Eq<string | null>`, which is an error by D3. Today the derive takes the whole field apart. `[string, number, boolean, string][]` and `(string | number)[]` fail the same way, and so do `Color[]` with `Clone` and `("s" | "m")[]` with `Json`.

| Answer                                                                                       | Effect                                                                                                                    |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **In a derive, a requirement that nothing fits is taken apart, as a field is** (recommended) | All of these keep working, and `Set<string \| null>` starts to. `summon<Eq<(string \| null)[]>>()` stays TS9001, as today |
| An error, as decided                                                                         | These types stop compiling until someone writes an instance                                                               |
| std gets generic instances for `A \| null` and tuples of every length                        | No rule in the engine, but a head that is a union needs new matching rules, and `(string \| number)[]` still fails        |

## Plan

| Wave                       | Size | What                                                                                                                                                                                                                                                                                                                                                                                                                                          | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                       | Stop and rethink if                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Faults**              | M    | The [faults](#faults-found-on-the-way), except `Debug` and `Json`. Every derive looks up concrete instances for its primitive fields, and for the array and tuple fields it accepts today and their elements (D6). TS9052 and TS9053 for fields, and TS9109.                                                                                                                                                                                  | Each program in that table gives the right answer or an error, as a test that fails on 0.5.0. Output doesn't change for a file with no instance of its own for a primitive, an array or a tuple.                                                                                                                                                                                                                                                | Refusing the built-in containers breaks an example or a case study that is right today, or TS9052 or TS9053 turns up in one that has no fault.                                                                                                                                                                                      |
| **1. Declare, find, emit** | L    | TS9012, matching, the rules for which one wins, the rest of TS9053, both forms of output and the check for uses that run too early; for `summon`, `implicit()` and derived `Eq` and `Clone`. Place 4 for derives. std's functions tagged, with the readonly ones, `cloneSet`, `cloneMap` and `cloneRecord` added; narrower primitives; `/instances`; faster `eqSet` and `eqMap`; chains and fixes. Operators don't see generic instances yet. | The example at the top compiles and runs, also in a project that can import only `typesugar`, and against a library built there. Two files that import each other load from each end, with the right answers, and so does a file that gets `eqSet` through a barrel that re-exports it. The prototype's 92 goals, seven refused declarations and 47 derived types are tests, without those of Wave 4. `check-corpus` passes with both checkers. | `typesugar check` asks the type checker over 10% more questions on `fp-domain` (11,344 on 0.5.0) or `rest-api` (3,571), or an existing program resolves to another instance for a reason [not listed](#what-it-breaks-and-what-it-costs). The [evidence](reviews/2026-12-generic-instances/README.md#measurements) has the command. |
| **2. The other derives**   | L    | `Hash`, `Ord`, `Show`, `Debug` and `Json` look up instances for all their fields, instead of deciding from the field type's text. std gains their missing instances for `Set`, `Map` and `Record`. In the same release, `Debug` and `Json` refuse a container without one.                                                                                                                                                                    | Each derives on each container, tested by round trip (`Json`) and by "equal means equal hash". No derive reads a type's text to decide.                                                                                                                                                                                                                                                                                                         | Output for fields without containers changes.                                                                                                                                                                                                                                                                                       |
| **3. Packages and guides** | M    | fp's and `math`'s instances tagged and exported. Guides, `AGENTS.md` and the error pages.                                                                                                                                                                                                                                                                                                                                                     | `Option<string>` and `Either<string, number>` fields derive `Eq`.                                                                                                                                                                                                                                                                                                                                                                               | An instance of fp's or `math`'s can't be found without a rule of its own.                                                                                                                                                                                                                                                           |
| **4. Generic code**        | L    | Instances from a function's parameters, derives on generic interfaces (D5), `derived` in generic functions.                                                                                                                                                                                                                                                                                                                                   | The table under [Generic code](#generic-code) is tested, in one file and across two, transformed in either order, and against a built `.d.ts`.                                                                                                                                                                                                                                                                                                  | A type's used parameters come out differently from its source and from its `.d.ts`.                                                                                                                                                                                                                                                 |
| **5. Operators**           | S    | `===` and `<` use generic instances (D4) and look in place 4 (D2).                                                                                                                                                                                                                                                                                                                                                                            | `===` on `Set<number>` and on a `Date` compares contents with `eq/ops` active, wherever `Eq` is imported from.                                                                                                                                                                                                                                                                                                                                  | The count above, repeated, finds more than a few `===` that mean "same reference".                                                                                                                                                                                                                                                  |

Dean has approved building Waves 0 to 3 once this PEP is merged. They answer the benchmark's problem. Waves 4 and 5 each need a separate yes, and nothing in Waves 0 to 3 depends on them.

## Risks

- **An instance is chosen that the reader didn't expect.** A nearer generic one beats a farther concrete one with no message. `typesugar expand` and the variable's name show it.
- **`Eq` on large containers is slow if keys aren't found by `has()`.** A derive hides that. The guide points to the `Hash`-based sets in `collections`.
- **`Eq` and `Hash` can disagree.** TS9109 sees a derived pair. It doesn't see a hand-written `Eq<Money>` beside a derived `Hash<Money>`. The guide says to write both.
- **The prototype isn't the engine.** It finds, matches and chooses, for fields too, on TypeScript 5.9's checker. The output was written by hand and run. `watch`, a built `.d.ts` and the TypeScript 7 layer weren't tried.

## Alternatives

- **A table of built-in containers in the compiler.** It would be the least work (S), and it could inline the comparison. But it decides by name what a type is, which the repo's rules forbid, does nothing for `Option`, and ignores a user's own `Eq<Set<A>>`.
- **Users write each instance.** It caused the extra turns in the benchmark, and importing two modules that each have an `Eq<Set<string>>` is ambiguous.
- **One instance for each type in the whole program, as in Haskell.** typesugar checks file by file, so nothing could enforce it.
