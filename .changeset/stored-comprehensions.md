---
"@typesugar/macros": patch
"@typesugar/std": patch
"@typesugar/transformer": patch
---

A comprehension stored in a `const` can be bound in another comprehension and given callbacks (PEP-066). `got << all`, where `all` is itself a `let:` or `par:` comprehension, no longer fails with "Could not infer type constructor" and TS1214. `typesugar check` and `build` no longer report an implicit `any` (TS7031, TS7006) on the parameters of a callback passed to one, such as `all.then(({ a }) => a + 1)`; they check the callback in the expanded code, where the parameters have types.
