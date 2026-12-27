---
"@typesugar/collections": minor
---

**`union(a, b)`, `sorted(xs)` and `new HashSet<Point>()` find their instances.** Passing them by hand still works, and is needed without typesugar's transformer.

Deprecated, and gone in 0.7.0: `HashSet`'s `toArray()` (write `[...set]`) and `HashMap`'s `getOrElse(k, fallback)` (write `getOrElse(map, k, fallback)`).
