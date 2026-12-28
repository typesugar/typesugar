# PEP-062: Typeclass Dispatch Everywhere

**Status:** Draft (2026-10-21). Nothing implemented except the `match()` work tracked in
[PEP-008](PEP-008-pattern-matching.md) Waves 10–11, and row 10's name matching
(2026-11-14; see the note under the table).
**Date:** 2026-10-21
**Author:** Claude (with Dean Povey)
**Wave 4:** [design](#wave-4-the-return-type-picks-the-instance), 2026-12-28
**Related:** [PEP-052](PEP-052-import-scoped-macro-activation.md) (import-scoped
activation: "sugar is never ambient; instances resolve from scope"),
[PEP-008](PEP-008-pattern-matching.md) (pattern matching, `Destructure`),
[PEP-060](PEP-060-architecture-for-1.0.md) (1.0 architecture), [PEP-048](PEP-048-package-triage.md)
(package triage), the Turf case study
([typesugar/turf-typesugar](https://github.com/typesugar/turf-typesugar), `CASE-STUDY.md`)

## Context

The Turf case study found that `match()` extractors (`Some(x)`, `Left(e)`, `Point(x, y)`)
are recognised by name, from hard-coded tables and process-global registries, while a
`Destructure` typeclass for exactly this sat unused. Dean asked whether other features
have the same problem. A read-only audit of `decisions-1.0` (2026-10-21) says many do.

The pattern is always the same: a feature decides what to do from a type's or
constructor's **name**, or from a fixed table, instead of resolving a typeclass instance
from scope. The costs:

1. **Users can't extend it.** Their own types never get the behaviour that built-in ones get.
2. **It isn't scoped.** Name tables and global registries are ambient, which is what PEP-052
   set out to remove, and same-named types in different modules collide.
3. **It breaks when representations differ.** fp's null-based `Option` needed special
   cases in `match()` and is mis-mapped by the Effect Schema derive.
4. **Docs promise typeclass behaviour the code doesn't have.**

The principle this PEP adopts: **if a feature's behaviour depends on the type of a value,
it resolves a typeclass instance for that type from scope.** Built-in types get ordinary
instances shipped by the packages that own them. Fast paths for known types are fine
_behind_ a resolvable instance (an inlined instance is how zero cost works), but never
instead of one.

A second principle follows from it (Dean, 2026-10-21): **match by type, not by name.**
Deciding what a type _is_ by its printed or declared name (`typeToString(t) === "Result"`,
`symbol.name === "Option"`, comparing type text) is an anti-pattern wherever it appears,
including inside instance resolution itself. Names lie in both directions:

- aliases (`type R<A> = Result<A, E>`), re-exports, `import { Effect as E }`, and
  default type arguments make the same type print differently;
- two unrelated types can share a name (the DOM's `Range` swallowed a test interface's
  derives, and global registries keyed by name collide).

Resolution compares types through the checker (symbol identity after alias resolution,
assignability, or HKT unification), never through their spelling. Name checks remain
legitimate only for syntax: which macro a call names, which label a block has.

## Audit findings

Classes:

- **A** means it should be a typeclass.
- **B** means fine: a fast path behind a resolvable instance.
- **C** means a legitimate syntax check.

File references are against `decisions-1.0` on 2026-10-21. Only rows that need work are
listed; the B and C rows are summarised after the table.

| #   | Feature                                  | Where                                                                                          | What is hard-coded                                                                                                                                                               | Consequence                                                                                                       | Typeclass                                            |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | `match()` extractors                     | `std/src/macros/match.ts:125-271, 570-600, 2440`                                               | Tables for Some/None/Left/Right/Ok/Err/Cons/Nil; global product/custom registries; a `_tag` probe picks the representation; custom extractors are `Name.extract()` by convention | Ambient and not extensible; representation guessed                                                                | `Destructure` (PEP-008 Wave 11, in progress)         |
| 2   | do-notation: which monad                 | `std/src/macros/comprehension-utils.ts:412-440`                                                | The "brand" (Array/Promise/Effect/Iterable) is chosen by symbol name or type text before the instance is resolved                                                                | A user monad is second-class; the choice is by name                                                               | `FlatMap<F>` resolved from the value's type (Wave 2) |
| 3   | do guards (`if` in `let:`)               | `let-yield.ts:121, 247`                                                                        | `GUARD_CAPABLE_BRANDS` = Array/Iterable/AsyncIterable                                                                                                                            | A user type with an empty value can't use guards                                                                  | `Alternative` / `MonoidK` (`empty`)                  |
| 4   | do `\|\|` / `??` fallback                | `let-yield.ts:287, 515-521`; `instance-scanner.ts:88`                                          | Method-style instances default to `orElse`; `flatMapArray` has no `@do-methods`                                                                                                  | Can emit `arr.orElse(...)` on a type that has no such method                                                      | `SemigroupK` / `Alternative` (`orElse`)              |
| 5   | derive: field handling                   | `macros/src/auto-derive.ts:451, 730, 1044-1066`                                                | Field types judged by type text; only Eq/Semigroup/Monoid look up field instances                                                                                                | `@derive(Show/Ord/Hash)` ignores a nested type's own instance or rejects it; Eq rejected GeoJSON `Position` (F12) | Each field through its type's instance               |
| 6   | derive: Show/Ord/Hash/Debug/Default      | `auto-derive.ts:1073-1097, 1164-1168, 1210-1218, 1285-1322, 1463-1583`                         | Per-type-text code paths (raw `<`, `JSON.stringify`, `({} as T)`)                                                                                                                | Debug and sum-type Show throw on `bigint`; nested instances ignored                                               | Show, Ord, Hash, Debug, Default                      |
| 7   | derive: Json / TypeGuard                 | `auto-derive.ts:1345, 1380, 1478-1500`                                                         | `runtimeTypeCheck` on type text; nested types only get `is object`                                                                                                               | `fromJson` lets nested objects through unchecked                                                                  | Json; a TypeGuard typeclass (none exists)            |
| 8   | sql Read/Write                           | `sql/src/derive-common.ts:49-90, 166-180`                                                      | `describeType`: primitives plus `"Date"`/`"Buffer"` via `typeToString`                                                                                                           | A user `Meta<UserId>` is never used for a column                                                                  | `Meta`/`Get`/`Put` from scope                        |
| 9   | sql registries                           | `sql/src/typeclasses.ts:1084-1146`; `derive-typeclasses.ts:147, 178`; `infer-macro.ts:188-199` | Global registries keyed by string (one never filled)                                                                                                                             | Not import-scoped; same-name collisions                                                                           | Instances; delete the dead one                       |
| 10  | Return-type specialization               | `transformer-core/src/specialization.ts:1160-1224`; `macros/src/specialize.ts:258-274`         | Sources fixed to Result/Either/Validation by name; global `ResultAlgebra` registry                                                                                               | Third-party result types can't take part                                                                          | `ResultAlgebra` as a typeclass instance              |
| 11  | Effect Schema derive                     | `effect/src/derive/schema.ts:178-245`                                                          | `switch` on type names, else a `${name}Schema` naming convention                                                                                                                 | fp's null-based `Option` mapped to `Schema.Option` (wrong); aliases missed                                        | A `Schema` instance from scope                       |
| 12  | Generic registries                       | `macros/src/generic.ts:274-285`; `auto-derive.ts:176-189`                                      | Global maps keyed by type and typeclass name                                                                                                                                     | Same-name collisions; not scoped                                                                                  | Scoped registration                                  |
| 13  | Coverage registry                        | `macros/src/coverage.ts:52-70, 275-327`; `typeclass.ts:218`                                    | Global `"Type::TC"` set; `checkCoverageForDerive` never called                                                                                                                   | Exported helpers answer by name; dead code                                                                        | Delete                                               |
| 14  | `erased()` capabilities (frozen package) | `erased/src/macros.ts:34-97, 214-221`                                                          | Capability name → typeclass table                                                                                                                                                | User typeclasses can't be capabilities; an unknown one warns and the method is silently missing from the vtable   | Read the typeclass index                             |
| 15  | codec field kinds (frozen package)       | `codec/src/macros.ts:24-52`; `json-codec.ts:72-111`                                            | Closed set of field kinds                                                                                                                                                        | No per-field codec for user types                                                                                 | `Codec` per field                                    |

Row 10, 2026-11-14: return-type specialization no longer matches by name. Sources
(`registerResultSource`), algebra targets and the `ok`/`err` calls in a body are matched
by declaration through the checker, so a third-party `Result` such as neverthrow's is
left alone. The global registries and `ResultAlgebra` itself remain until Wave 4.

Row 10, 2026-12-28 (Dean): the registries, `ResultAlgebra` and the rewrite are removed ahead of
Wave 4. No package registered a source, so it did nothing in a project.

Also wrong, but not in the table:

- **Companion fallback** (`typeclass.ts:1255-1367`): class B, but its `getBaseType` maps
  `bigint` to `"number"` and `T[]` to `"array"` (giving `array.Eq`). Fix it as part of
  Wave 3.
- **Duplicate typeclass definitions.** Do-notation's `FlatMap<F>` is defined twice, in
  `std/src/typeclasses/flatmap-instances.ts:45` and `fp/src/typeclasses/monad.ts:26`.
  Wave 2 needs one definition that both packages' instances implement.

**Docs that claim typeclass behaviour the code doesn't have:**

- `fp/src/typeclasses/eq.ts` claims `@op` operators, but has no `@op` tags and no `@typeclass`.
- `units/src/types.ts:372-424` says unit operators rewrite, but `units` has no `@impl`.
- `fusion/src/index.ts:13-14` mentions a "global typeclass registry", which PEP-052 removed.
- `destructure.ts:9-11, 24-29` claims built-in instances that don't exist.

**Fine as they are (B and C):**

- The specialization intrinsics table (`specialize.ts:618, 702-750`) is justified. It
  applies only when the call resolves to typesugar's own primitives. One caveat: an
  unresolved name falls back to a lookup by name (`specialization.ts:321-330`), which
  Wave 4 should remove.
- The do-notation static instance tables behind marker imports are fine, and so is
  `par:`'s builder map behind a scoped instance. The standard typeclass seeds, which a
  source `@typeclass` replaces, are fine too.
- Primitive operators keep their native meaning, which is correct.
- Pattern type checks (`typeof`/`instanceof`) and Effect's `"Effect"` identifier checks
  are fine, though the latter misses `import { Effect as E }`.

## Design

### Resolving a type constructor's instance (for do-notation)

`user << fetchUser(id)` has a value of type `Promise<User>`, and needs `FlatMap<F>` for
the `F` that `Promise<User>` is an application of. Today a name check picks `F`. Instead:

1. Collect the `FlatMap` instances in scope (std's and the effect adapter's ship as
   ordinary instances; a user's own monad is one more).
2. For each one, ask the HKT machinery whether the value's type is `Kind<F, A>` for some
   `A`, by unifying the instance's `F` against the value type. typesugar already
   represents `F<A>` as `Kind<F, A>` ([PEP-007](PEP-007-hkt-boilerplate-reduction.md), `hkt-rewriter.ts`).
3. Exactly one match: use it, inlined as today, so zero cost is unchanged. None:
   TS9001 with the trace. Several: the existing ambiguity error.

Guards resolve `Alternative<F>` (`empty`), `||`/`??` resolve `SemigroupK<F>` or
`Alternative<F>` (`orElse`), and `par:` resolves `Applicative<F>` or `ParCombine<F>`.
All are found the same way.

### Field-wise derivation

Every derive (Show, Ord, Hash, Debug, Default, Json, TypeGuard, Clone, Eq) treats each
field the same way:

- resolve the field type's instance from scope;
- otherwise derive it structurally, recursively;
- otherwise report an error naming the field.

There is no type-text branching. This generalises what Clone and Eq already do on
`case-study-fixes` (PEP-060 follow-up), and lets `derived<TC<T>>()` ("option B") compose.

### Fast paths

Allowed only behind a resolvable instance. The typical case is an inlined instance for a
known type (`Some(x)` on fp's Option compiles to `x != null`). Each wave pins today's
emitted output for the built-in types before it changes anything, and the output must
not get worse.

## Waves

1. **`match()` and `Destructure`.** Tracked in PEP-008 Waves 10–11 (in progress).
2. **do-notation on typeclasses.**
   - One definition of each functional typeclass, owned by std (see Decisions).
   - Promise/Array/Iterable/AsyncIterable instances in std, and Effect's in
     `@typesugar/effect`.
   - Instance-by-unification as above.
   - Guards via `Alternative`, `||`/`??` via `SemigroupK`/`Alternative`, `par:` via
     `Applicative`/`ParCombine`.
   - Delete the brand inference and `GUARD_CAPABLE_BRANDS`.
   - Gate: a user-defined monad works in `let:`/`par:`/guards/`||` with no special
     registration, and today's Promise/Array/Effect output is unchanged.
3. **Field-wise derivation for every derive** (rows 5–7):
   - Show/Ord/Hash/Debug/Default/Json resolve field instances from scope.
   - Add a TypeGuard typeclass.
   - Fix the `bigint` crashes and nested `fromJson` validation.
   - Fix the companion fallback's `getBaseType`.
4. **Return-type specialization** (row 10): the wanted return type picks the instance, and
   `ApplicativeError` and `MonadError` in std replace `ResultAlgebra`. See
   [Wave 4](#wave-4-the-return-type-picks-the-instance).
5. **sql** (rows 8–9): column types through `Meta`/`Get`/`Put` instances from scope;
   import-scoped registries; delete the never-filled one.
6. **Effect Schema derive** (row 11): a `Schema` instance from scope, with instances for
   fp's types that match their real representation.
7. **Registries and dead code** (rows 12–13): scope the Generic registry; delete the
   coverage registry.
8. **Docs that overclaim:** fix the four listed above.
9. **Frozen packages** (rows 14–15): only if PEP-048's re-triage unfreezes `erased` or
   `codec`. Otherwise their docs say the capability and field-kind sets are closed.

10. **Native errors** (Dean, 2026-10-21: "Add all 5"; pattern matching on errors is in
    PEP-008 Wave 12). Depends on Wave 4's `ApplicativeError`/`MonadError` in std.
    - **Exceptions as an instance.** A throwing instance in which a function simply
      returns `A`: `raiseError(e)` is `throw e`, and `handleErrorWith` is `try`/`catch`. The
      same generic code (`ME: MonadError<F, E> = implicit()`) then compiles to plain
      throwing code with this instance, or to `Result`-returning code with Result's.
    - **Early return on error (Rust's `?`).** In a function returning `F<A>` with an
      `ApplicativeError` instance, a call like `const user = check(parseUser(s))` compiles
      to `const _r = parseUser(s); if (!_r.ok) return _r; const user = _r.value;` for
      Result, and to the equivalent for Either, Option and Promise (`await` plus rethrow).
      There is no allocation. The name (`check`, `try_`, a `?:` label form) is open.
    - **Bridges between exceptions and values:**
      - `attempt(() => JSON.parse(s))` returns a `Result`, compiled to an inline
        `try`/`catch`;
      - `r.orThrow()` turns an `Err` into a throw;
      - `await settle(p)` turns a Promise rejection into an `Err`.

      Each compiles to the hand-written code.

    - **`@derive(Error)`, like Rust's `thiserror`.** On a union of error variants it
      generates real `Error` subclasses (or one per variant), with a proper `name`, a
      `message` formatted from a per-variant template, `cause` chaining (`Error.cause`)
      and `toJSON`. Matching on them uses PEP-008 Wave 12's `Error`-subclass extractors.
      ```ts
      /** @derive(Error) */
      type ConfigError =
        | { kind: "Missing"; key: string } // message: `missing key ${key}`
        | { kind: "Invalid"; key: string; cause: unknown };
      ```
    - Not planned: checked exceptions (`@throws` verified at compile time). TypeScript
      can't see what a call throws, so the check would be noisy and unreliable.

11. **Resolve by type identity everywhere.** Sweep every resolution path (instance
    lookup, `implicit()`, specialization, derive field checks, extractor lookup) for
    name-based type comparison and replace it with checker-based comparison. Known
    cases: `implicit()` matched by printed name until `case-study-fixes`; derive field
    checks on type text (rows 5–7, the GeoJSON `Position` failure); `summon` resolving a
    bare `Feature` to the declared `Feature<G, P>`. Add a lint or test that fails on new
    `typeToString(…) ===` comparisons in resolution code.

12. **Grouped implicits: tuple and object parameters** (Dean, 2026-10-21). One
    implicit parameter can carry several instances, destructured where it is declared.
    Both forms are already valid TypeScript:

    ```ts
    function parse<F>(s: string, [ME, S]: [MonadThrow<F>, Show<Config>] = implicit()) { … }
    function parse<F>(s: string, { ME, S }: { ME: MonadThrow<F>; S: Show<Config> } = implicit()) { … }
    parse(s, { S: customShow }); // object form: override one, the rest are filled implicitly
    ```

    - `implicit()` on a tuple- or object-typed parameter resolves each element or member
      as it would a single implicit, with the same errors per member.
    - Zero cost:
      - when the call is specialized, the instances are inlined and the parameter
        disappears;
      - when it falls back to dictionary passing (TS9602), the call site references a
        module-level constant for that combination of instances rather than building
        `[a, b]` on every call.
    - Partial override: an object argument that omits members has the missing ones filled
      at the call site. A tuple argument is all or nothing.
    - Why: adding a typeclass requirement doesn't add a parameter, so signatures stay
      stable; this is close to Scala 3's `(using A, B)` clause; and it removes most of the
      boilerplate that context bounds (open question below) would.
    - Docs recommend single implicit parameters for one or two instances, and the object
      form for more.

Waves 2 and 3 matter most for 1.0: every `let:` and every `@derive` user is affected.
Waves 4–7 are smaller and can follow.

## Wave 4: the return type picks the instance

**Diagram:** [flow](PEP-062-wave-4-flow.html) (open in a browser; click a step). **Status:** design, 28 December 2026. Nothing on `main` yet. **Open, before pull request 6:** [a typeclass that can only fail](#open-a-typeclass-that-can-only-fail).

A function can be generic in the type constructor it returns. The call says which one is wanted, that gives the instance, and specialization writes the instance's code in. A missing instance is a compile error. This is how Scala does it (Dean, 28 December 2026).

The function names its instance, as an `= implicit()` parameter ([decision](#decisions)):

```typescript
import "typesugar/required";
import { implicit } from "typesugar";
import type { Either, Monad, MonadError, Option } from "@typesugar/fp";

function half<F>(n: number, ME: MonadError<F, string> = implicit()): F<number> {
  return n % 2 ? ME.raiseError("odd") : ME.pure(n / 2);
}
const a: Either<string, number> = half(4); // Right(2)

function one<F>(M: Monad<F> = implicit()): F<number> {
  return M.pure(1);
}
const b: Option<number> = one(); // 1
const c: Promise<number> = one(); // Promise.resolve(1)
```

`half` fails with a `string`, so it is for types whose error can be a string: Either, or a result type of your own. (Validated has no MonadError; for it, a function asks for an `ApplicativeError<F, string>`.) Option and Promise can't carry one, and `half` for them is an error.

|                                             | Today (measured on 4a3a11bb1)                                                    | After this wave              |
| ------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------- |
| `const a: Either<string, number> = half(4)` | TS9001: `F` is taken to be the whole type, `Either<string, number>`              | `F` is `EitherF<string>`     |
| `const b: Option<number> = one<OptionF>()`  | The instance is found and written in, but TypeScript refuses the result (TS2740) | Works, and `one()` is enough |

### How it works

**`Kind<F, A>` becomes the type that it stands for.** `F<number>` is read as `Kind<F, number>`, which is only a marker today: `Kind<OptionF, number>` isn't an `Option<number>` to TypeScript. It becomes a conditional type, which TypeScript works out as soon as it knows `F`:

```typescript
type Kind<F, A> = [F] extends [TypeFunction]
  ? (F & { readonly __kind__: A })["_"]
  : F & { readonly __kind__: A };
```

In a generic function it stays as it is, so generic code is checked as before. For something that isn't a type function, it is today's marker, on purpose: with `never` there, a plain editor would show errors that `typesugar check` doesn't have.

Typeclasses over a type constructor extend `HigherKinded<F>`, an interface with the one member `readonly _F?: F`, which never has a value. TypeScript reads `F` from it when an instance is given where a typeclass that it extends is asked for, such as a `Monad<PromiseF>` for an `Applicative<F>`. Without it, `F` would be taken for `Promise<unknown>`. The macros don't see it, as it isn't a typeclass. fp's Functor, Contravariant, Invariant, Foldable, SemigroupK and Semigroupal extend it, and its other typeclasses through them. std's FlatMap and ParCombine don't: they are typed with `unknown`, for the macros only, until Wave 2 replaces them. The guide on typeclasses tells authors to extend it.

**A call is then compiled in four steps.**

1. **What is wanted.** The place of the call wants a type: an annotation, a `return`, an argument, a member. typesugar [reads it](#reading-the-wanted-type) from what TypeScript infers without the instance. Here, `F<number>` has to be `Either<string, number>`.
2. **Which instance.** Each instance of the typeclass names a type function, and that says what it makes: `Either<E, this["__kind__"]>`. By the rules [below](#matching-kindf-x-with-a-type), this gives `F = EitherF<string>`. One instance is chosen as for every typeclass: best match, then nearest, else an error ([PEP-073](PEP-073-generic-instances.md)).
3. **The check.** The instance and `F` go into the text that TypeScript checks: `half<EitherF<string>>(4, eitherMonadError())`. TypeScript judges the call, and errors point at your code. The transformer takes both out again, as it does with [PEP-076](PEP-076-finding-instances.md)'s instances.
4. **Specialization** writes the instance's code in. It does this today for a call with `F` written.

An `F` that the call writes itself is used as it is.

PEP-076 leaves out typeclasses with one type, because it reads other types from the instance. The rule becomes: **an instance goes into the text when the type of the call's result rests on something that only the instance decides.** That covers `F` here, and PEP-076's cases as before.

#### Reading the wanted type

For a call without its instance, TypeScript takes the whole wanted type for `F`, as the table shows. typesugar reads it there, from the type of the instance's parameter. This also gives the right type for a call in a callback or in another generic call, such as `const o: Option<number> = id(one())` ([programs](reviews/2026-12-return-type-instances/README.md)).

**Where `F` says nothing, the type that TypeScript gives for the place is read.** `F` can be `any`, `unknown`, or only `null` or `undefined`, or have the open `Kind` of another call in it. The markers of open `Kind`s are left out of the place's type. It is the second choice because it loses the `null` of an `Option<number>` in some callbacks, with `type Option<A> = A | null`.

- **A call whose place is generic.** In `fold(half(4), size, …)`, the place says `Either<string, unknown>`. An `unknown` in a wanted type is open, also in one that was read from `F`: it fits what the function returns and the instance needs. What is still open after that is written as `unknown`.
- **A call with others in it that lack their instance too,** such as `trav([1], (n) => half(n))` with a `trav` that is generic in `F`, is read before them. They are read once it has its instance.
- **Nothing is wanted** where the place's type is `any` or `unknown`, or only markers were there: `const x = id(one())`, `console.log(one())`, `.then(() => one())`. Nor does a pattern without an annotation say anything, as in `const { a } = half(4)`. That is the TS9001 of `const x = half(4)`, whichever instances are in scope.

**`await` and `async` want what is inside the promise.** `async () => one()` for a `Promise<Option<number>>` wants an `Option<number>`: the awaited type of `F` is read.

#### Only `F` is fixed

TypeScript takes all type arguments of a call or none. For a function that has others besides `F`, typesugar doesn't work them out. It writes the function as one for which `F` is fixed, and TypeScript infers the rest as in any call:

```typescript
declare function change<F, A, B>(fa: F<A>, f: (a: A) => B, FF?: Functor<F>): F<B>;

const s: Option<string> = change(some, (n) => n.toFixed());

// in the checked text, `change` is
change as <A, B>(
  ...args: Parameters<typeof change<OptionF, A, B>>
) => ReturnType<typeof change<OptionF, A, B>>;
```

This gives the types that a function written for `Option` alone would give. Two simpler forms refuse valid calls ([programs](reviews/2026-12-return-type-instances/README.md), the same on TypeScript 5.9, 6.0 and 7.1):

- **The instance alone.** `lift("a")` is then an `Option<string>` where an `Option<"a" | "b">` is wanted, and the `n` of a callback is `unknown`.
- **All type arguments,** taken from the wanted type. Where an `Option<(string | undefined)[]>` is wanted, a callback over a `string[]` would get a `string | undefined`.

The other type parameters are copied with their constraints, defaults and `const`. The chosen type function takes the place of `F` in them, and a name that the caller already uses is changed. A function with two type constructors, such as `traverse`, gets both fixed.

Some calls can't be written like this. They need their type arguments in the source, and are an error without them, as TypeScript would take any result for such a call:

- The function has overloads. `Parameters` and `ReturnType` read only the last one.
- It returns a type predicate or an `asserts`, which `ReturnType` loses.
- It isn't called by a name or a chain of names (`fp.lift(…)`), but as in `make().lift(…)` or with `?.`.
- A constraint or default names a type that the file can't name.

#### Matching `Kind<F, X>` with a type

`matchHead` in `type-matching.ts` matches a generic instance's `Set<A>` with a `Set<number>` today. It gets the type function's hole as one more parameter, so there is no second matcher. Arguments use it too: `twice(some, f)` with an `fa: F<A>` gives `F` from the type of `some`. Do-notation (Wave 2) asks the same question of a value's type, and will use the same function.

Types are compared by declaration, so another library's `Either` isn't fp's. Two forms are new, and only for a type with a type function's hole in it. For generic instances the rules of PEP-073 stay, so an `Eq<Maybe<A>>` or `Eq<{ v: A }>` is still TS9012.

- **A union is matched member by member.** `Either<E, A>` is a union of two interfaces, and TypeScript drops the alias's name in `Either<string, number> | undefined`. Members of the type function without a parameter in them, such as the `null` of `A | null`, have to be in the wanted type. An `undefined`, `null` or `PromiseLike<…>` that is only in the wanted type is left out: it comes from an optional place or a `.then` callback. If nothing is left for the hole, the match counts only where another member matched, and the hole is open: a `null` fits `A | null`, and never `Id`.
- **Two object types from one declaration are matched property by property.** The members of `type Result<T, E> = { ok: true; value: T } | { ok: false; error: E }` have no names and no type arguments.

**Several type functions can fit.** With `type Option<A> = A | null`, an `Option<Either<string, number>>` also matches `EitherF<string>`, with the `null` left out. The `X` of the `Kind<F, X>` that was matched decides: what the function returns, or the `A` of a parameter `fa: F<A>` where an argument gave `F`. It is compared with what stands in the hole:

1. They are the same type. An `X` that nothing else in the call says, as for `none()`, counts as the same.
2. One can be assigned to the other.
3. Neither.

In one rank, a match that leaves nothing of the wanted type out is better than one that does. After that, PEP-073's rule decides: the more specific instance, then the nearest, else it is the ambiguity error.

| Call                                                | `X`                      | `OptionF`                   | `EitherF<string>`               | Chosen   |
| --------------------------------------------------- | ------------------------ | --------------------------- | ------------------------------- | -------- |
| `const o: Option<Either<string, number>> = lift(e)` | `Either<string, number>` | Rank 1                      | Rank 3: `number` is in the hole | `Option` |
| `const o: Option<Either<string, number>> = none()`  | Open                     | Rank 1, leaves nothing out  | Rank 1, leaves the `null` out   | `Option` |
| `const e: Either<string, number> \| null = one()`   | `number`                 | Rank 3: the Either is in it | Rank 1                          | `Either` |
| `const e: Either<string, string> = one()`           | `number`                 | No match                    | Rank 3                          | `Either` |

Rank 3 is there for the message, as in the last row. The instance goes into the text and TypeScript judges, so that call gets TypeScript's own error. `Either<string, number | undefined> = half(4)` is rank 2, and right.

**A type function that is only a hole (`Id`)** is the last choice in its rank, and no choice in rank 3. This is a rule for one kind of instance, and here is why it is needed: like the bare `A` that PEP-073 refuses as the type of a generic instance, it fits every type, so that it fits says nothing. Without the rule, and with an `Id` instance in scope:

- `const n: Option<number> = none()` would be ambiguous between `Option` and `Id`.
- `const s: Set<number> = one()` would be TypeScript's "`number` isn't assignable to `Set<number>`", and not that there is no Monad for `Set`.

In a function that is itself generic in `G`, a wanted `G<number> | undefined` gives `F = G`, and the instance is that function's own parameter.

#### Instances declared for the data type

`/** @impl Monad<Option> */` is the form for a constant without an annotation, and the guide recommends it. It names no type function. In step 3, typesugar adds one at the end of the checked text and writes that: `interface F1 { readonly __kind__: unknown; readonly _: Option<this["__kind__"]> }`. The same is done for `/** @hkt */ type ArrayF = Array<_>`, which the check sees as an `Array<never>` today. The last type parameter is the hole, as in the guide.

A type function of your own is for what this form can't do: a hole that isn't the last parameter (`Result<T, E>`), and a constant that plain TypeScript is to accept as a `Monad<OptionF>`, as fp's are. Such a constant has the annotation, and its tag is `/** @impl */` alone. Two instances for one type, in either form, are two instances: the nearer one is taken, or it is an error.

### Errors

| Code                                              | What it says                                                                                                                                               |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `const s: Set<number> = half(4)`                  | TS9001: no `MonadError<F, string>` where `F<number>` is `Set<number>`                                                                                      |
| `const e: Either<number, number> = half(4)`       | The same, with a note: `eitherMonadError` makes an `Either<number, number>`, but its error is `number`, not `string`                                       |
| `const x = half(4)`, `console.log(half(4))`       | TS9001: nothing says what `half` returns here. Give `x` a type, or write `half<EitherF<string>>(4)`. For a function with more type parameters, all of them |
| Two instances that fit equally well, equally near | The ambiguity error that every typeclass has, with both names                                                                                              |
| `make().lift(4)` where `F` isn't written          | It can't be worked out for this call, and why. Write the type arguments, `make().lift<OptionF, number>(4)`                                                 |
| `const e: Either<string, string> = half(4)`       | TypeScript's own TS2322                                                                                                                                    |

A plain editor doesn't know the `F<number>` form and shows TS2315 in the declaration, as today. It has no errors for calls such as `half(4)`, but has some for a call with an argument `F<A>`, such as `change(some, …)`. The editor plugin shows the errors above.

### Measured: the new `Kind`

Checking fp's and effect's own sources (effect's from #345), before and after pull request 1's changes to `Kind` and to fp's instances. Median of five runs; the instructions are those of the whole `tsc` run.

| TypeScript | CPU instructions              | Types created   | Types instantiated     | Peak memory  |
| ---------- | ----------------------------- | --------------- | ---------------------- | ------------ |
| 5.9.3      | 36.25 → 36.65 billion (+1.1%) | 39,300 → 42,878 | 76,675 → 90,901 (+19%) | 424 → 433 MB |
| 6.0.3      | 35.59 → 36.02 billion (+1.2%) | 39,302 → 42,880 | 76,676 → 90,902 (+19%) | 424 → 435 MB |
| 7.1.2      | 5.01 → 5.05 billion (+0.8%)   | 39,057 → 42,421 | 76,671 → 90,501 (+18%) | 145 → 146 MB |

There is no "excessively deep" error (TS2589). A project that doesn't use `Kind` has the same types and errors as before.

What code that uses it gets, the same on the three versions ([programs and results](reviews/2026-12-return-type-instances/README.md)):

- **An instance is what its typeclass says.** `optionMonad` can be given for a `Monad<OptionF>`, and so on for every instance of fp and effect. TypeScript refuses that today.
- **Types are inferred from arguments once `F` is known.** With an `M: Monad<OptionF>`, `M.map(some, (n) => …)` knows that `n` is a number, where today it is `unknown`.
- **Hovers, errors and a published `.d.ts`** say `Option<number>` where they say `Kind<OptionF, number>` today. The test project that uses such a package with plain `tsc` has no false errors, where it has three today. An error about an open `Kind<F, number>` gets two more lines, which spell out the conditional type.

### Pull requests

| #   | What                                                                    | Size | Needs                                                      |
| --- | ----------------------------------------------------------------------- | ---- | ---------------------------------------------------------- |
| 1   | The new `Kind`, and `HigherKinded<F>`                                   | M    | Nothing                                                    |
| 2   | `matchHead` matches a type function                                     | M    | 1                                                          |
| 3   | The wanted type gives `F`                                               | L    | 2, [#381](https://github.com/typesugar/typesugar/pull/381) |
| 4   | Arguments give `F`                                                      | S    | 3                                                          |
| 5   | Instances for the data type, and `@hkt` types                           | M    | 3                                                          |
| 6   | The instances and aliases that are missing                              | S    | 3                                                          |
| 7   | The lookup of an intrinsic by its bare name in `specialization.ts` goes | S    | Nothing                                                    |

1. fp's instances get their real types, `Monad<OptionF>`, and the copies that stood in for them go. `Apply<F, A>` goes, as `Kind` does its job. Gate, on fp and effect: at most 3% more instructions, at most 25% more types instantiated, no TS2589.
2. The function and a table of cases, with both checkers: unions with and without an alias, `Result`, `A | null` (also for `half`, `lift(e)`, `lift("a")` and `none()`, each with the wrong instance nearer), `Id`, another library's `Either`. Nothing uses it yet. Gate: the tests of generic instances pass unedited.
3. The text, the errors, and Either's `@impl` tags, in `build`, `check --strict`, `watch`, the editor plugin and with the TypeScript 7.1 checker. Tests for each place that wants a type, for a call in a callback and in another generic call (all of `wanted/calls.ts` in the programs, with `A | null` and an `Id` instance in scope), and for each call that can't be written. Until pull request 4, a call whose `F` comes from an argument stays as it is today. The guide, an example in `docs/examples`, and the entry for `function-calls.ts` in `CLAUDE.md`.
4. With an argument and a wanted type, the argument is asked first: its type isn't changed by the place. Nothing of its type is left out, as an `Either | null` can't be given for an `F<A>` of Either. TypeScript narrows `const some: Option<number> = 4` to `number`. So if the type of an argument fits nothing, or only a type function that is a hole, the place is asked, and then the argument's declared type.
5. The check of `@impl` uses the same interface, so the expansion of `Kind` in printed text goes (`generateHKTExpandedType`), with its table of names, the rule that a name ending in `F` is a type function, and the entry in `CLAUDE.md`.
6. The instances of ApplicativeError and MonadError in the [table under Decisions](#decisions) that are missing: Option, Validated, Promise. effect's Option gets the error type `void`, as that table has it. `MonadThrow<F>` and `ApplicativeThrow<F>`, aliases for an `unknown` error, with a test that the lookup sees through them.

The old mechanism (`registerResultSource`, `ResultAlgebra`) is removed in a pull request of its own, which these don't wait for. fp and std register algebras for Option, Either and Promise, but no package here registers a source, so they are never used. The guide on specialization shows how to register one; that section goes with the code, and a changeset says so. The typeclasses move from fp to std with the data types, in Wave 2 of this PEP. Neither package has a `Result` type yet; it gets its instance when Wave 2 adds it.

### Open: a typeclass that can only fail

One `half` can't serve both Either and Promise. `MonadError<F, string>` can't be had for Promise, because its `handleErrorWith` would promise a `string` that a rejection needn't be, and the error of `MonadThrow` is `unknown`. A typeclass with `raiseError` and no handler (Cats has it as `Raise`) would do it. Recommended. It adds a typeclass, so Dean decides, before pull request 6.

### Limits

- **Only the typeclass that is asked for is looked at.** An `eitherMonadError` in scope doesn't serve for an `Applicative<F>` until Wave 5 of PEP-073. fp has a `Monad` instance for Option and none for `Applicative`, so a function that asks for an `Applicative<F>` is an error for it. Ask for the `Monad<F>` until then.
- **A promise where `await` or `async` wants what is inside.** For the promise itself, write `await one<PromiseF>()` or `return one<PromiseF>()`.
- **Calls that need their type arguments written,** as TypeScript reads `F` wrongly or not at all: a function that returns `F<number> | null`, or `F` with two element types (`[F<number>, F<string>]`), `reduce` where both the start and the callback are such calls, and a call with others in it that is itself in a callback or a generic call, for an `A | null`: `id(both(lift(1), lift("a")))`. It is an error without them, or takes `Id` if you have an instance of that. For a type such as Either, that last one works.
- **ts-patch and ts-jest** check the source before typesugar runs, so they have the errors of a plain editor.
- **A typeclass of your own that doesn't extend `HigherKinded<F>`:** typesugar fixes `F`, so its calls work. If you pass the instance of a subtypeclass by hand, write the type arguments: `lift<PromiseF, number>(4, promiseMonad)`.

### Risks

- **Deep types.** Comments in `@typesugar/macros` say that an earlier `Kind`, which TypeScript worked out always and not only for a known `F`, gave "excessively deep" errors, and `docs/ANALYSIS-language-design.md` that it was slow. This one does neither on fp and effect, but a user's deeper types might. The marker could come back then, with typesugar writing the type of the result into the checked text.
- **`__kind__`.** Code may rely on `Kind<OptionF, number>` having that member. The changeset says that it no longer does.

## Decisions

- **std owns the core functional typeclasses** (Dean, 2026-10-21: "std gets some FP
  typeclasses? That's okay"). The typeclasses that std features dispatch on move to
  `@typesugar/std`: Functor, Apply, Applicative, FlatMap, SemigroupK, MonoidK,
  Alternative and ParCombine, with the instances for JavaScript's own types (Promise,
  Array, Iterable, AsyncIterable). `@typesugar/fp` extends and re-exports them and adds
  its data types and their instances, so one definition of each typeclass exists and
  fp's types work in std's do-notation with no extra registration. Moving them is part
  of Wave 2.

- **The core data types move to std too; fp becomes advanced FP on top of std** (Dean,
  2026-10-21: "Do the split", choosing it over merging all of fp into std).
  - **Moves to `@typesugar/std`:** Option, Either/Result, Validated and NonEmptyList, with
    their instances and their `Destructure` extractors, plus Foldable and Traverse
    alongside the typeclasses above.
  - **Stays in `@typesugar/fp`, now depending on std:** IO and the effect helpers, Reader,
    State, Writer, Id, List, RemoteData, the law checkers, the advanced HKT helpers and the
    examples.
  - **Compatibility:** fp re-exports everything that moved, so existing imports keep
    working.
  - **The test bar:** a type moves only with tests up to std's standard. That also settles
    PEP-048's coverage condition on fp for the moved parts.
  - **Why:** std's own features (`match()` extractors, do-notation, the `Some(x)` →
    `x != null` zero-cost path) already depend on Option; Rust and Scala keep
    Option/Either/Result in their standard libraries; std has no Option of its own to
    reconcile; and std is tree-shaken ESM, so an unused type costs nothing.
  - **Sequencing:** part of Wave 2. It starts after PEP-008 Wave 11 (the `Destructure`
    retrofit) and the `derived<TC<T>>()` work land, because both touch fp's Option and
    Either.

- **Both Result and Either go to std, one Option** (Dean, 2026-10-21: "there is space
  for both result and either").
  - `Result<T, E>` (`{ ok: true; value } | { ok: false; error }`, then fp's
    `ZeroCostResult`, removed before 1.0 in the architecture review's API pruning) is the
    error type.
  - `Either<E, A>` (field-presence `Left`/`Right`, today fp's `data/either`) is the
    general two-way union.
  - Both get full instances and `Destructure` extractors, with conversions between them.
  - fp's two Options (`data/option` and `zero-cost`'s `ZeroCostOption`, both `T | null`)
    merge into one std `Option`. (`ZeroCostOption` was removed before 1.0, leaving
    `data/option`.)
- **A generic function names its instance** (Dean, 2026-12-28): `ME: MonadError<F, E> = implicit()`,
  with `ME.pure(x)` and `ME.raiseError(e)` in the body. It is explicit, and what Scala does: the
  signature says that the function can fail and with what, and a test can pass another instance.
  There are no `ok(x)` and `err(e)` that find an instance by themselves. This replaces that part of
  the next decision. Library functions `ok` and `err` with an `= implicit()` parameter of their own
  could be added later, without a change to code written this way.
- **`ApplicativeError` and `MonadError` move to std and replace `ResultAlgebra`** (Dean,
  2026-10-21). Return-type specialization (row 10) is `pure` plus `raiseError` with the
  typeclass taken out, keyed by type name. Instead, the instance of `ApplicativeError<F, E>` or
  `MonadError<F, E>` is resolved from scope and inlined. (Until 2026-12-28 this said that `ok(x)` /
  `err(e)` in a function returning `F<A>` do it; see the decision above.)

  | Type      | Instance                                   | E              | `raiseError(e)` compiles to |
  | --------- | ------------------------------------------ | -------------- | --------------------------- |
  | Result    | MonadError                                 | its error type | `{ ok: false, error: e }`   |
  | Either    | MonadError                                 | its Left type  | `{ left: e }`               |
  | Option    | MonadError                                 | `void`         | `null`                      |
  | Validated | ApplicativeError only (accumulates errors) | its error type | `Invalid(e)`                |
  | Promise   | MonadError                                 | `unknown`      | `Promise.reject(e)`         |

  Effect's instance lives in `@typesugar/effect`, and IO's stays in fp. Third-party result
  types take part by providing an instance. Generic code (`ME: MonadError<F, E> =
implicit()`) is specialized per call site, and do-notation's error recovery can use
  `handleErrorWith`. This needs the HKT machinery to resolve partially applied
  two-parameter constructors (`Result<_, E>`), which Wave 2 must prove first.

## Open questions

- **Structural vs nominal instance matching** (raised 2026-10-21, examples work on
  `case-study-fixes`). A type with no instance of its own can still use another type's
  instance when the two have the same shape: `Email` (a branded string with no Eq) would
  use `UserId`'s Eq. `case-study-fixes` made a type's own instance win over a same-shape
  one, but the structural fallback itself remains. It is the same family as "match by
  type, not by name": identity should decide, not shape. Options: nominal only (a missing
  instance is an error, and `derived<…>()` is one line); nominal first with a warning
  when falling back to a same-shape instance; or keep structural. Dean to decide.

- **Context bounds for implicits.** The boilerplate in `ME: MonadError<F, E> = implicit()`
  is the whole parameter, not the typeclass name. Scala 3 writes `def parse[F[_]: MonadThrow]`.
  A typesugar equivalent would declare the requirement on the type parameter and add
  the hidden parameter, but it has to be valid TypeScript and it changes the function's
  visible signature in `.d.ts`. That is a design of its own, not part of this PEP's waves.

- Unification cost. Resolving do-notation instances by unification runs per `<<`
  binding. It needs measuring on a large file; the instance index is per program, so it
  should be cheap, but nothing confirms that yet.
- `Promise` is not a lawful monad: `then` flattens nested promises. Its `FlatMap`
  instance is a pragmatic one. Document that, as fp libraries do.
