---
"@typesugar/contracts": patch
---

`old(await x)` in an `ensures:` is still an error, and no longer also emits code that doesn't parse.
