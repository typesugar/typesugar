# PEP-068: Compiling a Library's `pipe` into One Loop

**Status:** Implemented (Waves 1-2 on branch `pep-068-wave-1-package-identity`; Wave 3 is the remeda case study's Stage 2)
**Date:** 2026-12-06
**Author:** Claude (with Dean Povey)
**Related:** [PEP-050](PEP-050-shipping-typesugar-libraries.md) (shipping macros with a library),
[PEP-055](PEP-055-macro-package-discovery.md) (macro discovery and approval),
[PEP-042](PEP-042-fusion-kernels.md) (fusion phase 2), the remeda case study
(`typesugar/remeda-typesugar`, `CASE-STUDY.md` Stage 1 and findings F15-F21).

## Summary

remeda's `pipe(data, filter(f), map(g), take(10))` runs at 2.2 M ops/s on
10,000 items; the same chain as a hand-written loop runs at 27 M. typesugar's
`fused()` already emits that loop for its own `lazy()` chains (23 M), but
`lazy()` doesn't behave like `pipe` (case study F19), so rewriting call sites
to it would change what they do.

This PEP lets a library declare, in its own `./macros` entry, which of its
exports are lazy pipeline steps. typesugar then compiles a call of the
library's `pipe` into code that behaves exactly like the library's runtime
`pipe` (same results, same callback calls in the same order with the same
arguments), with one loop per run that `pipe` would fuse. A call it can't
prove equivalent is left as written. remeda is the first user.

## Context

### What remeda's `pipe` does (case study F19)

`pipe(input, ...fns)` (remeda 2.60, `pipe.ts`, `internal/fusedSequence.ts`,
`internal/iterableDataFirst.ts`) walks the functions in order, deciding each
branch at runtime:

- A function without a `lazy` property is called on the current value.
- A lazy function that is alone (the next function is missing or not lazy),
  or reducing (`find`, `first`), is called on the value: its data-last form
  when `Array.isArray(value)`, otherwise a one-step item-by-item run.
- When `Array.isArray(value)` and no step from here is stoppable (`take`,
  `find`, `first`) before the first reducing one, the step is called
  data-last and the walk continues.
- Otherwise the run of lazy functions from here (to the first non-lazy one,
  or through the first reducing one) is fused: `for...of` over the value,
  each item through each step.

In an item-by-item run each step counts its own index. A callback whose
`Function.length` is 0 or more than 2 also gets the items that reached its
step so far; any other gets a sentinel that throws when read. `take(n)` with
`n < 1` or `NaN` stops the run when the first item reaches it (the steps
before it still run on that item); otherwise it emits until its count,
decremented per item, drops below 1, so a fractional count rounds down. A
reducing run's result is the first item it emits (`undefined` if none). Every
step's arguments are evaluated before `pipe` runs.

### What stood in the way

- **F20.** `resolveModuleSpecifier` derived a declaration's module from its
  path, mapping any `/packages/<name>/` segment to `@typesugar/<name>`.
  remeda's `packages/remeda/src/pipe.ts` was "module `@typesugar/remeda`",
  and any monorepo with a `packages/core` was mistaken for typesugar.
- **F21.** `fused()` recognised a `lazy()` root by the callee's spelling and
  the result type's symbol name.
- **F17.** Fused and runtime `lazy(xs).take(NaN)` disagreed.

## Design

### 1. A declaration's module comes from its package (F20)

`packageNameOfFile(fileName)` in `@typesugar/core` is the one definition,
used by `resolveModuleSpecifier` (macro resolution) and by the diagnostic
suppression rules:

1. Under `node_modules`, the last `node_modules/<pkg>` segment. Package
   managers install a package at a path spelled with its name, so there the
   path is the name; this also covers in-memory test programs and the
   playground, which has no file system.
2. Otherwise, the `name` of the nearest `package.json` above the file that has
   one. A `package.json` without a `name` (`{"type":"module"}` in a build
   folder) is skipped.
3. Otherwise, no module.

typesugar's own packages are named `@typesugar/<name>`, so their resolution
doesn't change. Lookups are cached per directory for the life of the process;
a package renamed during a watch session needs a restart.

A package's own files importing it by name (remeda's tests import `"remeda"`
through a tsconfig `paths` entry onto `./src`) load its macros entry as
project code, without approval, as a relative import of it would (case study
F22). Before this, every remeda test file failed the PEP-055 approval gate
once remeda declared macros. Another package importing the name is still a
dependency and gated.

