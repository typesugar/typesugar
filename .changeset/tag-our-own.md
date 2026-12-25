---
"@typesugar/std": patch
"@typesugar/effect": patch
---

std's 71 constant instances (`eqNumber`, `ordDate`, `flatMapArray` and so on) have an `@impl` tag, in the source and in the published `.d.ts`. They are found as before.

`flatMapEffect` and `parCombineEffect` are declared for `EffectF`: `/** @impl FlatMap<EffectF> */ … : FlatMap<EffectF>`. `seq:` and `par:` over an `Effect` give the same code. This only matters to a project with a do-notation instance of its own for `Effect`. One tagged `FlatMap<Effect>` in an imported module is now used, where it was reported as ambiguous with `flatMapEffect`. One tagged `FlatMap<EffectF>` is now used if it is in the file itself, and is ambiguous if it is imported. The exported type `_EffectTag` is deprecated.
