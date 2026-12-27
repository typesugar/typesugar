---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

Four macros and methods that went wrong without an error:

- A value of your own named `macro` keeps its members. `macro.comptime(f)` was always taken for typesugar's `comptime`. If you wrote it for that, use a namespace import: `import * as macro from "typesugar"`.
- `ops.same(1)`, with `ops: Record<string, (n: number) => number>`, calls the entry `same`, also in a file that imports a function `same`. So does a member of type `any` or `Function`: `{ same: any }`. An entry that can't be called, and one of a `Record<string, any>`, still leaves the call to the extension. A typeclass instance for the type of `ops` still comes first. TS9054 warns of each call that ran the function in 0.5: write `same(ops, 1)` for that.
- A decorator through a namespace counts: `@C.invariant(…)` after `import * as C from "@typesugar/contracts"` runs, and one that was removed (`@T.derive(Eq)`) is the error TS9232. `@config.when("debug")`, which never did anything, is the error TS9232, which says to write `/** @cfgAttr("debug") */`.
- A method of an instance that uses `config.when(…)` is no longer inlined with that call left in it.
