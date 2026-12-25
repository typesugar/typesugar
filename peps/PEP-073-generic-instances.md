# PEP-073: Generic Instances

**Status:** Draft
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

Today it stops with TS9106, "Set<string> lacks Eq". Importing `eqSet` doesn't help, because nothing uses that function by itself.

The declaration is a tag on a function that already exists in `@typesugar/std`:

```typescript
/** @impl Eq<Set<A>> */
export function eqSet<A>(E: Eq<A>): Eq<Set<A>> { … }
```

This is a **generic instance**. `Eq<Set<A>>` is its **head** and `Eq<A>` its **requirement**. Scala writes it `given [A](using Eq[A]): Eq[Set[A]]`, Haskell `instance Eq a => Eq (Set a)` and Rust `impl<T: Eq> Eq for Set<T>`.

Six questions are Dean's to decide: [D1–D6](#decisions).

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

In the agent benchmark this took more extra turns than anything else. In the worst task, `catalogue-evolve`, the agent wrote its own instances for `Set` and `Record`, although std has them.

### Faults found on the way

Wave 0 fixes these, except the loss in `Debug` and `Json`, which waits until Wave 2 has instances to offer.

| Fault                                                             | Smallest code                                                       | Result                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A derive ignores an instance in scope for an array or a tuple     | An order-free `Eq<string[]>`; `@derive(Eq)` on `{ tags: string[] }` | `["a", "b"]` and `["b", "a"]` differ, and nothing says why. The same for an `Eq<[string, number]>` |
| A type that extends a built-in container is compared by its size  | `@derive(Eq) interface Tags extends Set<string> {}`                 | Two sets of one element are always equal. The derived `Clone` is `{ ...a }`                        |
| Derived `Eq` skips holes in arrays                                | `[, 1]` and `[0, 1]` in a `number[]` field                          | Equal. `eqArray(eqNumber)` says not equal                                                          |
| `Debug` and `Json` accept a `Set` and lose its contents           | `@derive(Debug, Json)` on `{ tags: Set<string> }`                   | Prints `P { tags: {} }`. Writes `{"tags":{}}`, and reads back a plain object as a `Set`            |
| `Clone`, `Debug` and `Json` accept a generic interface            | `@derive(Clone)` on `Box<T>`                                        | Copies `T` by reference. The `.d.ts` says `Box` with no argument, which is TS2314                  |
| A derive reports two matching instances as none                   | Two `Eq<Set<string>>` in the file                                   | "Set<string> lacks Eq". `summon` says "Ambiguous"                                                  |
| A derive on an interface in a function writes a `namespace` there | `@derive(Eq)` on an interface in a function                         | `check --strict` gives TS1235                                                                      |
| `@impl` on a type that isn't a plain name warns about a companion | `/** @impl Eq<Set<string>> */ const eqTags …`                       | "no 'Set<string>.Eq' companion generated"                                                          |

**The test for a built-in container**: a base of the type, or a member of its intersection, is declared in TypeScript's own lib and has a method. What a `Set`, `Map` or `Date` holds is only reachable through methods, so the derive is refused, with the advice to make it a field. `Error` has none there and isn't refused.

## Declaring one

`@impl` on a function declaration makes it a generic instance. Calling `eqSet(eqString)` by hand still works.

**The return type is what typesugar reads**, because it is a real type and stays in a published `.d.ts`. The tag must say the same, as it does on a `const`. A mismatch, or no written return type, is an error.

A tagged function must meet these rules, or it is a new error, **TS9012**, at the tag. The prototype refuses each of these:

