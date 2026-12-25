---
"@typesugar/std": patch
"@typesugar/effect": patch
---

std's 71 constant instances (`eqNumber`, `ordDate`, `flatMapArray` and so on) have an `@impl` tag, in the source and in the published `.d.ts`. They are found as before.

16 of them now give the warning TS9602 when they are passed to a function, as `eqNumber` and the others do already: `boundedNumber`, `boundedBigInt`, `boundedBoolean`, `boundedString`, `enumNumber`, `enumBoolean`, `enumString`, `floatingNumber`, and the `flatMap*` and `parCombine*` instances for `Array`, `Promise`, `Iterable` and `AsyncIterable`. The code is the same. Write `// @no-specialize-warn` on the line above the call to turn the warning off there.

`flatMapEffect` and `parCombineEffect` are declared for `EffectF`: `/** @impl FlatMap<EffectF> */ … : FlatMap<EffectF>`. `seq:` and `par:` over an `Effect` give the same code. This only matters to a project with a do-notation instance of its own for `Effect`:

- One tagged `FlatMap<Effect>` in an imported module is now used, where it was reported as ambiguous with `flatMapEffect`.
- One tagged `FlatMap<EffectF>` is now used if it is in the file itself, and is ambiguous if it is imported. Tag yours `FlatMap<Effect>`: the exact name wins.
- The same goes for `ParCombine`: tag yours `ParCombine<Effect>`.

The exported type `_EffectTag` is deprecated: an imported `const mine: FlatMap<_EffectTag>`, which lost to `flatMapEffect`, is now ambiguous with it, and `summon<FlatMap<_EffectTag>>()` is now TS9001, so write `EffectF` instead.
