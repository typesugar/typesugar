---
"@typesugar/transformer-core": patch
---

Macros reached through a namespace import (`import * as T from "typesugar"; T.summon<Eq<Point>>()`) or through a file of your own that re-exports them (`export { summon } from "typesugar"`) are expanded. `summon`, `comptime`, `pipe`, `staticAssert` and others were left as calls that failed when the program ran, and `typesugar check` reported nothing.
