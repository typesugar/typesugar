---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

An imported generic function can be called as a method on a value that fits its first parameter by its members. This used to need an array, or a value of the very interface or class that the parameter names. With `first<A>(self: Iterable<A>)`, `new Set([1]).first()`, `"abc".first()` and the same call on a class with a `[Symbol.iterator]` were the error TS2339, although `first(value)` was right.

A function that now fits can also change what an existing call means:

- With `total(self: readonly A[])` in one namespace import and `total(self: Iterable<A>)` in another, `[1].total()` is now the error that the method is ambiguous. Call the one you mean: `Arr.total([1])`.
- An imported `equals<A>(self: { x: A }, …)` now comes before the `equals` of `@derive(Eq)` for a class with an `x`, as an imported `equals(self: { x: number }, …)` did already.
- A generic function of the file itself comes before an imported one, as every function of the file does. With `/** @extension */ function first<A>(self: Iterable<A>)` in the file, `"abc".first()` runs that one, where 0.5 called an imported `first(self: string)`. TS9054 says where.
