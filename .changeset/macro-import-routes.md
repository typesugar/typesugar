---
"@typesugar/transformer-core": patch
---

Macros reached through a namespace import (`import * as T from "typesugar"; T.summon<Eq<Point>>()`) or through a file of your own that re-exports them (`export { summon } from "typesugar"`) are expanded. `summon`, `comptime`, `pipe`, `staticAssert` and others were left as calls that failed when the program ran, and `typesugar check` reported nothing.

A renamed import means what it is renamed from: `import { flow as pipe } from "typesugar"` was expanded as the `pipe` macro. A file of your own that re-exports macros still runs after its last macro use has expanded; its import was dropped, and its other statements with it.
