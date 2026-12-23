---
"@typesugar/transformer-core": minor
"@typesugar/transformer": patch
---

A macro's JSDoc tag now runs where it was silently ignored:

- beside a decorator that is a macro: `/** @derive(Eq) */` above `@invariant(...)`
- on a function with a contract block (`requires:` or `ensures:`): `@tailrec`, `@pure`, `@effect`, `@compiled`, `@cfgAttr` and `@extension`

Look for such tags before you upgrade: one that did nothing until now takes effect. `/** @cfgAttr("debug") */` above `@derive(Eq)` removes the class from a build without `debug`, for example.
