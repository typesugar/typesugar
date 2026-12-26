---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
"@typesugar/contracts": patch
"@typesugar/std": patch
"@typesugar/testing": patch
---

`x.f(y)` is always `f(x, y)`: TypeScript is given the function call to check, for every extension that is called as a method. The types, the errors and the code are the function call's.

- An extension with an `= implicit()` parameter gets its instance. `point.same(other)` became `same(point, other)` without the `Eq` instance and threw at run time, though `check` and `build` had reported nothing. That includes a call after a `?.` and a method of an `@opaque` type.
- An extension that is a type guard or an assertion narrows: after `if (pet.isCat())`, `pet` is a `Cat` in `check`, `build` and the editor too. Only `check --strict` knew that before.
- The type of an extension call is known wherever its result goes. `for (const u of users.sortBy(byId)) u.name.shout()`, `users.mapAll((u) => u.name.shout())` and a call on a value that another file exports now call `shout`. They were left as written with a warning, and failed at run time.

What can need a change in a project:

- `typesugar check` and `build` report a wrong argument of an extension call, and a wrong use of its result (`const n: string = p.size()`). Only `check --strict` did before.
- `money.pick(["clone"]).clone()` calls the value's own `clone`, because the type `Pick<Money, "clone">` has one. It called an extension `clone` before.
- A call on a value of type `never` calls the extension, also when the value has a method of that name when it runs. It called the value's own before.
- `check` and `build` report an extension that is called as a method on what a comprehension gives (`list.length.plus(1)`, after `const list = seq: { ... }`), which failed at run time. Give `list` a type annotation, or call the extension as a function. For a method that `@typesugar/std` declares on a built-in type (`list.length.clamp(0, 9)`) they still say nothing.
- In `(user = find())?.label(user.name)`, `check` and `build` report that `user` is possibly `undefined`, as `check --strict` did. Set `user` on a line of its own.
- `named.show().shout()`, an extension called on what a typeclass's method returns, is an error where typesugar can't tell the type of the value. It was a warning, and the call failed at run time. Call the extension as a function, or give the value a variable with a type annotation.
- A call of an `@extension` object that runs above the object's declaration is TypeScript's error (TS2448), and not typesugar's.
- A macro of your own that shows its argument with `node.getText()` gets the function call, `same(point, other)`. The new `sourceTextOf(node)` from `@typesugar/core` gives the source as written. typesugar's own macros use it.

Where TypeScript can't be given the function call, a method call that needs an instance is an error that says what to write instead: under a ts-patched `tsc` and in the `@typesugar/playground` package, on a value whose type only typesugar knows, after `extend()`, and after a `?.` in a JavaScript file.

Also fixed:

- An extension can be called on what a macro returns, such as `comptime(() => "a").shown()`.
- `super.f(x)` for an extension `f` is TypeScript's error (TS2339). It compiled, and threw at run time.
- An import that typesugar adds no longer takes the name of a global that the file uses. With a method `isNaN` on an `@opaque` type, `isNaN(1)` in the same file ran that method's function.
- The source maps of `build` and `watch` lead to the source as written in a file with labels (`seq: { ... } yield: { ... }`) or `F<A>`. What came after one on its line had the wrong column.
