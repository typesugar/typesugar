---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
"@typesugar/contracts": patch
"@typesugar/std": patch
"@typesugar/testing": patch
---

`x.f(y)` is always `f(x, y)`, also when the extension has an `= implicit()` parameter. `point.same(other)` became `same(point, other)` without the `Eq` instance and threw at run time, though `check` and `build` had reported nothing. It now gets the instance that the function call gets, because TypeScript is given the function call. That includes a call after a `?.` and a method of an `@opaque` type.

An extension that is a type guard or an assertion now narrows: after `if (pet.isCat())`, `pet` is a `Cat` in `check`, `build` and the editor too. Only `check --strict` knew that before.

What changes for a file that calls one of these as a method:

- `typesugar check` and `build` also report a wrong argument of any extension call in it. Only `check --strict` did before.
- A macro of your own that shows its argument with `node.getText()` gets the function call, `same(point, other)`. The new `sourceTextOf(node)` from `@typesugar/core` gives the source as written. typesugar's own macros use it.

Where TypeScript can't be given the function call, a method call that needs an instance is an error that says what to write instead: under a ts-patched `tsc` and in the `@typesugar/playground` package, on a value whose type only typesugar knows, after `extend()`, and after a `?.` in a JavaScript file.

Also fixed:

- An extension can be called on what a macro returns, such as `comptime(() => "a").shown()`.
- `super.f(x)` for an extension `f` is TypeScript's error (TS2339). It compiled, and threw at run time.
- An import that typesugar adds no longer takes the name of a global that the file uses. With a method `isNaN` on an `@opaque` type, `isNaN(1)` in the same file ran that method's function.
