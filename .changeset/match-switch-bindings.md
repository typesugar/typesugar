---
"@typesugar/std": patch
---

A `match: switch` case can have elements after an array's rest: `case { xs: [first, ...middle, last] }:` compiled to a syntax error, and `[...before, "stop"]` tested the wrong element. The array needs enough elements for all of them.

A case can bind any name. `_ext` (from a hand-written extractor) and names such as `_m` or `_excl_kind` clashed with variables in the generated code, which threw when it ran.
