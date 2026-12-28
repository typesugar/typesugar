---
"@typesugar/effect": minor
---

**The functions of `@typesugar/collections` work on Effect's collections.** Install that package and import `@typesugar/effect`: `union(a, b)`, `filterEntries(m, p)` and `head(xs)` then take a `HashSet`, a `HashMap` and a `Chunk`. Elements and keys are compared by Effect's `Equal`.

The instances are `effectSetLike`, `effectPersistentSetLike`, `effectMapLike`, `effectPersistentMapLike` and `chunkSeqOf`. If you wrote one of them yourself for `HashSet` or `HashMap`, as the README of `@typesugar/collections` showed, you can delete it: a file that has its own keeps using that one.
