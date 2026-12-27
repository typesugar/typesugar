---
"@typesugar/macros": patch
---

A call of a function that a comment in a JavaScript file types as `function(string): number`, or as a `@callback` with `@this`, no longer ends the command with a TypeError. It did in a project that has a parameter with `= implicit()`, and after `extend()` in any project.
