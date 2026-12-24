---
"@typesugar/effect": patch
---

`typesugar check --strict` no longer reports TS7006 ("Parameter 'n' implicitly has an 'any' type") in code that `@fused` or `fusePipeline()` made from callbacks without parameter types, such as `Effect.map(Effect.map(user, (u) => u.name), (name) => name.length)`. The fused code has the types of the pipeline it was made from.
