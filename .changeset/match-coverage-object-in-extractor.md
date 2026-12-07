---
"@typesugar/std": patch
"@typesugar/transformer": patch
---

Exhaustiveness: patterns nested across objects and extractors now count. `Ok(v)`, `Err({ kind: "parse" })` and `Err({ kind: "range", value })` cover `Result<T, { kind: "parse" } | { kind: "range"; value: number }>`, and `{ kind: "slot", value: Some(v) }` with `{ kind: "slot", value: None }` covers the `slot` variant, in both `match()` and `match: switch`, instead of reporting TS9226. A pattern that binds an optional field, or tests more than the variant, still covers nothing. Nested object patterns count only under `strictNullChecks`, a field typed `T | undefined` counts as possibly missing, and a value that may be a primitive (a branded or generic intersection, `{}`, a weak type) is never covered by an object pattern. A function with an object pattern's fields now matches it, in both forms. `transformCode` accepts `compilerOptions` to override its defaults.
