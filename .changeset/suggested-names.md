---
"@typesugar/macros": patch
---

`typesugar check` and the editor no longer report "Cannot find name 'radius'. Did you mean 'radii'?" (TS2552, TS2662, TS2663) on a name that a macro declares: a name bound in a `match()` or `match: switch` pattern, `result` in `ensures:`, or a constructor from `@derive(Destructure)`. It happened when a similar name, or a class member of the same name, was in scope.
