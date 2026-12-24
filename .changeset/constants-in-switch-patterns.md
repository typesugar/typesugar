---
"@typesugar/std": minor
"@typesugar/core": patch
---

`case { role: ADMIN }:` in a `match: switch` warns when `ADMIN` is a `const` that holds one known value (TS9231), as `.case({ role: ADMIN })`
does in a chain. Inside a pattern the name binds the value, so the case matched every role. The warning has a fix to review: a guard,
`case { role: v } && v === ADMIN:`, or the value itself where the type lists it. `case ADMIN:` compares with the constant, as before.
