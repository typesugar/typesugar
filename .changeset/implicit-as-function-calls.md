---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

`x.f(y)` is always `f(x, y)`, also when the extension has an `= implicit()` parameter. `point.same(other)` became `same(point, other)` without the `Eq` instance and threw at run time, though `check` and `build` had reported nothing. It now gets the instance that the function call gets, because TypeScript is given the function call. That includes a call after a `?.` and a method of an `@opaque` type.

What changes for a file with such calls:

- `typesugar check` and `build` also report a wrong argument of an extension call. Only `check --strict` did before.
- A macro that shows the source of its argument, such as `assert(point.same(other))`, shows `same(point, other)`.

Where TypeScript can't be given the function call, the method call is an error that says what to write instead: under a ts-patched `tsc` and in the `@typesugar/playground` package, on a value whose type only typesugar knows, after `extend()`, and after a `?.` in a JavaScript file.

An extension can now also be called on what a macro returns, such as `comptime(() => "a").shown()`.
