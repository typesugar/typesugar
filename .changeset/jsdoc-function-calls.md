---
"@typesugar/macros": patch
---

A call of a function that a JavaScript file types as `function(string): number` in a comment no longer ends the command with a TypeError. It did in a project that has a parameter with `= implicit()`.
