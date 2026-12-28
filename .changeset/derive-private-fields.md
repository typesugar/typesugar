---
"@typesugar/macros": patch
---

`@derive` on a class with a private or protected field no longer gives TS2341 in the check of the expanded code: what `Eq`, `Ord`, `Hash`, `Show`, `Clone`, `Debug`, `Semigroup` and `Monoid` make reads the field as `a["x"]`.
