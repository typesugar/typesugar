---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

`typesugar check --check=expanded` no longer reports an error for a specialized copy in three cases where the copy runs correctly:

- A method that says it is a type guard narrows its argument in the copy too (`if (M.is(x)) r.push(x)`). Its code stays in a small function there, except for `typeof v === "string"` and `v instanceof Date`.
- The result of a method whose code is a literal can be compared with another literal: `const l = 0 as number; if (l === 1)`.
- A function that declares a type with the name of the call's type is no longer copied. TS9602 says why.
