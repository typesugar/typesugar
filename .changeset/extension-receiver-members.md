---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

An imported function can be called as a method on every value that fits its first parameter. For a generic function this used to need an array, or a value of the very interface or class that the parameter names. With `first<A>(self: Iterable<A>)`, `new Set([1]).first()`, `"abc".first()` and the same call on a class with a `[Symbol.iterator]` were the error TS2339, although `first(value)` was right.
