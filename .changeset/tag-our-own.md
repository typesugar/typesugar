---
"@typesugar/std": patch
"@typesugar/effect": patch
"@typesugar/sql": patch
---

85 constant instances have an `@impl` tag, in the source and in the published `.d.ts`: std's 71 (`eqNumber`, `ordDate`, `flatMapArray` and so on), sql's ten for `LegacyMeta` (`stringMeta`, `dateMeta` and so on) and effect's `chunkFunctor`, `chunkFoldable`, `effectOptionFunctor` and `effectOptionMonad`. They are found as before.

For 30 of them, `typesugar expand` and the editor now say that a call such as `nullable(dateMeta)` isn't specialized (TS9602), as they do for `eqNumber` and std's others: sql's ten, effect's four, and in std `boundedNumber`, `boundedBigInt`, `boundedBoolean`, `boundedString`, `enumNumber`, `enumBoolean`, `enumString`, `floatingNumber`, and the `flatMap*` and `parCombine*` instances for `Array`, `Promise`, `Iterable` and `AsyncIterable`. The code is the same.

`flatMapEffect` and `parCombineEffect` are declared for `EffectF`: `/** @impl FlatMap<EffectF> */ … : FlatMap<EffectF>`. `seq:` and `par:` over an `Effect` give the same code. This only matters to a project with a do-notation instance of its own for `Effect`:

- One tagged `FlatMap<Effect>` in an imported module is now used, where it was reported as ambiguous with `flatMapEffect`.
- One tagged `FlatMap<EffectF>` is now used if it is in the file itself, and is ambiguous if it is imported. Tag yours `FlatMap<Effect>`: the exact name wins.
- The same goes for `ParCombine`: tag yours `ParCombine<Effect>`.

The exported type `_EffectTag` is deprecated: an imported `const mine: FlatMap<_EffectTag>`, which lost to `flatMapEffect`, is now ambiguous with it, and `summon<FlatMap<_EffectTag>>()` is now TS9001, so write `EffectF` instead.
