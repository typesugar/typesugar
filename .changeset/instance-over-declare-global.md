---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

`x.m()` runs the instance that fits where only a `declare global` declares `m`, as it does for an extension function. The call was left as it was, so it threw unless a polyfill had the method. TS9054 names the calls that change, and `x["m"]()` calls a polyfill.
