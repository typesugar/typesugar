---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

Three caches that nothing used are gone, with their options:

- the cache of macro results: `cacheable` in a macro's definition, `cacheDir`, `MacroExpansionCache`, `ctx.expansionCache`, `saveExpansionCache` and `getExpansionCacheStats`. No macro of typesugar's set `cacheable: true`, so nothing gets slower
- its second level for derived instances
- a layer of preprocessed text in `TransformCache`, with its methods, `PreprocessedCacheEntry` and `preprocessedCount` in the statistics. `createTransformCache()` is `new TransformCache()`

These go too: `TransformCache.updateDependencies`, `isHasherInitialized`, `TransformerState`'s `expansionCache`, `save()` and `getStats()` (its only option now is `verbose`), and `fromCache` on `ExpansionRecord` and `recordExpansion`.

`cacheable` and `cacheDir` are now errors in TypeScript code. `typesugar fix` removes them, except one whose value is a call, such as `cacheDir: path.join(…)`. In a tsconfig, `cacheDir` is ignored: delete it. A macro package that was built with `cacheable` still works. `.typesugar-cache/expansions-*` folders can be deleted.

The cache of expanded files (`diskCache`, `typesugar run --cache`) stays.
