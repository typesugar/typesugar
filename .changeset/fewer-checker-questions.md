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

Macros ask the type checker fewer questions. The checks of refined types only look at a file that imports, directly or through others, a name that a refined value can come from, instead of at every file that imports a typesugar package. With `checker: "project"`, `typesugar watch` keeps the answers that an edit can't change. Typesugar also parses fewer declaration files then: TypeScript's own, and a package's that can't have an instance, are no longer read for every name and type that a macro looks at.

With `checker: "project"`, typesugar starts `tsc` with four threads on a machine with more than four cores, unless you set `GOMAXPROCS`.

An unchecked way into a refined type is reported again in a file that another transformer changed before typesugar, as with two ts-patch plugins.

For macro authors, `@typesugar/core` has `declaringFiles(symbol)`: the files that declare a symbol. Reading `symbol.declarations` makes `checker: "project"` parse those files, and this doesn't. `receiverMatchesFirstParam` no longer takes a location, its fourth argument until now, and a `MacroRegistry` has a method `hasKind(kind)`.
