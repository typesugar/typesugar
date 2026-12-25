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

Five questions are Dean's to decide: [D1–D5](#decisions).

## Problem

Checked with the published 0.5.0 packages and TypeScript 5.9.3 on 25 December 2026. Each row is a program in the evidence directory.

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

In the agent benchmark this took more extra turns than anything else. In `catalogue-evolve`, the task with the most extra turns, the agent met TS9106 for `Set`, `Record` and `Date` fields and wrote its own instances, although std has them. Since 0.5.0 the message names `eqDate` for a `Date`; for the others there is nothing it could name.

### Faults found on the way

None of these needs a generic instance to fix, and Wave 0 fixes them.

| Fault                                                             | Smallest code                                                       | Result                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| A derive ignores an `Eq<string[]>` in scope                       | An order-free `Eq<string[]>`; `@derive(Eq)` on `{ tags: string[] }` | Arrays are compared in place. `["a", "b"]` and `["b", "a"]` differ, and nothing says so |
| Derived `Eq` skips holes in arrays                                | `[, 1]` and `[0, 1]` in a `number[]` field                          | Equal. `eqArray(eqNumber)` says not equal                                               |
| `Debug` and `Json` accept a `Set` and lose its contents           | `@derive(Debug, Json)` on `{ tags: Set<string> }`                   | Prints `P { tags: {} }`. Writes `{"tags":{}}`, and reads back a plain object as a `Set` |
| `Clone`, `Debug` and `Json` accept a generic interface            | `@derive(Clone)` on `Box<T>`                                        | Copies `T` by reference. The `.d.ts` says `Box` with no argument, which is TS2314       |
| A derive reports two matching instances as none                   | Two `Eq<Set<string>>` in the file                                   | "Set<string> lacks Eq". `summon` says "Ambiguous"                                       |
| `@impl` on a type that isn't a plain name warns about a companion | `/** @impl Eq<Set<string>> */ const eqTags …`                       | "no 'Set<string>.Eq' companion generated"                                               |

## Declaring one

`@impl` on a function declaration makes it a generic instance. std's `eqSet`, `eqMap`, `eqRecord`, `eqArray` and the like get the tag and don't otherwise change. Calling `eqSet(eqString)` by hand still works.

**The return type is what typesugar reads.** The tag must say the same, as it does on a `const`. The return type is a real type that the checker resolves, and it stays in a published `.d.ts`; the tag is text. If they disagree, or the function has no written return type, that is an error.

A tagged function must meet these rules, or it is a new error, **TS9012**, at the tag. The prototype refuses each of these:

| Rule                                                                                | Refused                                                                  | Why                                                                        |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Every parameter is a typeclass applied to one of the function's own type parameters | `eqBoxBy<A>(f: (a: A, b: A) => boolean)`; `eqBoxOfSet<A>(E: Eq<Set<A>>)` | typesugar can only pass instances, and [resolution has to end](#recursion) |
| Each of those type parameters occurs in the head                                    | `eqBox<A, B>(E: Eq<B>): Eq<Box<A>>`                                      | Nothing would say what `B` is                                              |
| The head isn't a bare type parameter                                                | `eqReverse<A>(E: Eq<A>): Eq<A>`                                          | It would fit every type, itself included                                   |

A function can have several requirements, from different typeclasses (`Eq<A>` and `Hash<A>`), or none (`monoidArray<A>()`). A requirement may have an `= implicit()` default.

**A function without the tag is never used.** Its signature isn't enough to tell: `reverseOrd<A>(O: Ord<A>): Ord<A>` in std takes and returns instances, and fp's `Option` has three functions that return `Monoid<Option<A>>`, of which at most one can be the instance. When a function in scope has the right return type but no tag, the TS9001 and TS9106 note names it.

What happens to the existing functions:

