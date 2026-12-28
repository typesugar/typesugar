---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

**A unary operator works on what another operator gives.** With an instance whose typeclass has `/** @op - */ neg(a: A): A`, `-(a + b)` and `-(-a)` were `NaN`, and nothing said so. They call `neg` now. `-a + b` was refused, with a reason that named a `number`.

- `const r: Sum = -s` is no longer TS2322 in `typesugar check`.
- `typesugar check` with `noUnusedLocals` no longer calls an instance unused (TS6133) if only an operator, `summon`, `= implicit()` or a derive needs it, whether the file imports or declares it.
