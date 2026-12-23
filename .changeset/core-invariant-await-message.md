---
"@typesugar/core": patch
---

`invariant(ok, await describe())` compiles to valid JavaScript. A message that turns out to be `undefined` gives "Invariant violation", as it does without the transformer.
