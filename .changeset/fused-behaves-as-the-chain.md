---
"@typesugar/fusion": patch
---

`fused(chain)` behaves as the chain in more cases, and warns when it can't build a loop:

- A chain with `?.` is left as written. `fused(groups[key]?.map(f).reduce(g, 0))` threw where the chain gives `undefined`.
- The source is evaluated before the arguments of the steps, as in the chain: `lazy(q.splice(0, 2)).take(q.length)` took too many items.
- An array callback gets every argument the Array method passes when its type hides a parameter (`const f: (s: string) => number = parseInt`) or it reads `arguments`. After the first step, a callback that may read its array argument leaves the chain unfused, because the loop never builds that array.
- Each callback is created once, before the loop, instead of once per element.
- When a chain is left unfused, a warning says why.
- The loop type-checks where the chain does when a result has literal types, `any` or `unknown`, and when `lazy()` gets its item type from the call (`lazy<number>(new Set())`).

Smaller fixes:

- `range()` computes each item from the start, so `range(0, 1, 0.1)` gives 10 items, not 11.
- The length of a `vec()` follows the array it wraps, and `magnitude()` no longer overflows to `Infinity` when the result fits.
- `take(n)` inside `fused()` works where a local variable is called `Math`.
- A compiled `pipe` notices a callback that is reassigned by destructuring or a `for...of` loop.
- Bundlers keep `import "@typesugar/fusion/macros"`, which registers the macros.
