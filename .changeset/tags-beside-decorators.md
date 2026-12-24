---
"@typesugar/transformer-core": minor
"@typesugar/transformer": patch
"@typesugar/macros": patch
"@typesugar/testing": patch
---

A macro's JSDoc tag now runs where it was silently ignored:

- beside a decorator that is a macro: `/** @derive(Eq) */` above `@invariant(...)`
- on a function with a contract block (`requires:` or `ensures:`): `@tailrec`, `@pure`, `@effect`, `@compiled`, `@cfgAttr` and `@extension`

Look for such tags before you upgrade: one that did nothing until now takes effect. `/** @cfgAttr("debug") */` above `@derive(Eq)` removes the class from a build without `debug`, for example. A tag of a macro that the declaration also has as a decorator stays documentation (`@codec` still allows only one).

`@tailrec` works on a function with `requires:`, as a decorator too: the condition is checked in each step of the loop. With `ensures:` it is an error, because that block is checked after each recursive call returns.

`@cfgAttr` removes what other macros make of the declaration, such as the instances of its `@derive`. They stayed in the output.

A function inside the body of `@testCases` has the check of its `requires:` in each test. Only the first test had it.
