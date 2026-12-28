---
"@typesugar/macros": patch
---

A function that a comment in a JavaScript file types as `function(number): string`, or as a `@callback` with `@this`, no longer ends the transform of the file with "Cannot read properties of undefined". If the function has an `= implicit()` parameter that the comment leaves out, or lets a call leave out, that is TS9016 now: calls see the comment, and nothing fills the parameter in.
