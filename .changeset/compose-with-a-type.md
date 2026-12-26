---
"@typesugar/macros": patch
---

`compose(f, g)` gives the function it makes a parameter type, the one `g` takes. Without it, checking the expanded code
reported TS7006, "Parameter implicitly has an 'any' type".
