---
"@typesugar/effect": minor
---

**Breaking:** `layerMake<R>()` and `resolveLayer<R>()` are declared to return `Layer.Layer<R>` instead of `never`, so TypeScript now checks how the layer is used. For `typeof Clock` in `R`, the layer provides what the tag identifies as. If you use a service that isn't in `R`, add it: `const app: Layer.Layer<A | Dep> = layerMake<A>(aLive, depLive)` becomes `layerMake<A | Dep>(aLive, depLive)`. Emitted code is unchanged, except that a layer made this way can now be passed to another `layerMake`.

With services declared as `Context.Tag` classes, `Effect.provide(program, layerMake<A>(aLive))` now satisfies `A` in the editor and in the default `typesugar check`, and a service the layer doesn't provide is still reported. For `@service` interfaces, keep using `typesugar check --strict`: the program uses the generated `UserRepoTag`, which exists only in the expanded code. Strict also shows the errors a layer can fail with; the declared type has none.
