---
"@typesugar/transformer": patch
---

`checker: "project"` works in JavaScript files whose types are in comments. A `@typedef` with a `@property`, an `@overload`, a `/** @type {T} */ (x)` or a tag such as `@author` could end the command with TS9706.
