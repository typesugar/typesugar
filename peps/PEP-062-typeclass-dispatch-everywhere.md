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

**Diagram:** [flow](PEP-062-wave-4-flow.html) (open in a browser; click a step). **Status:** design, 28 December 2026. Nothing is built.

A function can be generic in the type constructor it returns. The call says which one is wanted, that gives the instance, and specialization writes the instance's code in. A missing instance is a compile error. This is how Scala does it (Dean, 28 December 2026).

```typescript
import "typesugar/required";
import { implicit } from "typesugar";
import type { Either, MonadError } from "@typesugar/fp";

function half<F>(n: number, ME: MonadError<F, string> = implicit()): F<number> {
  return n % 2 ? ME.raiseError("odd") : ME.pure(n / 2);
}

const a: Either<string, number> = half(4); // Right(2)
```

|                                            | What happens today (measured on 4a3a11bb1)                                          | After this wave                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `half(4)`                                  | TS9001: `F` is taken to be `Either<string, number>`, the whole type                 | `F` is `EitherF<string>`                                               |
| `half<OptionF>(4)` for an `Option<number>` | The instance is found and written in, but TypeScript refuses the result (TS2740)    | The result is an `Option<number>`                                      |
| `/** @impl MonadError<OptionF, void> */`   | TS9305 on the tag. [#345](https://github.com/typesugar/typesugar/pull/345) fixes it | The tag is read                                                        |
| No instance for the wanted type            | TS9001, for a `MonadError<Set<number>, …>`                                          | TS9001, for `MonadError<F, string>` where `F<number>` is `Set<number>` |

### How it works

1. **`Kind<F, A>` becomes the type that it stands for.** `F<number>` is read as `Kind<F, number>`, which is only a marker today: `Kind<OptionF, number>` isn't an `Option<number>` to TypeScript. It becomes a conditional type, which TypeScript works out as soon as it knows `F`:

   ```typescript
   type Kind<F, A> = [F] extends [TypeFunction]
     ? (F & { readonly __kind__: A })["_"]
     : F & { readonly __kind__: A };
   ```

   In a generic function it stays as it is, so generic code is checked as before. What this costs and what it changes is under [Measured](#measured-the-new-kind).

   The typeclasses at the root (`Functor`, `Foldable`, `SemigroupK`, …) get a member `readonly _F?: F`, which never has a value. TypeScript reads `F` from it when an instance is given where a typeclass that it extends is asked for: a `Monad<PromiseF>` for an `Applicative<F>`. Without it, `F` would be taken for `Promise<unknown>`, as `Kind<PromiseF, A>` is a `Promise<A>` by then. fp's instances have this member today, and Effect's own typeclasses have one like it.

2. **The wanted type gives `F`.** TypeScript can say which type the place of a call wants: an annotation, a `return`, an argument, a member. The function's return type `Kind<F, number>` is laid beside it. For each instance of the typeclass, typesugar takes the type function's own declaration, `Either<E, this["__kind__"]>`, and matches it with `Either<string, number>`, as it matches a generic instance's `Eq<Set<A>>` with an `Eq<Set<number>>`. That gives `E` too. Types are compared by declaration, so another library's `Either` isn't this one.

3. **The instance goes into the call before TypeScript checks it**, as in [PEP-076](PEP-076-finding-instances.md): `half(4, eitherError())`. TypeScript infers `F` from it and checks the result against the annotation. Where only the annotation says one of the instance's own types, that is written too, `one(eitherMonad<string>())`, by PEP-076's rule for such an instance. Best match, then nearest, else an error, as for every instance.

4. **Specialization writes the instance's code in.** It does that today for a call with `F` written, and nothing changes.

An `F` that the call writes (`half<OptionF>(4)`), or that an enclosing function's own parameter has, is used as it is.

### Errors

| Code                                        | What it says                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `const s: Set<number> = half(4)`            | TS9001: no `MonadError<F, string>` where `F<number>` is `Set<number>`                               |
| `const x = half(4)`                         | TS9001: nothing says what `half` returns here. Give `x` a type, or write `half<EitherF<string>>(4)` |
| `const e: Either<number, number> = half(4)` | TS9014: the call has `string` where `eitherError` has `number`                                      |
| `const e: Either<string, string> = half(4)` | TypeScript's own TS2322                                                                             |

A plain editor, which doesn't have the instances, shows no error for a call with an annotation.

### Measured: the new `Kind`

Type checking gets about 1% dearer, and there is no "excessively deep" error (TS2589). These are fp's and effect's own sources (effect's from #345), with today's `Kind`, and with the new one, fp's instances typed as `Monad<OptionF>` and `_F`:

| TypeScript | CPU instructions, today → new | Types, today → new | Peak memory, today → new |
| ---------- | ----------------------------- | ------------------ | ------------------------ |
| 5.9.3      | 36.25 → 36.65 billion (+1.1%) | 39,300 → 42,878    | 424 → 433 MB             |
| 6.0.3      | 35.59 → 36.02 billion (+1.2%) | 39,302 → 42,880    | 424 → 435 MB             |
| 7.1.2      | 5.01 → 5.05 billion (+0.8%)   | 39,057 → 42,421    | 145 → 146 MB             |

Median of five runs, 28 December 2026, on a Mac under a load of 18 to 21. Check time varied more between runs than between the two forms, so instructions are given. A project of 60 files that uses fp, std and effect but no `Kind` has the same types and the same errors with both.

What changes for code that uses it, the same on the three versions:

- **An instance is what its typeclass says.** `optionMonad`, `eitherMonadError<string>()`, `ioMonad`, `stateMonad<number>()`, `optionTraverse` and effect's `effectOptionMonad` can all be given for a `Monad<OptionF>`, a `MonadError<EitherF<string>, string>` and so on. Today TypeScript refuses every one of these.
- **Types are inferred from arguments once `F` is known**, by the instance or by a written `F`. With an `M: Monad<OptionF>`, `M.map(some, (n) => …)` knows that `n` is a number, where today it is `unknown`; `flatMap` and `traverse(promiseMonad)(…)` give the right types too. In a generic body, `Kind<F, A>` gives `A` as before.
- **Hovers and errors** show `Kind<F, number>` while `F` is open, and `Option<number>` once it is known, where today they show `Kind<OptionF, number>`. An error about an open type gets two more lines, which spell out the conditional type.
- **A published `.d.ts`** says `Option<number>` for such a value, and a project with plain `tsc` checks against it. With today's `Kind`, the same project has three false errors.

### Does the function name its instance?

**Open: Dean decides.** The earlier decision says that `ok(x)` and `err(e)` in a function that returns `F<A>` find the instance by themselves. The other form is Scala's, where the function names it.

```typescript
// A. ok and err find the instance by themselves
function half<F>(n: number): F<number> {
  return n % 2 ? err("odd") : ok(n / 2);
}

// B. The function names its instance (recommended)
function half<F>(n: number, ME: MonadError<F, string> = implicit()): F<number> {
  return n % 2 ? ME.raiseError("odd") : ME.pure(n / 2);
}
```

|                                         | A. By themselves                                                                                                                             | B. Named                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Who calls it writes                     | `const a: Either<string, number> = half(4)`                                                                                                  | The same                         |
| What typesugar needs                    | A hidden parameter that it adds to the function, to its `.d.ts` and to every call; the typeclass and `E` have to be worked out from the body | Nothing beyond this wave         |
| What the signature says                 | Nothing: that the function can fail, and with what, shows only in the body                                                                   | `MonadError<F, string>`          |
| Passing another instance, as in a test  | Can't be done                                                                                                                                | `half(4, mine)`                  |
| Other typeclasses, such as a `Monad<F>` | Need a function like `ok` for each method                                                                                                    | Work the same way                |
| Price                                   | A second way to ask for an instance, next to `implicit()`                                                                                    | One parameter in the declaration |

**Recommendation: B**, and no `ok` and `err`. Where the return type is one type, its own constructors do that job already (`Right(x)`, `Left(e)`), and in a generic function `ME.pure` and `ME.raiseError` do. Two more names would be a second spelling ([PEP-070](PEP-070-one-form-per-feature.md)). A shorter form for the parameter is the open question on [context bounds](#open-questions), and would serve every typeclass.

### Pull requests

| #   | What                                                                                                                                                                                                                                                        | Size | Needs             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----------------- |
| 1   | `Kind<F, A>` is worked out by TypeScript. fp's instances are typed as what they are, `Monad<OptionF>`, and the copies of the typeclasses that stood in for that go. Gate: type checking of fp and effect costs at most 3% more instructions, with no TS2589 | M    | #345              |
| 2   | The wanted type gives `F`, with the errors above, in `build`, `check --strict`, `watch`, the editor plugin and the TypeScript 7.1 checker                                                                                                                   | L    | 1                 |
| 3   | The typeclasses from Functor to MonadError move to std, and fp re-exports them. `MonadThrow<F>` and `ApplicativeThrow<F>`. Instances for Either, Option, Validated and Promise                                                                              | M    | 1, PEP-073 Wave 2 |
| 4   | The lookup of an intrinsic by its bare name goes. Guides, and an example that `docs/examples` runs                                                                                                                                                          | S    | 2, 3              |

The old mechanism (`registerResultSource`, `ResultAlgebra`) is removed in a pull request of its own.

**Result has no instance yet**: neither std nor fp has such a type. It gets one when Wave 2 of this PEP adds it. A user's or another library's result type takes part by declaring a type function and an instance.

### Limits

- **An argument doesn't say `F`.** In `twice(fa: F<A>, f: (a: A) => A, F: Functor<F> = implicit())`, TypeScript can't work out `A` from an `Option<number>`, even with the instance in the call. Write `twice<OptionF, number>(…)`, as today.
- **A user's own typeclass without `_F`:** typesugar writes `F` where TypeScript would infer another one, as PEP-076 does. Who passes the instance of a subtypeclass by hand has to write it: `lift<PromiseF>(4, promiseMonad)`.
- **One function doesn't serve both an error type of its own and Promise.** A Promise's error is `unknown`, and a handler for a `string` can't take that. A function for both asks for a `MonadThrow<F>`.
- **In an `async` function, `return half(4)` wants the value inside the promise.** For `F` as Promise, write `half<PromiseF>(4)`.

### Risks

- fp avoids `Monad<OptionF>` today for "excessively deep" types. The measurement above doesn't show that error, but a user's deeper types might. The marker could come back then, with typesugar writing the type of the result into the call.
- A user's code may rely on `Kind<OptionF, number>` having the member `__kind__`. The changeset says so.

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
- **`ApplicativeError` and `MonadError` move to std and replace `ResultAlgebra`** (Dean,
  2026-10-21). Return-type specialization (row 10) is `pure` plus `raiseError` with the
  typeclass taken out, keyed by type name. Instead, `ok(x)` / `err(e)` in a function
  returning `F<A>` resolve `ApplicativeError<F, E>` from scope and inline it:

  | Type      | Instance                                   | E              | `err(e)` compiles to      |
  | --------- | ------------------------------------------ | -------------- | ------------------------- |
  | Result    | MonadError                                 | its error type | `{ ok: false, error: e }` |
  | Either    | MonadError                                 | its Left type  | `{ left: e }`             |
  | Option    | MonadError                                 | `void`         | `null`                    |
  | Validated | ApplicativeError only (accumulates errors) | its error type | `Invalid(e)`              |
  | Promise   | MonadError                                 | `unknown`      | `Promise.reject(e)`       |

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
