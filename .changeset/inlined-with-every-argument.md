---
"@typesugar/macros": patch
---

An instance's method that takes fewer arguments than its typeclass gives it (`equals: () => true`) is now inlined as code
that type-checks. It was a function called with too many arguments, `(() => true)(a, b)`, which `tsc` refuses in expanded
code. `eq.equals(a, b)` is now `true`; arguments that do something are still evaluated.
