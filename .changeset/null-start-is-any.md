---
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

In a project without `strictNullChecks`, a method call on a variable that starts as `null` or `undefined` (`let worker = null; worker.postMessage(m)`) is no longer an error. typesugar took the variable to be `null` for good and said the call would fail at run time.
