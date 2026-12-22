---
"@typesugar/std": minor
"@typesugar/core": patch
---

`match(value, { variant: handler })` reports a missing variant or case as TS9226, as `match(value).case(…)` and
`match: switch` already do. It used to compile and throw at run time. Add the missing handler, or a `_` handler for the
rest. Values whose type isn't a union of literals, or of variants tagged by one, are still not checked.
