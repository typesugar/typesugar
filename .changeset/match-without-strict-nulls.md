---
"@typesugar/std": patch
---

Without `strictNullChecks`, `match()` and `match: switch` no longer report a missing case (TS9226) when object patterns on a field cover every variant, as in `case { op: "is", value: { text } }:`. The patterns keep their tests: for a field that is `null` at run time, `match()` throws `MatchError` and a `match: switch` takes no case.
