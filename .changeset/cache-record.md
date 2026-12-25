---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"unplugin-typesugar": minor
"@typesugar/contracts": patch
"@typesugar/effect": patch
"@typesugar/graphql": patch
"@typesugar/testing": patch
---

The cache of expanded files (`diskCache`, `typesugar run --cache`) notices every change that a file's expansion rested on. It used to give old output after, among others: another value of an environment variable that `comptime` or `cfg()` reads, an edit to the typesugar config, a new file that adds to a global type, a rebuilt macro of a linked package, `pnpm patch`, and an update of a package that only another package imports.

A file whose macros read the clock or a random number is expanded on every run, because its result can't be compared: `comptime(() => new Date().toISOString())` is now the time of this run. During one run it keeps one value. webpack and Rspack don't keep such a file in their own caches.

New for macro authors: `ctx.doNotCache("the time")` says the same for a macro that reads such a value with its own code. `ctx.addDependency` is still the way to report a file.

`docs/PERFORMANCE.md` names the two kinds of change that can't be noticed: what a macro reads with its own code without saying so, and a file in `node_modules` that was edited after the install.

A `TransformCacheEntry` of `@typesugar/transformer` is now `{ result, record }`: its `contentHash` and `dependencies` are in the record.
