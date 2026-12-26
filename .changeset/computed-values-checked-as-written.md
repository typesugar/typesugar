---
"@typesugar/core": minor
"@typesugar/macros": patch
"@typesugar/std": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

The check of the expanded code and the declarations give what a macro computed the type its call has. They read the value,
whose type can be narrower than the one you see, so `check` and `build` with TypeScript 7.1, and `check --strict`, reported
valid code: a string key into the `Record<string, number>` that a `comptime` made, `=== true` on a `comptime` flag, a
property that `includeJson<Config>()` declares and the file lacks. This covers `comptime`, `cfg`, `config.when`, and each
macro that turns plain data into plain data, such as `includeJson`, `typeInfo` and `fieldNames`.

So a `.d.ts` now says the type that your editor shows: `export const max = comptime(() => 42)` is a `number`, no longer
`42`, and `includeJson("./data.json")` without a type argument is `unknown`. Ask for the narrower type where you want
it: `comptime(() => 42 as const)`, `includeJson<Data>("./data.json")`.

The value that `cfg` or `config.when` leaves out is checked too, with the macros in it expanded: an error in it is
reported, and a name used only there counts as used. Its `comptime` calls don't run.

For macro authors: `checkAsWritten` takes the arguments that an expansion leaves out: `plain` TypeScript, and `unused`
code, whose macros are expanded for the check. While they are, `ctx.isOnlyChecked` is true.

With TypeScript 7.1, an error that it finds while it reads `tsconfig.json`, such as `target: "ES3"` or a removed option,
fails `check` and `build`. It was dropped. The cache of `typesugar run` tells the project's TypeScript 7.1 from TypeScript 6,
and from another version of 7.1.
