---
"@typesugar/effect": minor
---

`layerMake` and `resolveLayer` report a dependency cycle without listing every cycle first, which could take very long for many layers that need each other. EFFECT020 may name another of the cycles than before, or start it at another service.

`@typesugar/effect/macros`: `GraphResolution` has no `rawGraph` any more. Build one from `graph`: `createDigraph([...graph.keys()], [...graph].flatMap(([service, { dependencies }]) => dependencies.map((dep): [string, string] => [service, dep])))`.
