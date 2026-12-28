---
"@typesugar/contracts": patch
"@typesugar/core": patch
"@typesugar/effect": patch
"@typesugar/macros": patch
"@typesugar/std": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
"@typesugar/type-system": patch
---

Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. It also parses fewer declaration files: not one of TypeScript's own to find an instance or to copy its method, nor a package's that can't have an instance.

With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.
