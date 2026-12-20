---
"@typesugar/effect": minor
---

`flatMapEffect` and `parCombineEffect` are typed as std's `FlatMap<_EffectTag>` and `ParCombine<_EffectTag>`, so their `@impl FlatMap<Effect>`/`@impl ParCombine<Effect>` tags name std's do-notation typeclasses in the published `.d.ts` as well as in source (PEP-060 item 13). Before, the bundler put this package's own HKT `FlatMap` next to them, `let:`/`par:` over Effect found no instance by identity, and it worked only through std's specifier-keyed fallback table. That internal HKT interface is renamed `MonadFlatMap`; `_EffectTag` is exported.
