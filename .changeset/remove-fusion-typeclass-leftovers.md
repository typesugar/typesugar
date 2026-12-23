---
"@typesugar/fusion": minor
---

**Breaking:** these exports are gone, because a pipeline's own methods do the same:

- `lazyPipelineFunctor`, `lazyPipelineFilterable`, `lazyPipelineFoldable` and their types. No typeclass resolved to them. Call `map`, `filter` and `reduce` on the pipeline; for `foldRight`, use `p.toArray().reduceRight(...)`.
- `liftLazy(f)`: write `(p) => p.map(f)`. `filterMap(p, f, pred)`: write `p.map(f).filter(pred)`. `foldLazy(p, init, f)`: write `p.reduce(f, init)`.
- `lazyMacro` and `resetFusionCounter` from `@typesugar/fusion/macros` had no effect: remove the calls.
