---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

Four macros and methods that went wrong without an error:

- A value of your own named `macro` keeps its members. `macro.comptime(f)` was always taken for typesugar's `comptime`. If you wrote it for that, use a namespace import: `import * as macro from "typesugar"`.
- `ops.same(1)`, with `ops: Record<string, (n: number) => number>`, calls the entry `same`, also in a file that imports a function `same`. A member whose type is `any` is the value's own, too. An entry that can't be called still leaves the method to the extension.
- A decorator through a namespace runs: `@C.invariant(…)` after `import * as C from "@typesugar/contracts"`. `@config.when("debug")`, which never did anything, is the error TS9232, which says to write `/** @cfgAttr("debug") */`.
- A method of an instance that uses `config.when(…)` is no longer inlined with that call left in it.
