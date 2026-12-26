---
"@typesugar/macros": patch
---

`compose(f, g)` gives the function it makes a parameter type, the one `g` takes, and optional where `g`'s is. Without it,
checking the expanded code reported TS7006, "Parameter implicitly has an 'any' type". Where `g` takes nothing, the
parameter is an optional `any`, so an argument is still passed on as before.