| Package                 | Change                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `std`                   | Tag the 15 container functions (`eqArray`, `eqSet`, `eqMap`, `eqRecord`, the same four for `Hash`, `ordArray`, `semigroupArray`, `monoidArray`, `cloneArray`, `debugArray`, `showArray`, `jsonArray`) and the pair and triple ones. Add the ones for `ReadonlySet`, `ReadonlyMap`, `readonly A[]` and `[A, B]`, which are other types (std's `Pair` is a `readonly` tuple) |
| `fp`                    | The instances for its own types (`Option.getEq` and others) are members of an object, where the scan doesn't look. Export each as a tagged function (`eqOption`), and retire the member the [PEP-070](PEP-070-one-form-per-feature.md) way. fp's own `eqArray` and `ordArray` stay untagged, because std has them                                                          |
| `math`                  | Tag those without a value parameter, such as `fixedEq<N>()` and `moneyEq<C>()`. `moneyNumeric<C>(currency: C)` needs a value, so it can't be one                                                                                                                                                                                                                           |
| `collections`, `effect` | None. Their typeclasses take several parameters or a type constructor ([left out](#left-out))                                                                                                                                                                                                                                                                              |

## Finding one

Take the goal `Eq<Set<string>>`. Resolution looks for a **concrete** instance first, exactly as today: in the file, then among names it imports, then among all exports of the modules it imports. If there is none, it looks for a generic one, in the same places in the same order. So nothing that resolves today changes. The one time it looks at both is when the file itself declares a generic instance that fits ([below](#when-two-fit)).

**Matching the head to the goal.** The two types are walked together. At each step:

1. A type parameter of the function takes whatever type is opposite it. If it has one already, they must be the same type. Its constraint must hold.
2. Two uses of one alias match if their arguments match.
3. Two uses of one generic interface or class, `Set`, array and tuple types included, match if their arguments match.
4. A `Record<K, V>` head also matches a plain index signature, `{ [sku: string]: number }`. An instance for a concrete `Record` already does.
5. Anything else must be the same type.

"The same" means the checker's own symbol or type object, never a printed name. So `type Tags = Set<string>` matches, and a user's own `Set2<A>` doesn't. The prototype gives the expected answer on 34 goals, among them `Map<string, Set<number>>`, fp's `Either<string, Set<number>>`, renamed types and tuples. It covers these five steps, not derived companions or literal types.

**The element's instance is resolved where the instance is used**, not where `eqSet` is declared. For a derive, that is the file with the derive. std can't know `Money`, and the file that uses `Set<Money>` can. Each requirement is a new goal and follows the same steps, so `Money.Eq` is found through `Money` itself, as today.

**Literal types.** `Set<"s" | "m">` leads to the goal `Eq<"s" | "m">`, which nothing serves today, although a derived field of that type works. A literal, or a union of literals of one primitive, will use the primitive's instance if the typeclass never returns an `A`. That covers `Eq`, `Hash`, `Ord`, `Show` and `Debug`. `Clone` and `Json` return one, and TypeScript itself rejects a `Json<string>` where a `Json<"s" | "m">` is wanted.

**Imports.** The file has to import the module that has the instance; `import { type Eq } from "@typesugar/std"` is enough. `typesugar` re-exports the `Eq` type but not std's instances. For that case `summon` and `implicit()` already look in the package that declares the typeclass, and derives don't: with `Eq` from `typesugar`, `summon<Eq<Date>>()` works and a `Date` field gives TS9106. [D2](#decisions) makes derives do the same, which the example at the top depends on. When the module isn't imported, the message names the import, as it does today for `eqDate`.

## When two fit

| Situation                                                                                     | Result                              |
| --------------------------------------------------------------------------------------------- | ----------------------------------- |
| A concrete `Eq<Set<string>>` and a generic `Eq<Set<A>>`                                       | The concrete one                    |
| The file declares its own generic `Eq<Set<A>>`, and a concrete `Eq<Set<string>>` is imported  | **TS9052**, naming both             |
| Two generic ones, one nearer than the other (the file's own `eqSet` and std's)                | The nearer one                      |
| Two generic ones equally near, even if one is more specific (`Eq<Box<A>>`, `Eq<Box<Set<A>>>`) | **TS9052**, naming both             |
| Two concrete ones equally near                                                                | An error, as today, now also TS9052 |

The way out of TS9052 is always the same: declare the concrete instance in the file, `/** @impl Eq<Box<Set<number>>> */ const … = eqBox(…)`. It is nearest and concrete, so it wins.

The two silent choices are the ones a reader can predict: exact before general, near before far. Where neither settles it, or the file's own declaration would lose to an import, it is an error. Importing `eqSet` by name isn't such a declaration: people do that to call it. "More specific wins" isn't always defined (`Eq<Pair<A, string>>` and `Eq<Pair<string, B>>`), and adding an import could then change the answer with no message. An error can become a choice later without changing any working program. The reverse can't.

## Recursion

**Each step looks at a smaller type.** A requirement is about a type parameter, and a type parameter stands for a part of the goal. So `Eq<Map<string, Set<Money>>>` leads to `Eq<string>` and `Eq<Set<Money>>`, and then to `Eq<Money>`. Requirements that could grow, such as `Eq<Set<A>>`, are refused at the declaration.

**Recursive interfaces work.** For `Tree { children: Set<Tree> }`, the goal `Eq<Set<Tree>>` leads to `Eq<Tree>`, which is `Tree.Eq`, the instance being derived. The constant goes after the companion, and only the methods read it:

```typescript
namespace Tree {
  export const Eq = {
    equals: (a: Tree, b: Tree) => a.label === b.label && eqSet_Tree.equals(a.children, b.children),
  };
}
const eqSet_Tree = /*#__PURE__*/ eqSet(Tree.Eq);
```

Written the other way round by hand, `eqSet(Tree.Eq)` above `Tree`, it passes `check` today and throws when the module loads. Mutually recursive types work the same way, with each constant placed after everything it names. As today, a call that runs while the module is still loading, between the two types, throws.

**Recursive type aliases can go on for ever**, because an alias can be a part of itself. Both of these are errors that show the chain:

| Type                            | Found by                                           | Message says                                             |
| ------------------------------- | -------------------------------------------------- | -------------------------------------------------------- |
| `type Loop = Map<string, Loop>` | The goal comes up again while it is being resolved | `Eq<Loop>` needs itself; make it an interface and derive |
| `type Grow<A> = Set<Grow<A[]>>` | 32 levels, and the type still grows                | The type has no end                                      |

## What is emitted

One constant for each distinct instance in each module: two fields of type `Set<string>`, or a derive and a `summon`, share it. It goes straight after the last declaration it uses. The derived methods, `summon`, `implicit()` and operators refer to it by name.

- **It isn't exported**, so it isn't in the `.d.ts`. Users of a published library see `Product.Eq` as they do now. The tag on `eqSet` stays in std's `.d.ts`, as other JSDoc there does, so a library's generic instances work for its users.
- **An unused one costs nothing**: the call is marked pure, so bundlers drop it.
- **It isn't inlined.** `specialize.ts` can't inline an instance from a `.d.ts` (TS9602 says so today). No TS9602 is given for calls typesugar wrote.
- **Arrays stay inline** in derived code when the instance found is std's own `eqArray`. The inline loop is then an optimisation of that instance and must agree with it, holes included. Any other `Eq<string[]>` in scope is called.
- **Caching.** Derived code that refers to an instance in scope isn't cached today, in memory or on disk. That stays, so a derive isn't cached once its type has a container field.
- **`watch`.** If the function is in another file, the reader's dependence on it is recorded (`recordCrossFileRead`).

**Run-time cost.** The constant costs what `eqSet(eqString)` costs when called by hand; there is no lookup. That isn't yet the cost of hand-written code: for two sets of three strings, `eqSet` takes about 97 ns and a loop with `has()` 12 ns (building `eqSet` at each call: 114 ns). The difference is in `eqSet` itself, which allocates two arrays even when nothing is left over. Wave 1 makes it and `eqMap` check first and allocate only if they must.

## Generic code

| Code                                                         | Today                              | After                                                                                                                      |
| ------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `x === y` on `A`, in a function with an `Eq<A>` parameter    | Works                              | The same                                                                                                                   |
| `summon<Eq<A>>()` there                                      | TS9001                             | The parameter                                                                                                              |
| `Eq<Set<A>>` there, by `summon`, `implicit()` or an operator | TS9001 (`===` compares references) | `eqSet(E)`, built once at the top of the function                                                                          |
| `@derive(Eq)` on `Box<T>`                                    | TS9106                             | `Box.Eq` is a function, `Box.Eq(eqNumber)`, and a generic instance for `Eq<Box<T>>`                                        |
| `derived<Clone<Feature<G>>>()` in a generic function         | TS9011                             | Works if `@derive(Clone)` is on `Feature` and the function has a `Clone<G>`. Otherwise an error that says which is missing |

For a derive on a generic interface, the requirements come from the fields: `Box<T> { value: T; label: string }` needs `Eq<T>`, and a type parameter no field uses needs nothing. A recursive generic interface refers to itself inside the function. One that contains itself at another type, `Nest<A> { next?: Nest<[A, A]> }`, is refused, because it would build a new instance at each level at run time.

Other files find a derived `Box.Eq` from `Box`'s declaration and its `@derive` tag, not from what another file's expansion produced, so the order in which files are transformed doesn't matter ([PEP-060](PEP-060-architecture-for-1.0.md), item 6).

### Left out

- Type constructors, such as `Monad<OptionT<M>>`. Not looked at here.
- Typeclasses with several parameters. A generic instance has one type parameter list for one `A`.
- `Eq<string | null>` as an element (`Set<string | null>`). Derived fields handle `null` in place, arrays included. Anywhere else it needs a hand-written instance.
- Method syntax on containers. `a.equals(b)` works on a type with a derived `Eq` and gives TS2339 on a `Set`, and on a `Date`, even with an instance in scope. That is a separate gap.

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

## TypeScript 7

The matching never makes a new type. It takes apart types the program already has, because PEP-072's layer has no `createArrayType` or the like. The prototype uses these calls, all of which the layer has (checked in its source, not run):

`getSymbolsInScope`, `getSymbolAtLocation`, `getAliasedSymbol`, `getExportsOfModule`, `getTypeOfSymbol`, `getTypeFromTypeNode`, `getSignatureFromDeclaration`, `getReturnTypeOfSignature`, `getTypeArguments`, `getBaseConstraintOfType`, `getIndexInfosOfType`, `isTypeAssignableTo` and `typeToString`.

On that layer a question can be a message to another process. The prototype asked 429 for 21 goals, so Wave 1 remembers the resolved instance for each type in a file.

## What it breaks, and what it costs

| Change                                                                                     | Who notices                                                              | Wave |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ---- |
| An `Eq<string[]>` in scope is used by derives, and holes count                             | Types whose derived `Eq` ignored that instance                           | 0    |
| `Debug` and `Json` on `Set` and `Map` fields become TS9106 until an instance is there      | Code that lost the contents without knowing                              | 0    |
| `@derive(Clone)`, `Debug` and `Json` on a generic interface become TS9106, then a function | Code that calls `Box.Clone.clone(x)`; it becomes `Box.Clone(…).clone(x)` | 0, 4 |
| An `@impl` tag on a function counts                                                        | Third-party functions with a tag that is ignored today                   | 1    |
| `===` and `<` on containers use the instance, where `eq/ops` or `ord/ops` is active        | Code that compares two arrays or sets by reference ([D4](#decisions))    | 5    |

**Compile time.** Finding instances takes 2.6% of `typesugar check` on `fp-domain` (77 ms of 2.9 s), 2.0% on `rest-api` and 0.1% on `data-pipeline`. Nearly all of that is reading the exports of imported modules, which happens already. The new work is the signature of each tagged function and the matching, which took 13 ms for 21 goals in the prototype.

## Decisions

| #      | Question                                          | Recommendation                                                                                                                                                                   | Alternative, and why not                                                                                                                                                                                                  |
| ------ | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | How a generic instance is declared                | `/** @impl Eq<Set<A>> */` on a function. It is the kept form for registering an instance, on one more kind of declaration.                                                       | Any function with the right signature. No tag to add, but `reverseOrd` and three `Monoid<Option<A>>` would count too.                                                                                                     |
| **D2** | Do derives look in the typeclass's own package?   | Yes, last, as `summon` and `implicit()` do. The derive already names the typeclass through an import. Operators don't, because a type import would then change what `===` means. | Require the import, with the automatic fix. It is stricter about "a file imports the instances it uses", but the README's own `import type { Eq } from "typesugar"` then fails on a `Set` until a second import is added. |
| **D3** | Two generic instances that both fit, equally near | An error (TS9052), even when one is more specific.                                                                                                                               | The more specific one wins, as Haskell allows with `OVERLAPPING`. It saves one declaration in a rare case, and an import can then change behaviour with no message.                                                       |
| **D4** | `===` on arrays, sets, maps and records           | Use the instance, as for `Date` today. One minor release first warns at each such `===` that its meaning will change, and names `Object.is` for comparing references.            | Leave containers out for good. Nothing changes, but `===` then follows the instance for `Date` and `Product` and not for `Set<string>`, with no message.                                                                  |
| **D5** | What `@derive(Eq)` on `Box<T>` gives              | A function, `Box.Eq(eqNumber)`, that is itself a generic instance.                                                                                                               | Keep refusing, for every typeclass. Less to build (Wave 4 shrinks to M), but a user's generic type then needs a hand-written instance for each typeclass, which is the problem this PEP removes for `Set`.                |

## Plan

| Wave                              | Size | What                                                                                                                                                                                                                                                                                                                       | Done when                                                                                                                                                                                             | Stop and rethink if                                                                                                                   |
| --------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Faults**                     | M    | The six [faults](#faults-found-on-the-way). Several small, separate changes to the derives.                                                                                                                                                                                                                                | Each program in that table gives the right answer or an error, as a test that fails on 0.5.0.                                                                                                         | Making `Debug` and `Json` refuse containers breaks an example or a case study. Then do that part with Wave 2.                         |
| **1. Declare, find, emit**        | L    | TS9012, matching, choosing, the shared constants; for `summon`, `implicit()` and derived `Eq` and `Clone`. std's functions tagged, with the readonly ones added; literal types; faster `eqSet` and `eqMap`; TS9052; chains and fixes. L because it touches the scanner, the resolver, the derives and the placing of code. | The example at the top compiles and runs. The 34 goals and the refused declarations are tests. Expansion snapshots of code that worked before don't change. `check-corpus` passes with both checkers. | `typesugar check` uses over 2% more CPU on `fp-domain` or `rest-api`, or an existing program resolves to another instance.            |
| **2. The other derives**          | L    | `Hash`, `Ord`, `Show`, `Debug` and `Json` look up instances for their fields as `Eq` does, instead of deciding from the field type's text. std gains the missing instances for `Set`, `Map` and `Record`. L because five derives change how they work.                                                                     | Each derives on each container, tested by round trip (`Json`) and by "equal means equal hash". No derive reads a type's text to decide.                                                               | Output for fields without containers changes.                                                                                         |
| **3. Packages, operator warning** | M    | fp's and `math`'s instances tagged and exported. The D4 warning. Guides, `AGENTS.md` and the error pages.                                                                                                                                                                                                                  | `Option<string>` and `Either<string, number>` fields derive `Eq`. The warning appears at each affected `===` in the examples, and at no other.                                                        | The warning appears often in the case studies on code that means references. Then take D4's alternative.                              |
| **4. Generic code**               | L    | Instances from a function's parameters, derives on generic interfaces (D5), `derived` in generic functions. L because the companion becomes a function, in every derive and in the `.d.ts`.                                                                                                                                | The table under [Generic code](#generic-code) is tested, in one file and across two, transformed in either order, and against a built `.d.ts`.                                                        | A derived generic companion can't be found from its declaration alone. Then it stays refused, with advice to write a tagged function. |
| **5. Operators**                  | S    | `===` and `<` use generic instances. At least one minor release after Wave 3.                                                                                                                                                                                                                                              | `===` on `Set<number>` compares contents with `eq/ops` active, and the warning is gone.                                                                                                               | See Wave 3.                                                                                                                           |

Waves 0 to 3 answer the benchmark's problem. Waves 4 and 5 can wait for a user who needs them.

## Risks

- **An instance is chosen that the reader didn't expect.** It is now built from pieces in several modules. `typesugar expand` shows it, and the constant's name says what it is made of.
- **`Eq` on large containers is slow if keys aren't found by `has()`.** `eqSet` on objects compares each with each. A derive makes it easy to do that without seeing it. The guide says so; `Hash`-based sets in `collections` are the way out.
- **The prototype isn't the engine.** It matches heads and builds expressions, on TypeScript 5.9's checker. Placing the constants, `watch` and the `.d.ts` were read in the code and not tried.

## Alternatives

- **A table of built-in containers in the compiler.** It would be the least work (S), and it could inline the comparison: about 12 ns for the small sets measured above, against 97. But it decides by name what a type is, which the repo's rules forbid. It also does nothing for `Option` or a user's type, and ignores a user's own `Eq<Set<A>>`. Derives treat arrays that way today, and two of the faults above come from it.
- **Users write each instance.** It works, and it is the cause of the extra turns in the benchmark. Each module writes its own `Eq<Set<string>>`, and importing two of them is ambiguous.
- **One instance for each type in the whole program, as in Haskell.** No file could then change what another means by equality. But typesugar checks file by file, over npm packages that don't know each other, so nothing could enforce it. It would also forbid what the scope rules are for: a different `Eq` in one file.
