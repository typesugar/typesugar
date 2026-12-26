---
"@typesugar/core": minor
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

The check of the expanded code and the declarations give what a macro computed the type its call has. They read the value,
whose type can be narrower than the one you see, so `check` and `build` with TypeScript 7.1, and `check --strict`, reported
valid code: a string key into the `Record<string, number>` that a `comptime` made, `=== true` on a `comptime` flag, a
property that `includeJson<Config>()` declares and the file lacks. This covers `comptime`, `cfg`, `config.when`, and each
macro that turns plain data into plain data, such as `includeJson`, `typeInfo` and `fieldNames`.

`checkAsWritten` takes the arguments that an expansion leaves out, and what the check reads for each.

With TypeScript 7.1, an error that it finds while it reads `tsconfig.json`, such as `target: "ES3"` or a removed option,
fails `check` and `build`. It was dropped.