`@opaque`'s `resolveSourceModule` has its own copy of the path rule; PR #116
removes it. `macro-loader.ts`'s project-macro discovery ("the nearest
`package.json` decides, named or not") is a different question (whether a
package declares `typesugar.macros`) and is unchanged.

### 2. Identity of a function: an export of its package (F21)

`declaredExportOf(checker, expr)` (`@typesugar/core`) resolves an expression
through the checker, following imports and re-exports, to its declaration,
and returns (package, declared name) when the declaration is an export of its
own file. `import { lazy as l }`, `import * as F` and remeda's own
`import { map } from "./map"` all resolve; a local function that shares an
export's name (even in the same package) does not. `fused()` uses it for
`lazy()` roots, including the chain parser, which now stops at a `lazy()`
call reached through a namespace (`F.lazy(xs)`).

This is the identity macros are registered under, (module, export name).
Two exported declarations with the same name in different files of one
package would both match; remeda has none for its step names.

### 3. `take` and `drop` count like `slice` (F17)

`LazyPipeline` and `fused()` both read a count as `Math.trunc(n) || 0`:
`take(NaN)` takes nothing and `take(2.5)` takes 2, compiled or not.

### 4. `defineLazyPipe`

`@typesugar/fusion/macros` exports `defineLazyPipe`, called from a library's
`./macros` entry:

```ts
import { defineLazyPipe } from "@typesugar/fusion/macros";

defineLazyPipe({
  module: "remeda",
  pipe: "pipe",
  steps: { map: "map", filter: "filter", take: "take", find: "find", first: "first" },
  semantics: "remeda",
});
```

It registers an expression macro for the export `pipe` of `module`. `steps`
maps the module's export names to the step kinds the emitter implements
(`map`, `filter`, `take`, `find`, `first`). `semantics` names a behaviour the
emitter implements; `"remeda"` is the only one. A library whose `pipe`
behaves differently needs its own emitter, not a combination of flags.

### 5. What the macro emits

For each call:

1. The callee must resolve (`declaredExportOf`) to `module`'s `pipe`; the
   registry also matches a call by its local name, which imports don't mean.
2. Each step must be a function literal (a plain step) or a call whose callee
   resolves to one of `module`'s declared steps, with the arguments its kind
   takes. Anything else (a variable holding `map(f)`, an undeclared export,
   a spread) leaves the call as written, because it may be lazy at runtime
   and fuse with its neighbours.
3. Each callback must be a function literal, a `const`-bound one, or a
   function declaration the file never assigns to, and must not read
   `arguments`. Its `Function.length` (parameters before the first optional,
   defaulted or rest one) decides whether it gets the items so far; a
   callback that could observe a third argument it would get as the sentinel
   leaves the call as written.
4. A call with `await` or `yield` in its arguments, or no steps, is left as
   written.

