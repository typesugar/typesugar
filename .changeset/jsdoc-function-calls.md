---
"@typesugar/macros": patch
---

A function that a comment in a JavaScript file types as `function(number): string`, or as a `@callback` with `@this`, no longer ends the transform of the file with "Cannot read properties of undefined". If the function has an `= implicit()` parameter that the comment leaves out, or lets a call leave out, that is TS9016 now: calls see the comment, and nothing fills the parameter in. A function with such a parameter that is passed where a `@callback` has `[S]` is TS9018 for the same reason; it built, and threw when it was called without `S`.

A function in the place of a union of function types no longer gets TS9016 if one of the types requires the parameter: every call of the union passes it.
