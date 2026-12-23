# Loop Fusion

Single-pass iterator pipelines with zero intermediate allocations — `.filter().map().reduce()` runs in one loop.

Inspired by Blitz++/Eigen expression templates and Rust's zero-cost iterator adapters.

> **Two levels of fusion.** `lazy()` fuses at runtime through the `LazyPipeline` class: one pass, no intermediate arrays, but the pipeline object exists at runtime. With the typesugar transformer, wrapping a chain in `fused(...)` compiles it to a single loop with no pipeline object at all (see [Compile-Time Fusion](#compile-time-fusion-with-fused)).

## The Problem

Standard array method chains allocate intermediate arrays at every step:

```typescript
const result = users
  .filter((u) => u.active) // pass 1 — intermediate array
  .map((u) => u.score * 2) // pass 2 — intermediate array
  .reduce((a, b) => a + b, 0); // pass 3
```

Three passes over the data, two throwaway arrays. For large datasets, this matters.

## Quick Start

```bash
npm install @typesugar/fusion
```

```typescript
import { lazy } from "@typesugar/fusion";

// 1 pass, 0 intermediate arrays
const result = lazy(users)
  .filter((u) => u.active)
  .map((u) => u.score * 2)
  .reduce((a, b) => a + b, 0);
```

`lazy()` wraps any iterable (arrays, Sets, Maps, generators) and collects operations into a pipeline. Nothing executes until you call a terminal operation.

## Pipeline Operations

### Intermediate (chainable, lazy)

```typescript
import { lazy } from "@typesugar/fusion";

lazy(data)
  .map((x) => x * 2) // transform each element
  .filter((x) => x > 10) // keep matching elements
  .flatMap((x) => [x, x + 1]) // map and flatten
  .take(5) // first 5 elements
  .drop(2) // skip first 2
  .takeWhile((x) => x < 100) // take while condition holds
  .dropWhile((x) => x < 10); // skip while condition holds
```

These build up the pipeline description. No work happens yet.

### Terminal (execute the pipeline)

```typescript
const p = lazy(data).filter((x) => x > 0);

p.toArray(); // T[] — collect results
p.reduce((a, b) => a + b, 0); // fold left
p.find((x) => x > 100); // first match or null
p.some((x) => x > 100); // any match?
p.every((x) => x > 0); // all match?
p.count(); // count elements
p.forEach((x) => console.log(x)); // side effects
p.first(); // first element or null
p.last(); // last element or null
p.sum(); // sum (number pipelines)
p.min(); // minimum (optional comparator: .min(cmp))
p.max(); // maximum (optional comparator: .max(cmp))
p.groupBy((x) => x.category); // Map<K, T[]>
p.toMap(
  (x) => x.id,
  (x) => x
); // Map<K, V>
p.join(", "); // join strings
```

Calling any terminal runs the entire pipeline in a single pass.

A pipeline is also an iterable, computed one item at a time. It works in `for...of` and spread, and as the source of
another pipeline:

```typescript
for (const n of range(1, Infinity).filter((x) => x % 7 === 0)) {
  if (n > 30) break; // 7, 14, 21, 28
}

lazy([1, 2, 3])
  .flatMap((n) => range(0, n))
  .toArray(); // [0, 0, 1, 0, 1, 2]
```

## Infinite Sources

Generate data on the fly — combined with `take()`, these are safe to use:

```typescript
import { range, iterate, repeat, generate } from "@typesugar/fusion";

range(0, 10); // [0, 1, 2, ..., 9]
range(0, 10, 2); // [0, 2, 4, 6, 8]

iterate(1, (x) => x * 2)
  .take(5)
  .toArray(); // [1, 2, 4, 8, 16]
repeat("x").take(3).toArray(); // ["x", "x", "x"]
generate(Math.random).take(4).toArray(); // 4 random numbers

// First 10 squares of odd numbers
range(1, Infinity)
  .filter((x) => x % 2 !== 0)
  .map((x) => x * x)
  .take(10)
  .toArray();
// [1, 9, 25, 49, 81, 121, 169, 225, 289, 361]
```

`take()` and `takeWhile()` provide early termination — the pipeline stops as soon as enough elements are collected.
This holds inside `flatMap` too: with an endless generator `naturals`, `lazy([1]).flatMap(naturals).take(3)` reads three
items. `take(0)` reads none. A pipeline closes its source, and the iterable passed to `zip`, as `for...of` does, so a
generator object can be used in one run only.

## Vector Operations

For element-wise numeric array math (think NumPy-lite):

```typescript
import { vec, add, sub, mul, scale, dot, magnitude, normalize } from "@typesugar/fusion";

const a = vec([1, 2, 3]);
const b = vec([4, 5, 6]);

add(a, b); // vec([5, 7, 9])
sub(a, b); // vec([-3, -3, -3])
mul(a, b); // vec([4, 10, 18]) — element-wise product
scale(a, 10); // vec([10, 20, 30])
dot(a, b); // 32
magnitude(a); // 3.741...
normalize(a); // unit vector in same direction
```

## Single-Pass Guarantee

Here's what happens under the hood for a fused pipeline:

```
lazy(data).filter(pred).map(f).take(100).toArray()

For each element in data:
  1. Does pred(element) pass?  → no: skip, next element
  2. Apply f(element)
  3. Add to results
  4. Have 100 results?  → yes: stop immediately

Total: 1 partial pass, 0 intermediate allocations
```

Compare to the multi-pass equivalent:

```
data.filter(pred)  → full pass, allocates array
    .map(f)        → full pass, allocates array
    .slice(0, 100) → allocates array
```

The fused version touches each element at most once and stops early.

## Compile-Time Fusion with `fused()`

`lazy()` alone is runtime fusion: each element flows through every step before the next
one starts, nothing is allocated between steps, and `take(5)` stops after five elements.
The `LazyPipeline` object itself still exists at runtime.

`fused(chain)` removes it. The transformer reads the whole chain at compile time and emits
one loop in place of the call:

```typescript
import { fused, lazy } from "@typesugar/fusion";

const total = fused(
  users
    .filter((u) => u.active)
    .map((u) => u.score * 2)
    .reduce((a, b) => a + b, 0)
);

const sum = fused(
  lazy(users)
    .filter((u) => u.active)
    .map((u) => u.score)
    .sum()
);
```

`total` compiles to (generated names shortened):

```typescript
const total = (() => {
  const src = users;
  const isActive = (u) => u.active;
  const score = (u) => u.score * 2;
  const add = (a, b) => a + b;
  let acc = 0;
  for (const el of src) {
    if (!isActive(el)) continue;
    const v = score(el);
    acc = add(acc, v);
  }
  return acc;
})();
```

Two chain shapes are fused, each keeping its own semantics:

| Root              | Intermediate steps      | Terminal steps                                                                           | Callbacks receive                                                                    |
| ----------------- | ----------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| An array or tuple | `map`, `filter`         | `reduce` (with an initial value), `find`, `some`, `every`, `forEach`                     | `(value, index, array)`, as the Array methods pass them                              |
| `lazy(iterable)`  | `map`, `filter`, `take` | `toArray`, `reduce`, `sum`, `count`, `find`, `some`, `every`, `forEach`, `first`, `last` | the value only; `find`/`first`/`last` return `null` when empty, as LazyPipeline does |

Any other chain is left unfused: `fused(chain)` becomes plain `chain`, and a compiler warning says
why. The usual reasons:

- **A step the loop doesn't run**, such as `sort`, `slice`, `flatMap` or `drop`, or no final step
  that gives a result (`fused(xs.map(f))`).
- **Another receiver**: `range(...)`, or a pipeline held in a variable. The `lazy(...)` call must be
  written in the chain.
- **`?.` in the chain**, which can make the whole chain `undefined`.
- **A callback that may read its array argument, after the first step.** The loop never builds that
  array. This includes a callback whose code the compiler can't see, such as a parameter or a
  package's function: write it as an arrow, `.map((x) => format(x))`.
- **`await` or `yield`** in an argument, which the loop's wrapper function would capture.

Without the transformer, `fused` is the identity function.

A fused array chain runs item by item: each element goes through every step before the next
element starts, where Array methods run one whole step at a time. The result is the same when the
callbacks only compute a value from their arguments. It can differ in these cases:

- **Callbacks with side effects** run in a different order. When `find`, `some` or `every` stops
  early, the earlier steps don't run for the remaining items, so a callback that would have thrown
  on one of them doesn't.
- **An argument that reads what an earlier step's callback wrote** sees the value from before the
  loop: the source and all the arguments are evaluated first, left to right. In
  `xs.map((x) => (n += x)).reduce(add, n)`, `n` is read before the `map` runs.
- **Holes** in a sparse array reach the callbacks as `undefined`.
- **Items a callback appends** to the array are visited.

`take(n)` and `drop(n)` count like `slice`, with or without `fused()`: a fractional count is
truncated (`take(2.5)` takes 2) and `NaN` counts as 0.

`fused()` recognises `lazy` by what it is, not by its name: `import { lazy as l }` and
`F.lazy(...)` through `import * as F` fuse, and a function of your own called `lazy` does not.

## Compiling a library's `pipe`

A library with its own lazy `pipe` (remeda's `pipe(data, filter(f), map(g), take(10))`) can
have typesugar compile each call into one loop with the library's semantics, by declaring its
steps in its `./macros` entry ([PEP-068](https://github.com/typesugar/typesugar/blob/main/peps/PEP-068-compiled-pipes.md)):

```typescript
import { defineLazyPipe } from "@typesugar/fusion/macros";

defineLazyPipe({
  module: "remeda", // the package's name
  pipe: "pipe", // its pipe export
  steps: { map: "map", filter: "filter", take: "take", find: "find", first: "first" },
  semantics: "remeda",
});
```

A compiled call gives the same results and makes the same callback calls, in the same order
and with the same arguments, as the library's runtime `pipe`; where `pipe` decides at runtime
whether its input is an array, so does the compiled code. A call is left as written when a step
isn't one of the declared exports, a callback is passed in from elsewhere (a parameter, a
mock), or an argument contains `await` or `yield`. `TYPESUGAR_VERBOSE=1` logs each call left as
written and why, as is a call with a type error in a step's arguments (the compiled code would
hide it). `"remeda"` is the only semantics implemented; the step kinds are `map`,
`filter`, `take`, `find` and `first`. Under it every step is dual, as remeda's are: the
data-first call `map(data, f)` runs what the data-last `map(f)(data)` runs. A step that runs
over a whole array is compiled to the data-first call, the form TypeScript can type outside
`pipe`. Each callback is declared with the type its step gave it in the `pipe` call, so the
compiled code type-checks where the call did and still checks the callback against its step.

## Zero-Cost Guarantee

- **`lazy()`:** no intermediate collections (a `.filter().map().take()` chain is one pass), but
  one `LazyPipeline` object per pipeline.
- **`fused(...)`:** no pipeline object and no method dispatch: the chain becomes the loop you
  would write by hand.

## Which One to Use

| Situation                                                                                 | Use                 |
| ----------------------------------------------------------------------------------------- | ------------------- |
| A chain `fused()` supports, compiled with the transformer                                 | `fused(...)`        |
| The chain can stop early (`take`, `find`, `some`), and the source is long                 | `lazy()`            |
| The source is generated, endless, or too big to hold as an array (`range()`, a generator) | `lazy()`            |
| Any other pass over an array                                                              | Plain array methods |

`lazy()` saves the intermediate arrays, not time. Each item goes through a function call per step, so a chain that reads
the whole array usually runs slower than the same Array methods, however many steps it has. What it saves is the work
after an early stop, and memory: between steps it holds one item at a time.

## Integration

`@typesugar/fusion` is designed to interoperate with the rest of the typesugar ecosystem:

- **Any Iterable source** — `lazy()` accepts any `Iterable`: plain arrays, Sets, Maps, strings, generators and other pipelines. `@typesugar/std`'s `Range` and `@typesugar/fp`'s `List` are plain data, not iterables, so convert them to an array first (for a Range, `toArray(range)` from `@typesugar/std`).
- **Vec + numeric math** — `vec()` operations (`add`, `scale`, `dot`, etc.) provide SIMD-style element-wise arithmetic on numeric arrays, complementing the iterator pipeline for batch math workloads.
- **Macro registration** — the `fused` macro is loaded from the package's `./macros` entry, like every other typesugar macro package. `lazy` is a plain runtime function, not a macro.

## What's Next

- [API Reference](/reference/packages#fusion)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/fusion)
