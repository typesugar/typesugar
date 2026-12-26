---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

What follows `extend(value).method()` is called on its result. `extend(point).next().text()` became `text(point)`, without the call of `next`, and `extend(point).show().toUpperCase()` threw at run time. Another extension can follow, as after `value.method()`.

`extend(point).show()` calls the method of the instance also in a function or class above the `@derive(Show)` of the type in the same file. With an imported function `show`, it called that one there.

A macro can now say `chainable: "first"` to take only the first call that is chained on its own.
