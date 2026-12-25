---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

Three caches that nothing used are gone, with their options:

- the cache of macro results: `cacheable` in a macro's definition, `cacheDir`, `MacroExpansionCache`, `ctx.expansionCache`, `saveExpansionCache` and `getExpansionCacheStats`. No macro of typesugar's set `cacheable: true`, so nothing gets slower
- its second level for derived instances
- a layer of preprocessed text in `TransformCache`. `createTransformCache()` is `new TransformCache()`

`cacheable` and `cacheDir` are now errors in TypeScript code, and `typesugar fix` removes them. In a tsconfig, `cacheDir` is ignored: delete it. A macro package that was built with `cacheable` still works. `.typesugar-cache/expansions-*` folders can be deleted.

The cache of expanded files (`diskCache`, `typesugar run --cache`) stays.
