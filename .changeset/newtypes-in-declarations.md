---
"@typesugar/type-system": patch
"@typesugar/validate": patch
"@typesugar/transformer": patch
---

A `wrap`, `unwrap`, `newtypeCtor`, `packExists`, `useExists` or `unsafeRefine` call has the type of the call as you wrote it, in the type check of the expanded code and in the `.d.ts` files. Until now both had the type of what the call compiles to:

- `export const id = wrap<UserId>(42)` was `export declare const id = 42;` in the `.d.ts`, and `newtypeCtor<UserId>()` was `(v: any) => any`, so a package's users could pass any number, or anything at all. Rebuild a package that exports such values.
- `wrap<UserId>(n)` in an `@impl` instance or in a `match` was "Type 'number' is not assignable to type 'UserId'" (TS2322), in `check` and `build`.

The same goes for `validate`, `is`, `assert` and `assertType` of `@typesugar/validate`: `export const checkUser = validate<User>()` was declared as a function that returns `{ value: User } | { error: any }`, and is now one that returns a `ValidatedNel`. The package exports that type now, so a `.d.ts` can name it in a project that doesn't have `@typesugar/fp` itself (TS2883).

`wrap`, `unwrap` and `unsafeRefine` still compile to their argument, now with the parentheses it needs. Without them, `return unwrap(` with a comment on the line below returned `undefined`, and `-unsafeRefine<Port>(-1)`, `unwrap("p" in o)` at the start of a `for`, and `unwrap(class {});` didn't parse.

In CommonJS output, an exported function that a macro's call gives has the name of its variable: `export const f = Some(() => 1)` left `f` without one.
