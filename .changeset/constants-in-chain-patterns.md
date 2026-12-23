---
"@typesugar/std": minor
"@typesugar/core": minor
---

`match(x).case(FOO)` warns when `FOO` is a `const` that holds a literal (TS9231). A name in a pattern of a chain binds the value, so the arm
matched everything instead of comparing with the constant. The warning has a fix to review, which moves the comparison to a guard:
`.case(v).if(v === FOO)`. What the arm does is unchanged.

A template literal with no `${…}` is a literal pattern, compared as the string it is, in a chain and inside a pattern of a `match: switch`.
Both reported an unsupported pattern.
