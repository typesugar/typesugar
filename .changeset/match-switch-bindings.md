---
"@typesugar/std": patch
---

A `match: switch` case can have elements after an array's rest: `case { xs: [first, ...middle, last] }:` compiled to a syntax error, and `[...before, "stop"]` tested the wrong element. The array needs enough elements for all of them. The rest is a name or `_` (or `...[]` at the end, for an exact length); a rest that tests, such as `...[7]`, and a second rest are errors.

A case can bind any name, and its body can use any name from outside the switch. `_ext` (from a hand-written extractor) and names such as `_m` or `_excl_kind` clashed with variables in the generated code, which threw or returned the wrong value. A guard can declare a name spelled like the value of the switch.

A property key can be quoted (`case { "content-type": "json", ...rest }:`), which compiled to a syntax error or read another property. A rest leaves out every property the pattern names, `y` in `{ y: _, ...rest }` included, as in the fluent form. With a `case null:` or `case undefined:` that the value's type doesn't show (no `strictNullChecks`, or `xs[0]`), the object cases before it no longer throw.
