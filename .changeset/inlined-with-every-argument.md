---
"@typesugar/macros": patch
---

An instance's method that takes fewer arguments than its typeclass gives it (`equals: () => true`) no longer becomes a
function called with arguments TypeScript refuses, such as `(() => true)(a, b)` or `((a) => a)(6, ...ns)`: `tsc` reported
those in expanded code. `eq.equals(a, b)` is now `true`. The method is called as written where an extra argument does
something, or a spread that isn't of a tuple may hold too many.