| Rule                                                                                       | Refused                                                                  | Why                                                                                                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Every parameter is a typeclass applied to one of the function's own type parameters        | `eqBoxBy<A>(f: (a: A, b: A) => boolean)`; `eqBoxOfSet<A>(E: Eq<Set<A>>)` | typesugar can only pass instances, and [resolution has to end](#recursion)                                         |
| Each of those type parameters occurs in the head                                           | `eqBox<A, B>(E: Eq<B>): Eq<Box<A>>`                                      | Nothing would say what `B` is                                                                                      |
| The head is a named type, an array or a tuple                                              | `Eq<A>`; `Eq<{ v: A }>`                                                  | A bare `A` fits every type, itself included. `{ v: A }` has nothing to match by identity                           |
| A constraint is either free of the other type parameters or is one of them (`B extends A`) | `V extends Record<K, number>`                                            | Checking it needs `Record<K, number>` with `K` filled in, and [the checker layer can't make a type](#typescript-7) |

A function can have several requirements, from different typeclasses, or none (`monoidArray<A>()`). One may have an `= implicit()` default.

**A function without the tag is never used.** Its signature isn't enough to tell: fp's `Option` has three functions that return `Monoid<Option<A>>`. When one in scope has the right return type but no tag, the TS9001 and TS9106 note names it.

What happens to the existing functions:

| Package                 | Change                                                                                                                                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `std`                   | Tag the 15 container functions (`eqSet`, `hashMap`, `ordArray` and so on) and the pair and triple ones. Add the ones for `ReadonlySet`, `ReadonlyMap`, `readonly A[]` and `[A, B]`, which are other types                                                                           |
| `fp`                    | `Option.getEq` and the others are members of an object, where the scan doesn't look. Export each as a tagged function (`eqOption`), and retire the member the [PEP-070](PEP-070-one-form-per-feature.md) way. fp's own `eqArray` and `ordArray` stay untagged, because std has them |
| `math`                  | Tag those without a value parameter, such as `fixedEq<N>()` and `moneyEq<C>()`. `moneyNumeric<C>(currency: C)` needs a value, so it can't be one                                                                                                                                    |
| `collections`, `effect` | None. Their typeclasses take several parameters or a type constructor ([left out](#left-out))                                                                                                                                                                                       |

## Finding one

Take the goal `Eq<Set<string>>`. Resolution looks for a **concrete** instance first, exactly as today: in the file, then among names it imports, then among all exports of the modules it imports. A type's own companion, `Money.Eq`, is found through the type. If there is none, it looks for a generic one, in the same places in the same order. So what resolves today resolves to the same instance. The one exception is an error: a file whose own function has an `@impl` tag, which is ignored today, and which imports a concrete instance that fits too ([below](#when-two-fit)).

**Matching the head to the goal.** The two types are walked together. At each step:

1. A type parameter of the function takes whatever type is opposite it. If it has one already, they must be the same type. Its constraint must hold.
2. Two uses of one alias match if their arguments match.
3. Two uses of one generic interface or class, `Set` and arrays included, match if their arguments match. So do two tuples of the same shape, whatever their labels (`[key: string, count: number]`), by the test `one-type.ts` has now.
4. A `Record<K, V>` head also matches a plain index signature, `{ [sku: string]: number }`. An instance for a concrete `Record` already does.
5. Anything else must be the same type.

"The same" means the checker's own symbol or type object, never a printed name. So `type Tags = Set<string>` matches, and a user's own `Set2<A>` doesn't.

**The element's instance is resolved where the instance is used**, not where `eqSet` is declared. std can't know `Money`; the file that uses `Set<Money>` can. Each requirement is a new goal and follows the same steps.

**Narrower primitives.** `Set<"s" | "m">` leads to the goal `Eq<"s" | "m">`, which nothing serves today. A type whose values are all of one primitive (a literal, an enum, a branded or template string, a union of those) will use the primitive's instance, if it has none of its own and the typeclass never returns an `A`. So `Eq`, `Hash`, `Ord`, `Show` and `Debug` do this, and `Clone` and `Json` don't.

**Primitive fields** ([D6](#decisions)). A derived `name: string` compares with `===`, as today, and so do the elements of a `string[]` or a tuple, unless that array or tuple has an exact instance in scope. If the file declares or imports by name another `Eq<string>`, one that ignores case for example, the derive gives a warning, **TS9108**, that names it and the field. A container uses the `Eq<string>` that `summon` would find. If that isn't std's, a type with both `name: string` and `tags: Set<string>` is refused with TS9106, which names both fields and the instance: one type never has two meanings of string equality.

**Imports.** The file has to import the module that has the instance; `import { type Eq } from "@typesugar/std"` is enough. `typesugar` re-exports the `Eq` type but not std's instances. For that case `summon` and `implicit()` already look in the package that declares the typeclass, and derives don't: `summon<Eq<Date>>()` works and a `Date` field gives TS9106. [D2](#decisions) makes derives do the same, which the example at the top depends on.

**When only `typesugar` is installed**, as with pnpm, the user's file can't import `@typesugar/std`, and even `summon<Eq<Date>>()` gives TS9001 today. `typesugar` gets an entry for emitted code, `typesugar/instances`, that re-exports std's. Lookup and output go through it when std doesn't resolve from the file.

## When two fit

| Situation                                                                                        | Result                                                        |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| A concrete `Eq<Set<string>>` and a generic `Eq<Set<A>>`                                          | The concrete one                                              |
| The same, but the concrete one is only among the exports of a module imported for something else | The concrete one, with a warning, **TS9053**, that names both |
| The file declares its own generic `Eq<Set<A>>`, and a concrete `Eq<Set<string>>` is imported     | **TS9052**, naming both                                       |
| Two generic ones, one nearer than the other (the file's own `eqSet` and std's)                   | The nearer one                                                |
| Two generic ones equally near, even if one is more specific (`Eq<Box<A>>`, `Eq<Box<Set<A>>>`)    | **TS9052**, naming both                                       |
| Two concrete ones equally near                                                                   | An error, as today, now also TS9052                           |

The way out of TS9052 is always the same: declare the concrete instance in the file, `/** @impl Eq<Box<Set<number>>> */ const … = eqBox(…)`. It is nearest and concrete, so it wins.

**TS9053 is for an import that changes the answer.** It says that the instance used was found only among the exports of a module imported for something else, and that without that import another would be used: a generic one, or one in the typeclass's own package. For example, someone adds `import { helper } from "./tags.js"`, and that module also exports an `Eq<Set<string>>`, which now wins over `eqSet(eqString)`. Importing the instance by name ends the warning. There is none when both come from one module.

**Between two generic ones, "more specific" isn't always defined**: `Eq<Row<A, string>>` and `Eq<Row<string, B>>` both fit `Row<string, string>`. Importing `eqSet` by name doesn't count as declaring one: people do that to call it.

## Recursion

**A requirement is always about a part of the goal's type**, because it is about a type parameter, and a type parameter took a part. `Eq<Map<string, Set<Money>>>` leads to `Eq<string>` and `Eq<Set<Money>>`, and then to `Eq<Money>`. For interfaces, classes, arrays and tuples the parts get smaller, so this ends.

**Recursive interfaces work.** For `Tree { children: Set<Tree> }`, the goal `Eq<Set<Tree>>` leads to `Eq<Tree>`, which is `Tree.Eq`, the instance being derived. It is [filled on first use](#what-is-emitted), so in derived methods the order of declarations doesn't matter.

**`summon`, `implicit()` and operators run where they are written**, perhaps before a companion below them has its value. Today's check for that (`companionAssignedBefore`) applies to every requirement, and one that may not be ready is TS9001, with the advice to move the declaration up. The check also has to cover hand-written constants: today a `summon` above one passes `check` and throws when the module loads.

**A recursive type alias can be a part of itself, or have parts that grow.** Both are errors that show the chain:

| Type                            | Found by                                           | Message says                                                                                |
| ------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `type Loop = Map<string, Loop>` | The goal comes up again while it is being resolved | `Eq<Loop>` needs itself. Make the map a field: `interface Node { kids: Map<string, Node> }` |
| `type Grow<A> = Set<Grow<A[]>>` | 32 levels, and the type still grows                | The type has no end                                                                         |

Resolution stops at the first failure, so `type Wide<A> = Map<Wide<A[]>, Wide<A[]>>` takes 32 steps and not 2³².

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

**Why not a constant?** Say `B { n: number; as: Set<A> }` is in another file. The two files import each other, so one runs while the other's companion is still undefined. With constants, loading throws a `TypeError` from either end. The second form gives the right answers from both. The same goes for two types in one file with a `summon<Eq<A>>()` between them.

A package can't import the project, so what a file imports from one directly is ready before the file runs. Through a module of the project it may not be: if `barrel.ts` re-exports std's `eqSet` and also `model.ts`, which imports `eqSet` from the barrel, a constant in `model.ts` is made too early and the first comparison throws. A linked workspace package counts as the project.

- **Placement.** The variable goes at the start of the innermost block that declares something it uses: the module, or a function if the type is local to it.
- **Not exported**, so not in the `.d.ts`. The tag on a library's `eqSet` stays in its `.d.ts`, so it works for its users.
- **An unused one costs nothing.** Bundlers drop both forms.
- **Arrays stay in place** in derived code when the instance found is std's own, as do the containers that a derived `Clone` copies. The in-place code is then an optimisation of that instance and must agree with it, holes included.
- **Caching and `watch`.** As today, derived code that refers to an instance in scope isn't cached, and a function read from another file is recorded (`recordCrossFileRead`).

**Run-time cost.** The two forms cost the same, within the noise: 105 and 104 ns to compare two sets of three strings (120 ns if `eqSet(eqString)` is built each time). A loop written by hand takes 12 ns, because `eqSet` allocates two arrays even when nothing is left over. Wave 1 fixes that in `eqSet` and `eqMap`.

## Generic code

| Code                                                         | Today                              | After                                                                                                                      |
| ------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `x === y` on `A`, in a function with an `Eq<A>` parameter    | Works                              | The same                                                                                                                   |
| `summon<Eq<A>>()` there                                      | TS9001                             | The parameter                                                                                                              |
| `Eq<Set<A>>` there, by `summon`, `implicit()` or an operator | TS9001 (`===` compares references) | `eqSet(E)`, built at most once for each call of the function                                                               |
| `@derive(Eq)` on `Box<T>`                                    | TS9106                             | `Box.Eq` is a function, `Box.Eq(eqNumber)`, and a generic instance for `Eq<Box<T>>`                                        |
| `derived<Clone<Feature<G>>>()` in a generic function         | TS9011                             | Works if `@derive(Clone)` is on `Feature` and the function has a `Clone<G>`. Otherwise an error that says which is missing |

A derived `Box.Eq` has **one requirement for each type parameter, in order**, used or not. So any file knows how to call it from the declaration of `Box` and its `@derive` tag. `Tagged<"km", number>` gets `Tagged.Eq(eqString, eqNumber)` and ignores the first. [D5](#decisions) lists what this costs.

A generic interface that contains itself at another type, `Nest<A> { next?: Nest<[A, A]> }`, is refused, because it would build a new instance at each level at run time.

Nothing is read from another file's expansion, so the order in which files are transformed doesn't matter ([PEP-060](PEP-060-architecture-for-1.0.md), item 6).

### Left out

- Type constructors (`Monad<OptionT<M>>`) and typeclasses with several parameters.
- `Eq<string | null>` as an element (`Set<string | null>`). Derived fields handle `null` in place. Anywhere else it needs a hand-written instance.
- Method syntax on containers. `a.equals(b)` gives TS2339 on a `Set` or a `Date` today, even with an instance in scope.

## Errors

Proposed text for `lines: Map<string, Set<Money>>`, where `Money` has no `Eq`:

```text
error TS9106: Cannot derive Eq for 'Order'
  = note: field `lines`: Eq<Map<string, Set<Money>>> uses eqMap, which needs Eq<Set<Money>>
  = note:   Eq<Set<Money>> uses eqSet, which needs Eq<Money>
  = note:   Eq<Money> — no instance in scope
  = help: Add `/** @derive(Eq) */` to Money (money.ts:3)
```

| Code           | Change                                                                                                                    | `typesugar fix`                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| TS9001, TS9106 | Show the chain, and one thing to add: the instance at its end                                                             | Adds the import of a shipped instance, or `@derive` on a type of the project, as it does today for a direct field |
| TS9107         | The same chain                                                                                                            | The same                                                                                                          |
| TS9052         | Emitted for the first time (it is reserved today). Replaces the TS9999 "Ambiguous" text and the derive's wrong "lacks Eq" | None: the choice is the author's                                                                                  |
| TS9011         | Only for the case still refused under [Generic code](#generic-code). Says what to add                                     | None                                                                                                              |
| TS9012         | New: a tagged function that can't be a generic instance                                                                   | None                                                                                                              |
| TS9053         | New, a warning: an instance that came with an import made for something else is used in place of another                  | Imports the instance by name                                                                                      |
| TS9108         | New, a warning: a derived primitive field doesn't use the file's own instance for that primitive                          | None                                                                                                              |

## TypeScript 7

The matching never makes a new type, because PEP-072's layer has no call for it. It takes apart types the program already has. The layer has all the [calls the prototype uses](reviews/2026-12-generic-instances/README.md#prototype) (checked in its source, not run). A question there can be a message to another process, so Wave 1 remembers the resolved instance for each type in a file.

## What it breaks, and what it costs

| Change                                                                                                                                    | Who notices                                                                                                                  | Wave |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---- |
| The [faults](#faults-found-on-the-way) are fixed                                                                                          | Types whose derived instance ignored one for an array or a tuple, or read only a container's size                            | 0    |
| `@derive` on a generic interface: `Clone`, `Debug` and `Json` become TS9106, then a function, as does an `Eq` that no field needs `T` for | Code that calls `Box.Clone.clone(x)` or `Tagged.Eq.equals(x, y)` ([D5](#decisions))                                          | 0, 4 |
| An `@impl` tag on a function counts, and TS9053 warns                                                                                     | Third-party functions with a tag that is ignored today; files that get an instance through an import made for something else | 1    |
| `Debug` and `Json` use instances for `Set` and `Map` fields, and are refused without one                                                  | Code that lost the contents without knowing                                                                                  | 2    |
| `===` and `<` on containers use the instance, where `eq/ops` or `ord/ops` is active                                                       | Code that compares two arrays or sets by reference ([D4](#decisions))                                                        | 5    |

**Compile time.** Finding instances takes 0.1–2.6% of `typesugar check` on three examples, nearly all of it to read the exports of imported modules. The new work is the signature of each tagged function and the matching: 30 ms for 26 goals in the prototype.

## Decisions

| #      | Question                                                                                                          | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                        | Alternative, and why not                                                                                                                                                                                                                                                                              |
| ------ | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | How does a library say that `eqSet` makes an `Eq<Set<A>>` from an `Eq<A>`?                                        | A tag on the function, `/** @impl Eq<Set<A>> */`. It is the kept form for registering an instance, on one more kind of declaration.                                                                                                                                                                                                                                                                                                                   | Count any function with that signature. No tag to add, but `reverseOrd`, which takes and returns an `Ord<A>`, would count too.                                                                                                                                                                        |
| **D2** | `import type { Eq } from "typesugar"` imports no instances. May `@derive(Eq)` still use std's?                    | Yes, as `summon` does today. The derive already names `Eq` through an import. Operators don't, because a type import would then change what `===` means.                                                                                                                                                                                                                                                                                              | Require the import, with the automatic fix. Stricter, but the README's own import then fails on a `Set` until a second one is added.                                                                                                                                                                  |
| **D3** | Two generic instances fit and are equally near, `Eq<Box<A>>` and `Eq<Box<Set<A>>>`. Which is used?                | Neither: an error that names both. The author declares the one they want.                                                                                                                                                                                                                                                                                                                                                                             | The more specific one, as Haskell allows with `OVERLAPPING`. It saves a declaration in a rare case, but isn't always defined and can't be taken back later without breaking programs.                                                                                                                 |
| **D4** | With `eq/ops` active, should `===` on arrays, sets, maps and records compare contents?                            | Yes, as on a `Date` today. One minor release first warns at each such `===`, and names `Object.is` for comparing references.                                                                                                                                                                                                                                                                                                                          | Never. Nothing changes, but `===` then compares contents for `Date` and `Product` and references for `Set<string>`, with no message.                                                                                                                                                                  |
| **D5** | What does `@derive(Eq)` on `Box<T>` give?                                                                         | A function, `Box.Eq(eqNumber)`, that typesugar also calls by itself. It takes one instance for each type parameter, in order, even an unused one. Three costs. `Box.Clone.clone(x)`, which compiles today, stops compiling and becomes `Box.Clone(…).clone(x)`. A derived `Eq` on a type with an unused parameter works today and becomes a function too. And `Tagged<"km", number>` can't have `Clone` or `Json`, which have no instance for `"km"`. | Keep refusing, for every typeclass. Less to build (Wave 4 shrinks to M), but a user's generic type then needs a hand-written instance for each typeclass.                                                                                                                                             |
| **D6** | A file has its own `Eq<string>`, say one that ignores case. Does `@derive(Eq)` use it for a `name: string` field? | No: it compares with `===`, as today, and warns. A type that also has a `Set<string>`, which would use it, is refused. Nothing that compiles today changes.                                                                                                                                                                                                                                                                                           | Use the instance in scope. `summon` and the derive then agree, but any imported module's export can change every `string` field; a type that compiles today becomes an error where two `Eq<string>` are equally near; and `@derive(Eq, Hash)` gives "A" and "a" that are equal with different hashes. |

## Plan

| Wave                              | Size | What                                                                                                                                                                                                                                                                                                                                  | Done when                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Stop and rethink if                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Faults**                     | M    | The [faults](#faults-found-on-the-way), except `Debug` and `Json`. TS9108, without the refusal, which needs Wave 1.                                                                                                                                                                                                                   | Each program in that table gives the right answer or an error, as a test that fails on 0.5.0.                                                                                                                                                                                                                                                                                                                                                                                          | Refusing the built-in containers breaks an example or a case study that is right today.                                                                                                                                                                                                                    |
| **1. Declare, find, emit**        | L    | TS9012, matching, choosing, TS9052 and TS9053, D6's refusal, both forms of output; for `summon`, `implicit()` and derived `Eq` and `Clone`. std's functions tagged, with the readonly ones, `cloneSet`, `cloneMap` and `cloneRecord` added; narrower primitives; `typesugar/instances`; faster `eqSet` and `eqMap`; chains and fixes. | The example at the top compiles and runs, also in a project that can import only `typesugar`, and against a library built there. Two files that import each other load from each end, with the right answers, and so does a file that gets `eqSet` through a barrel that re-exports it. The prototype's 58 goals, seven refused declarations and seven derived types are tests. Expansion snapshots of code that worked before don't change. `check-corpus` passes with both checkers. | `typesugar check` asks the type checker over 10% more questions on `fp-domain` (11,344 on 0.5.0) or `rest-api` (3,571), or an existing program resolves to another instance. The [evidence](reviews/2026-12-generic-instances/README.md#measurements) has the command; the count is the same on every run. |
| **2. The other derives**          | L    | `Hash`, `Ord`, `Show`, `Debug` and `Json` look up instances for their fields as `Eq` does, instead of deciding from the field type's text. std gains their missing instances for `Set`, `Map` and `Record`. In the same release, `Debug` and `Json` refuse a container without one.                                                   | Each derives on each container, tested by round trip (`Json`) and by "equal means equal hash". No derive reads a type's text to decide.                                                                                                                                                                                                                                                                                                                                                | Output for fields without containers changes.                                                                                                                                                                                                                                                              |
| **3. Packages, operator warning** | M    | fp's and `math`'s instances tagged and exported. The D4 warning. Guides, `AGENTS.md` and the error pages.                                                                                                                                                                                                                             | `Option<string>` and `Either<string, number>` fields derive `Eq`. The warning appears at each affected `===` in the examples, and at no other.                                                                                                                                                                                                                                                                                                                                         | The warning appears often in the case studies on code that means references. Then take D4's alternative.                                                                                                                                                                                                   |
| **4. Generic code**               | L    | Instances from a function's parameters, derives on generic interfaces (D5), `derived` in generic functions.                                                                                                                                                                                                                           | The table under [Generic code](#generic-code) is tested, in one file and across two, transformed in either order, and against a built `.d.ts`.                                                                                                                                                                                                                                                                                                                                         | Unused type parameters without an instance turn up in real types often enough to matter.                                                                                                                                                                                                                   |
| **5. Operators**                  | S    | `===` and `<` use generic instances. At least one minor release after Wave 3.                                                                                                                                                                                                                                                         | `===` on `Set<number>` compares contents with `eq/ops` active, and the warning is gone.                                                                                                                                                                                                                                                                                                                                                                                                | See Wave 3.                                                                                                                                                                                                                                                                                                |

Waves 0 to 3 answer the benchmark's problem. Waves 4 and 5 can wait for a user who needs them.

## Risks

- **An instance is chosen that the reader didn't expect.** `typesugar expand` and the variable's name show it.
- **`Eq` on large containers is slow if keys aren't found by `has()`.** `eqSet` on objects compares each with each, and a derive hides that. The guide says so, and points to the `Hash`-based sets in `collections`.
- **A hand-written `Eq` with no matching `Hash` makes a derived pair disagree.** That is so today for an `Eq<Money>`. It will be for an order-free `Eq<string[]>` (Wave 0, then Wave 2 for `Hash`) and for `Set<string>` beside a file's own `Eq<string>`. The guide says to write both.
- **The prototype isn't the engine.** It matches heads, chooses, applies D6, and says which form to emit and where, on TypeScript 5.9's checker. The output was written by hand, then type-checked and run. `watch`, the `.d.ts` and `typesugar/instances` weren't tried.

## Alternatives

- **A table of built-in containers in the compiler.** It would be the least work (S), and it could inline the comparison (12 ns above, against 105). But it decides by name what a type is, which the repo's rules forbid, does nothing for `Option` or a user's type, and ignores a user's own `Eq<Set<A>>`. Derives treat arrays that way today, and two of the faults come from it.
- **Users write each instance.** It works, and it caused the extra turns in the benchmark. Each module writes its own `Eq<Set<string>>`, and importing two of them is ambiguous.
- **One instance for each type in the whole program, as in Haskell.** typesugar checks file by file, over npm packages that don't know each other, so nothing could enforce it. It would also forbid a different `Eq` in one file.
