---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

What follows `extend(value).method()` is called on its result. `extend(point).next().text()` became `text(point)`, without the call of `next`, and `extend(point).show().toUpperCase()` threw at run time.

`extend(value)` now has the type of `value`. A method that nothing has (`extend(point).nosuch()`) is TypeScript's error, and not a failure at run time.

A macro can now say `chainable: "first"` to take only the first call that is chained on its own.
