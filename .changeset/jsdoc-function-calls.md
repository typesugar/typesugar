---
"@typesugar/macros": patch
---

In a project that has a parameter with `= implicit()`, a call of a function that a comment in a JavaScript file types as `function(string): number`, or as a `@callback` with `@this`, no longer ends the command with a TypeError. After `extend()`, such a call no longer gives TS9999.