The emitted code evaluates the input and every step argument once, in source
order, into `const`s (callbacks are called through their `const`, so the
nodes stay as written), then walks the steps as `pipe` does. Where `pipe`
tests `Array.isArray`, so does the emitted code: types can be wrong (remeda's
own tests pass generators typed as arrays), so the checker is not trusted to
remove a branch. A branch that runs a step whole emits the library's own
call in its data-first form (`map(v, f)`), so its behaviour is the library's
by construction: every step is dual (remeda's `purry`), and `map(v, f)` runs
the implementation `map(f)(v)` does. The data-first form is the one
TypeScript can type with `v` outside the `pipe` call. Each callback's `const`
is declared with the type its step gives it in the source, so the compiled
code type-checks where the source does and still checks each callback against
its step; a call whose step can't give one (its overloads failed) is left as
written, so its error isn't hidden. A run
`pipe` fuses becomes one labelled `for...of` loop with per-step index
counters, items-so-far arrays only for callbacks that can read them, remeda's
`take` counting, and `undefined` for an empty reducing run.

The macro is not `cacheable`: its expansion depends on types and on
declarations elsewhere in the file. `TYPESUGAR_VERBOSE=1` logs each call left
as written, with the reason.

### Known differences

- remeda's control values are registered symbols
  (`Symbol.for("remeda/lazy/skip")` and three others). A callback result or
  an input item equal to one of them changes remeda's fused run; the
  compiled loop treats it as an ordinary value.
- Only the five step kinds compile. remeda's other lazy functions (`drop`,
  `flatMap`, `unique`, `takeWhile`, ...) leave a call as written.

## Decisions (Dean, 2026-12-07)

- **D1. The library ships the step table.** remeda's own `./macros` entry
  calls `defineLazyPipe`, so typesugar holds no knowledge of third-party
  packages and a consumer approves the library's macros once (PEP-055). Part
  of the case study's purpose is to test how a package author supports
  typesugar. The entry is self-contained and opt-in: it is found through the
  package's `"typesugar": { "macros": … }` field and is not loaded until the
  consumer approves it. The same file could move unchanged into a typesugar-hosted
  package (for example `@typesugar/remeda`), found the same way when a
  project depends on it, if a library's maintainers don't adopt it. That
  relies on D2.
- **D2. A macro package can declare a pipe for another package.** `module`
  stays a free string, as it is for every macro, so an approved macro package
  can register macros for exports of packages it doesn't own. Restricting
  `module` to the package whose macros entry is loading would add little
  security, since an approved package's code already runs during the build,
  and would rule out the typesugar-hosted form in D1.

## Waves

1. **Identity and counts** (F20, F21, F17, F22): `packageNameOfFile`,
   `declaredExportOf`, `fused()`'s `lazy()` root by identity, `take`/`drop`
   counts, a package's self-import loading its macros as project code.
2. **`defineLazyPipe`** with the `remeda` semantics, tested against
   `fusion/src/__tests__/fixtures/fakeremeda` (remeda's protocol reproduced):
   hand-written cases from remeda's lazy tests and the case study's checks,
   and 200 generated pipes (random steps, counts, callback arities, and
   inputs: arrays, sparse arrays, Sets, iterators, generators) whose results
   and callback logs must match the runtime `pipe` exactly.
3. **Case study Stage 2** (in the fork): remeda's `./macros` entry, remeda's
   test suites run through the transformer, the Stage 1 bench and checks
   rerun against compiled `pipe`.

## Risks

- **Semantics drift.** A remeda release can change `pipe`. The library ships
  its step table, so a release that changes `pipe` must update or drop it;
  the emitter's tests pin the protocol it implements.
- **Code size.** One loop per call site instead of a shared `pipe`.
- **Coverage.** Calls with callbacks passed in from elsewhere (parameters,
  `vi.fn()` mocks, curried helpers) stay as written.

## Rejected alternatives

- **Rewrite call sites to `lazy()`.** Changes behaviour (F19).
- **Call remeda's lazy evaluators from a generated loop.** Keeps semantics
  without an emitter, but leaves a function call and a symbol check per item
  per step; Stage 1's numbers put the gain in the loop itself.
- **Trust the checker for `Array.isArray`.** Types are wrong in real code (an
  `as` cast, a test's `@ts-expect-error`), and the runtime check is cheap.
