---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

`typesugar check --check=expanded` no longer reports an error for a specialized copy in three cases where the copy runs correctly:

- A method that is a type guard narrows its argument in the copy too (`if (M.is(x)) r.push(x)`).
- A method whose code is a literal can be compared with another one: `const l = 0 as number; if (l === 1)`.
- A function that declares a type with the name of the call's type is no longer copied. TS9602 says why.
