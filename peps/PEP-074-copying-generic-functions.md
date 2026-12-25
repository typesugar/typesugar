# PEP-074: What typesugar Copies When It Specializes a Call

**Status:** Draft. The four [decisions](#decisions) are open
**Date:** 2026-12-25
**Author:** Claude (with Dean Povey)
**Related:** [PEP-053](PEP-053-always-on-specialization.md) (specialization is automatic), [PEP-055](PEP-055-macro-package-discovery.md) (which packages are trusted), [PEP-073](PEP-073-generic-instances.md) (generic instances), [PEP-075](PEP-075-one-cache.md) (caching)
**Diagram:** [flow](PEP-074-copying-generic-functions-flow.html) (open in a browser; click a step)
**Evidence:** [scripts and measurements](reviews/2026-12-specialization-caching/README.md)

## Summary

When a call passes a known instance, typesugar can make a copy of the called function for that instance:

```typescript
/** @impl Eq<number> */
const eqId: Eq<number> = { equals: (a, b) => a === b };

function contains<A>(xs: A[], x: A, E: Eq<A>): boolean {
  return xs.some((y) => E.equals(y, x));
}
contains(ids, 7, eqId);

// becomes
const contains_number = (xs: number[], x: number) => xs.some((y) => y === x);
contains_number(ids, 7);
```

TS9602 reports the calls where it doesn't. This PEP asks which of those are worth copying. The answer is few of them:

| Skipped because                                              | Calls | Recommendation                                                               |
| ------------------------------------------------------------ | ----: | ---------------------------------------------------------------------------- |
| The instance or the function comes from a package            |    24 | Don't copy. Say so as the rule, and apply it to packages that ship `.ts` too |
| The function is imported from another file of the project    |     3 | Don't build                                                                  |
| The body calls something without its `= implicit()` argument |     4 | Leave                                                                        |
| The body can't be found, as with `T.traverse(...)`           |     2 | Leave                                                                        |
| The body has a loop, `try`, `throw` or `let`                 |     1 | Copy. The limit is a check that isn't needed any more                        |

Before that, the copies made today need three repairs. Those are worth more than any new copy.

## Is it worth it?

### Few calls are skipped, and few are copied

The 114 programs in this repository (the package sources and the examples) skip 34 calls and copy 13. One of the 34 has a loop.

### A copy helps only when a function is used with several types

Times are for a hot call. The table compares passing the instance with calling a copy, over every ordered pair of instances. Above 1, the copy is faster.

| Function             | One type | Two types, Node 22: median (10% to 90%) | Two types, Node 26 |
| -------------------- | -------: | --------------------------------------: | -----------------: |
| `find`, a loop       |     1.00 |                        1.01 (0.90–5.68) |   1.03 (0.69–7.00) |
| `evaluate`, a loop   |     1.02 |                        1.03 (0.83–3.12) |   1.04 (0.75–1.74) |
| `show`               |     1.18 |                        1.00 (0.84–1.27) |   1.00 (0.71–1.39) |
| `sort`, 20 items     |     1.04 |                        1.23 (1.03–1.47) |   1.29 (1.07–1.70) |
| `eqSet`, 20 items    |     1.01 |                        1.32 (1.06–1.66) |   1.29 (1.03–1.96) |
| `lift2` over a monad |     1.11 |                       5.72 (1.35–10.21) |   4.01 (1.13–7.71) |

The one-type column is Node 26, where single pairs vary from 0.63 to 1.53, so none of it is a gain.

- **For most functions the JavaScript engine already does the work** while the program runs.
- **`lift2` is the exception.** It passes callbacks through the instance, and a copy saves 24 to 41 ns a call.
- **Start-up is mixed.** Over the first 100 calls, copies of cheap loops were up to half as fast again. Others were no faster.

These are small benchmarks on one machine (Apple M5 Pro), run while other work was going on. No application was measured.

### Copies cost size

Six calls of one function with two instances minify to 236 B compressed without copies, 273 B with today's six copies, and 276 B with one for each instance. Uncompressed they are 450, 870 and 588 B.

## What is wrong with today's copies

**1. A copy for a call inside a function is made again each time the function runs.**

```typescript
export function hasId(ids: number[], id: number) {
  return contains(ids, id, eqId);
}

// today
export function hasId(ids: number[], id: number) {
  const contains_number = (xs: number[], x: number) => …; // created on every call
  return contains_number(ids, id);
}
```

On a one-item array that takes 5.8 ns, against 2.1 ns with the instance passed and 2.0 ns with the copy in the module (Node 22; 4.8, 1.7 and 1.7 on Node 26). At 100 items the difference is within the noise. The [guide](../docs/guides/specialize.md) says that copies go to the top of the module and are shared. For calls inside functions neither is true.

**2. A copied body can name a type that isn't there.** `const kept: A[] = …` is copied with its `A`, and `typesugar check --check=expanded` reports TS2304, "Cannot find name 'A'".

**3. The line between your code and a package's is the file extension.** An instance in a `.d.ts` isn't copied. One in a package that ships `.ts` is, whether the package is linked in a monorepo or installed.

## Is binding at compile time right for JavaScript?

A copy fixes at build time what JavaScript normally looks up at run time. Other languages limit this at the same place, the package boundary:

| Language   | Rule                                                                                                                                                                                                                                                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript | On [const enums](https://www.typescriptlang.org/docs/handbook/enums.html#const-enum-pitfalls): "You can easily inline values from version A of a dependency at compile time, and import version B at runtime." It advises against publishing them, and says that inlining a project's own enums "is not problematic" |
| Swift      | A function's body is visible to other modules only with [`@inlinable`](https://github.com/swiftlang/swift/blob/main/docs/LibraryEvolution.rst). A later change to it "will not affect existing clients"                                                                                                              |
| Kotlin     | A public [`inline` function](https://kotlinlang.org/docs/inline-functions.html) can't use non-public declarations unless they are marked `@PublishedApi`, because a caller may not be recompiled after a change                                                                                                      |
| Haskell    | A function can be [specialized from another module](https://downloads.haskell.org/ghc/latest/docs/users_guide/exts/pragmas.html) if it was marked `INLINABLE` where it was defined                                                                                                                                   |
| Rust       | Copies generic functions for every type, dependencies' too. It "comes at the cost of [compile time … and binary size](https://rustc-dev-guide.rust-lang.org/backend/monomorph.html)". Cargo builds dependencies from source in the same build, so a copy can't disagree with the original                            |
| Go         | Makes one copy for each [memory shape](https://go.googlesource.com/proposal/+/refs/heads/master/design/generics-implementation-gcshape.md) and passes a dictionary for the rest                                                                                                                                      |

For JavaScript this gives a clear split.

**Inside a project a copy is safe.** The function, the instance and the call are built together. One thing changes: code that is copied can't be replaced while the program runs. After `vi.spyOn(eqPoint, "equals")`, a copy still runs the original. `// @no-specialize` on the call prevents the copy.

**Across packages it isn't:**

- **Versions.** The published code of a library would contain its dependency's code from the day of the build. A user who installs a fixed version of the dependency still runs the old code. Tests miss it, because they run with the version that was copied.
- **Patches and mocks** of the package have no effect on the copy.
- **Module state.** A body that uses a private variable or a class of its module can't be copied without a second one of each.
- **Trust.** [PEP-055](PEP-055-macro-package-discovery.md) asks before a package's macros run. Copying would write an unapproved package's code into the user's output.

An application is a weaker case: its lockfile fixes the versions. But typesugar can't tell an application from a library without a setting, and the measurements don't justify one.

**One thing is written in place today:** `eqNumber.equals(a, b)` becomes `a === b`, and the same goes for the 16 instances of `Eq`, `Ord`, `Show` and `Hash` on primitives. That code belongs to `@typesugar/macros`, which generates the output anyway. It stays.

## Proposal

### 1. The project ends where an import names a package

A copy takes code only from files that the project's own imports reach by a relative path or by `paths`. A module reached by a package name is another package, whatever its extension. TypeScript already answers this (`Program.isSourceFileFromExternalLibrary`), so it needs no rule or setting of our own.

| Monorepo setup                                       | `import { eqPoint } from …` | Copied today | Copied after |
| ---------------------------------------------------- | --------------------------- | ------------ | ------------ |
| Sibling package, resolved to its built `.d.ts`       | `"@acme/points"`            | No           | No           |
| Sibling package, resolved to its `.ts` source        | `"@acme/points"`            | Yes          | No           |
| The same source, mapped with `paths` in the tsconfig | `"@acme/points"`            | Yes          | Yes          |
| A relative import into the sibling's folder          | `"../../points/src"`        | Yes          | Yes          |

So a sibling behaves in the same way before and after it is built or published. With `paths`, the author has told TypeScript that the files belong to this project.

For a hot path with a package's instance, declare your own. The guide says this, inside a long bullet; it gets its own section:

```typescript
/** @impl Ord<number> */
const byNumber: Ord<number> = { compare: (a, b) => a - b };
```

### 2. One copy for each instance, in the module

A copy goes beside the function it copies, and every call in the file with the same instance shares it. Where that isn't possible, because the instance or a type is declared inside a function, the call passes the instance as written. A copy that is made on every run costs more than it saves.

### 3. The types of the call replace the function's type parameters

`const kept: A[]` becomes `const kept: number[]`. A type that can't be written at the copy's place means no copy.

### 4. Loops and other statements are copied

The check that refuses them dates from when a copy had to be one expression. A copy is a function with a body now. With the check removed, `for`, `while`, `for await`, `switch`, labels, `try`/`catch`/`finally`, `throw`, `let` and closures in loops all gave the same output as the original. All tests of the engine and the macros passed, except the one that expects the message. Generators and functions that use `this` are still left as they are.

This removes a rule more than it adds speed.

### What isn't built

**Functions from another file of the project.** The copy would need imports for every name the body uses, and a private helper can't be imported. Making the copy in the function's own file breaks one-file-at-a-time transforms, which bundlers use. Three calls would gain.

**Copies of your function that name a package's instance.** This is possible without copying any package code:

```typescript
const contains_number = (xs: number[], x: number) => xs.some((y) => eqNum.equals(y, x));
```

Such a copy measured as fast as one with the methods written in, except for `lift2` (3.9 against 2.9 ns). It has none of the version problems, since `eqNum` is still imported. It is the first thing to build if package instances turn out to matter. The repository has few such calls, and those are mostly of the kinds that gain nothing.

### Each reason, if it were built

| Reason                      | Size | Main risk                                                                         | When it can't be done safely  |
| --------------------------- | ---- | --------------------------------------------------------------------------------- | ----------------------------- |
| Loops and statements        | S    | Types in the body, solved by step 3                                               | The instance is passed        |
| Another file of the project | L    | Names the copy can't reach; one-file transforms                                   | The instance is passed        |
| A package's instance, named | M    | The package may not export the name                                               | The instance is passed        |
| A package's code            | XL   | Everything under [compile time](#is-binding-at-compile-time-right-for-javascript) | It can't be detected reliably |

### Fit with generic instances

[PEP-073](PEP-073-generic-instances.md) writes a built instance as `(eqSet_eqString ??= eqSet(eqString))`. That is a value, not a declaration with methods to read, so a call that passes it isn't copied. `eqSet` is std's code, and stays there.

## Plan

| Wave                      | Size | Work                                                                                                                                                             | Stop if                                                                                                     |
| ------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **1. Repair the copies**  | M    | One copy in the module. Types filled in. The package line. The guide: a section on package instances, one on mocks, and the wrong claims about sharing corrected | A copy can't have correct types in the check of expanded code. Then functions with such types aren't copied |
| **2. Loops and the rest** | S    | Remove the check and its text in TS9602. Tests for each kind of statement, run with and without copies                                                           | Any program in the repository gives other output, or a new error in the check of expanded code              |

Nothing changes in the disk cache: a copy is part of its file's output ([PEP-075](PEP-075-one-cache.md)).

## Decisions

| Question                                                                   | Recommendation | Example                                                                                                                                                                                                      |
| -------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **D1.** Does copying stop at the package's name, for `.ts` packages too?   | Yes            | Your monorepo's `web` imports `eqPoint` from `@acme/points`, which resolves to source. Today `web`'s output contains the body of `eqPoint`. After: it calls `eqPoint`, as it does once `points` is published |
| **D2.** Are functions with loops, `try`, `throw` and `let` copied?         | Yes            | `for (const x of xs) if (E.equals(x, t)) return x;` is copied as `xs.some(…)` is. Little speed, one rule less                                                                                                |
| **D3.** Are functions from another file of the project copied?             | No             | `import { contains } from "./lists"` and `contains(ids, 7, eqId)` keeps passing `eqId`                                                                                                                       |
| **D4.** Does your own function get a copy that names a package's instance? | Not now        | `contains(ids, 7, eqNum)` with `eqNum` from a package. Reopen if a real program spends its time in code like `lift2`                                                                                         |
