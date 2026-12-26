# PEP-074: What typesugar Copies When It Specializes a Call

**Status:** Accepted. Dean decided the four [questions](#decisions) on 26 December 2026. Waves 1 and 2 are built (#320, #325)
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
function contains_number(xs: number[], x: number): boolean {
  return xs.some((y) => y === x);
}
contains_number(ids, 7);
```

Where it doesn't, `typesugar expand` and the editor usually say why (TS9602). This PEP settles which of those are worth copying:

1. **The copies made today are repaired**: one can give a wrong answer, and one for a call inside a function is slower than no copy.
2. **Functions with loops, `try`, `throw` and `let` are copied.** A check refused them that wasn't needed any more.
3. **A package's code is never copied**, whether the package ships `.ts` or `.d.ts`. A call that passes a package's instance stays as it is written. The one exception is [typesugar's own](#is-binding-at-compile-time-right-for-javascript) `===` and the like for primitives.
4. **Functions from other files are left alone.**

## Is it worth it?

### In this repository few calls qualify

The 114 programs here (the package sources and the examples) report 34 skipped calls and make 13 copies. TS9602 gives only the first reason, so the table lists everything in the way of each call. A few calls are skipped with no report, for example of a generator.

| The called function                   | Calls | What stands in the way                                                           | After this PEP |
| ------------------------------------- | ----: | -------------------------------------------------------------------------------- | -------------- |
| Is in the same file                   |     1 | A loop                                                                           | Copied         |
| Is in the same file                   |     6 | A package's instance; one has a loop too                                         | As now         |
| Is in the same file                   |     4 | Its body calls something without the `= implicit()` argument                     | As now         |
| Is in another file of the project     |    12 | The file. All but one have a loop or a `throw`, and 10 pass a package's instance | As now         |
| Is seen only as built files (`.d.ts`) |    10 | Its body can't be read                                                           | As now         |
| Can't be found: `T.traverse(...)`     |     1 |                                                                                  | As now         |

### A copy helps when one function is used with types that differ

Times are for a hot call, for every ordered pair of instances. Above 1, the copy is faster.

| Function           | Used with                 | Node 22: median (10% to 90%) |              Node 26 |
| ------------------ | ------------------------- | ---------------------------: | -------------------: |
| Any of the six     | One type                  |                 0.96 to 1.05 |         1.00 to 1.18 |
| `find`, a loop     | `number` and another type |         **5.53** (4.33–9.84) | **7.00** (3.24–9.19) |
| `find`, a loop     | Two other types           |             0.99 (0.90–1.08) |     0.97 (0.68–1.38) |
| `evaluate`, a loop | Any two                   |             1.03 (0.83–3.12) |     1.04 (0.75–1.74) |
| `sort`, 20 items   | Any two                   |             1.23 (1.03–1.47) |     1.29 (1.07–1.70) |
| `eqSet`, 20 items  | Any two                   |             1.32 (1.06–1.66) |     1.29 (1.03–1.96) |
| `show`             | Any two                   |             1.00 (0.84–1.27) |     1.00 (0.71–1.39) |
| `lift2`            | Two monads                |        **5.72** (1.35–10.21) | **4.01** (1.13–7.71) |

These copies call the instance by name, `eqPoint.equals(y, x)`. A second, busier run also timed copies with the methods written in, which is what typesugar makes: the same for all but `lift2`, where they gained more (medians 8.0 and 5.6, against 5.3 and 4.3).

- **With one type a copy gains nothing.** The JavaScript engine does the same work while the program runs.
- **`find` with `number` and another type gains most.** The likely reason is that V8 stores arrays of numbers in another way than arrays of objects or strings, and a shared loop has to handle both. `evaluate` doesn't show it.
- **`lift2` gains because it passes callbacks** through the instance.
- **`sort` and `eqSet` gain a little, `show` nothing.**
- **More types change little.** `find` over 1,000 items took about 8 µs with two types, 7 with four and 7 with eight, against 1.1 with a copy (Node 22).

Over the first 100 calls, copies with the methods written in were up to twice as fast (`evaluate` over 100 items: 3.0 µs a call instead of 6.5). Copies that name the instance gained little there.

These are small benchmarks on one busy machine (Apple M5 Pro), so differences under a third mean little. No application was measured.

### Copies cost size

Six calls of one function with two instances minify to 236 B compressed without copies, 273 B with today's six copies, and 276 B with one for each instance. Uncompressed they are 450, 870 and 588 B.

## What is wrong with today's copies

**1. A function that is replaced later is copied anyway.** This prints `true true`. Without the copies it prints `true false`:

```typescript
let has = <A>(xs: A[], x: A, E: Eq<A>): boolean => xs.some((y) => E.equals(y, x));
const before = has([1], 1, eqId);
has = () => false;
console.log(before, has([1], 1, eqId));
```

**2. A copy for a call inside a function is made again each time the function runs.**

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

**3. A copied body can name a type that isn't there.** `const kept: A[] = …` is copied with its `A`, and `typesugar check --check=expanded` reports TS2304, "Cannot find name 'A'".

**4. The line between your code and a package's is the file extension.** An instance in a `.d.ts` isn't copied. One in a package that ships `.ts` is, whether the package is linked in a monorepo or installed.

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

An application is a weaker case: its lockfile fixes the versions. But typesugar can't tell an application from a library without a setting, so the rule is the same for both.

**One thing is written in place today:** `eqNumber.equals(a, b)` becomes `a === b`, and the same goes for the 16 instances of `Eq`, `Ord`, `Show` and `Hash` on primitives. That code belongs to `@typesugar/macros`, which generates the output anyway. It stays.

## Proposal

### 1. The code in a copy comes from one package

A copy is of a function in the same file, as today, and has the instance's methods written in. It is made only when the instance is the project's own:

| `import { eqPoint } from …`  | Resolves to                     | Today                          | After    |
| ---------------------------- | ------------------------------- | ------------------------------ | -------- |
| `"./points"`                 | A source file of the project    | Copied                         | The same |
| `"my-app"`                   | The project's own built `.d.ts` | No copy                        | The same |
| `"@acme/points"`             | A sibling's built `.d.ts`       | No copy                        | The same |
| `"@acme/points"`             | The sibling's `.ts` source      | Copied                         | No copy  |
| `"@acme/points"`, by `paths` | The sibling's `.ts` source      | Copied                         | No copy  |
| `"some-library"`             | An installed package            | No copy, unless it ships `.ts` | No copy  |

**The project ends at its `package.json`.** An instance's method is the project's own if the file it is written in is under the same named `package.json` as the call. typesugar already identifies packages this way (`packageNameOfFile`), so it needs no setting, and a sibling behaves in the same way before and after it is built. TypeScript's own answer, `isSourceFileFromExternalLibrary`, doesn't do: it changes when a tsconfig at the root includes both packages.

The same line holds for a method called directly. `eqPoint.equals(a, b)` becomes the method's body when `eqPoint` is the project's own, and stays a call when it is a package's. Only the 16 instances for primitives named above are written in place wherever they are imported from.

**For a hot function that is used with several types, declare the instance in your own source.** Then the call is copied:

```typescript
/** @impl Eq<number> */
const eqId: Eq<number> = { equals: (a, b) => a === b };
contains(ids, 7, eqId);
```

### 2. One copy in the module, for each instance and set of types

A copy is a function declaration at the top of the module, so it exists before any call runs, also when two files import each other. Every call in the file with the same instance and types shares it. The call passes the instance as written when

- the copy would use a name that can't be reached from the top of the module: a type, an instance or a helper that is declared inside a function or a `namespace`. A copy made inside the function would cost more than it saves;
- the function is a `let` or is assigned to later. TS9602 then says so.

### 3. The types of the call replace the function's type parameters

`const kept: A[]` becomes `const kept: number[]`. A type that can't be written at the top of the module means no copy.

### 4. Loops and other statements are copied

A check refused them, but the copy is a function with a body, where they are as good as anywhere. Without the check, each kind of statement gives the same output as the original: loops, `for await`, `switch`, labels, `try`/`catch`/`finally`, `throw`, `let` and closures in loops. Generators and functions that use `this` are still left as they are.

One thing had to be added for them. A copy of `let r = M.empty()` says `let r = { kind: "none" } as Shape`: without the type, `r` would be a `{ kind: string }`, and the check of the expanded code would fail. The type is the one that the call `M.empty()` has at that place. It is written on the value of a variable and wherever nothing else gives the code its type, and left out in a JavaScript file and for a plain `number`, `string` or `boolean`, unless the code is a literal that TypeScript would compare with another one: `const l = 0 as number` can still be compared with `1`.

A method that says it is a type guard keeps saying so: `if (M.is(x))` becomes `if (((v: unknown): v is Point => …)(x))`, because TypeScript can't tell from most guards' code what it says of `x`. It can for `typeof v === "string"` and `v instanceof Date`, which stay as they are. The extra function is called each time, as the method was. It is left out when the guard's type can't be written in the copy, which may then fail the expanded check. A function that declares a type with the name of the call's type isn't copied, since that name would mean the function's own type in the copy.

Of the 670 example and package files in the repository, one gets a new copy: `examples/implicits/basic.ts`, whose `findFirst` has a loop. No other file's code changed.

### What isn't built

**Functions from another file of the project.** The copy would need imports for every name the body uses, and a private helper can't be imported. Making the copy in the function's own file breaks one-file-at-a-time transforms, which bundlers use. Here, at most two calls would gain: ten of the twelve pass a package's instance.

**Copies of a package's functions or methods**, for the reasons above.

**Copies of your function that call a package's instance by name.** `contains(ids, 7, eqNumber)` could call a copy with `xs.some((y) => eqNumber.equals(y, x))`. That keeps the package's code in the package, and for `find`, used with numbers and another type, it was as fast as a copy with the method written in. But it adds output to calls that already work, and only six calls in this repository would get one. It can be asked again when a real program turns out to be slow for this reason.

### Each reason a call is skipped

| Reason                                     | Size | Main risk                                                   | When it can't be done safely  |
| ------------------------------------------ | ---- | ----------------------------------------------------------- | ----------------------------- |
| Loops and statements                       | S    | Types in the body, solved by step 3                         | The instance is passed        |
| A package's instance, named (not proposed) | M    | Finding a name that means the same at the top of the module | The instance is passed        |
| Another file of the project (not proposed) | L    | Names the copy can't reach; one-file transforms             | The instance is passed        |
| A package's code (not proposed)            | XL   | A build with old code in it                                 | It can't be detected reliably |

### Fit with generic instances

[PEP-073](PEP-073-generic-instances.md) writes a built instance as `(eqSet_eqString ??= eqSet(eqString))`. That is a value, not a declaration with methods to read, so a call that passes it isn't copied. `eqSet` is std's code, and stays there.

## Plan

| Wave                      | Size | Work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Stop if                                                                                                     |
| ------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **1. Repair the copies**  | M    | One copy, a function declaration at the top of the module. No copy that would use a name declared inside a function or a `namespace`, or of a function that is replaced. Types filled in. A package's `.ts` instance passed, and a method of it called, with its own reason in TS9602. The guide: a package's instance is passed even when its source is there, and when to declare your own; a section on mocks, and the wrong claims about sharing corrected. Tests: a call above the function's declaration, two files that import each other, overloads, a call whose type, instance or helper is local, a name that means something else in the function | A copy can't have correct types in the check of expanded code. Then functions with such types aren't copied |
| **2. Loops and the rest** | S    | Remove the check and its text in TS9602. Tests for each kind of statement, run with and without copies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Any program in the repository gives other output, or a new error in the check of expanded code              |

Nothing changes in the disk cache: a copy is part of its file's output ([PEP-075](PEP-075-one-cache.md)).

## Decisions

| Question                                                                            | Decision | Example                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1.** Does a package's code always stay in the package, also when it ships `.ts`? | Yes      | Your monorepo's `web` imports `eqPoint` from `@acme/points`, which resolves to source. Today `web`'s output contains the body of `eqPoint`. After: it calls `eqPoint`, before and after `points` is published |
| **D2.** Are functions with loops, `try`, `throw` and `let` copied?                  | Yes      | `for (const x of xs) if (E.equals(x, t)) return x;` is copied as `xs.some(…)` is. Used for numbers and for strings, a copy was about 3 to 5 times as fast                                                     |
| **D3.** Does your function get a copy that names a package's instance?              | Not now  | `contains(ids, 7, eqNumber)` with std's `eqNumber` passes it, as written. Asked again only if a real program is slow for this reason                                                                          |
| **D4.** Are functions from another file of the project copied?                      | No       | `import { contains } from "./lists"` and `contains(ids, 7, eqId)` keeps passing `eqId`                                                                                                                        |
