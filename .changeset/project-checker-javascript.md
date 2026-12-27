---
"@typesugar/transformer": patch
---

`checker: "project"` works in JavaScript files whose types are in comments. A `@typedef` with a `@property`, an `@overload`, a `/** @type {T} */ (x)` or a tag such as `@author` could end the command with TS9706.

TypeScript 7.1 doesn't read a type such as `function(string): number` or `module:name` in a comment. If a JavaScript file of the project has one, typesugar now says where, and macros ask TypeScript 6's checker, as when the project's TypeScript can't be used. Write `(a: string) => number` and `import("name").Type` to use TypeScript 7.1.
