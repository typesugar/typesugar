---
"@typesugar/transformer": patch
---

In the editor, a type or class can be renamed again in a file where typesugar erases code, such as a call of an `@opaque`
type's constructor. "A macro rewrites code that uses this name" was the answer to every such name.
