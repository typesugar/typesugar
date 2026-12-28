---
"@typesugar/effect": minor
---

**The functions of `@typesugar/collections` work on Effect's collections.** Install that package and import `@typesugar/effect`: `union(a, b)`, `filterEntries(m, p)` and `head(xs)` then take a `HashSet`, a `HashMap` and a `Chunk`. Elements and keys are compared by Effect's `Equal`.

The instances are `effectSetLike`, `effectPersistentSetLike`, `effectMapLike`, `effectPersistentMapLike` and `chunkSeqOf`.
