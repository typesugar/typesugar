---
"@typesugar/core": minor
"@typesugar/macros": patch
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

`?.` before a call that typesugar rewrites means what it means in JavaScript. `user?.label(suffix()).trim()`, with an extension `label`, became `label(user, suffix()).trim()`: the `?.` was dropped, so the extension ran on `undefined`. Now a missing `user` gives `undefined`, and neither `suffix()` nor `.trim()` runs. The value before the `?.` is evaluated once, and `await` and `yield` work in the arguments. The same goes for typeclass methods and for the methods of `@opaque` and `@adt` types.

What can change in a program that has such a call:

- The type of the result gains `undefined` in `check --strict`, the editor and `.d.ts` files (plain `check` doesn't look at the result of an extension call, with or without a `?.`). A new error there points at a value that can be missing.
- An extension that takes a missing value itself (`(u: User | undefined) => …`) isn't run after a `?.` when the value is missing. Call it as a function: `nameOr(user, "nobody")`.
- A new error, TS9233, where the `?.` can't be kept: a missing value that is the same as an erased one at run time (`Option<User> | null`, where `None` is `null`; use `undefined`), and a method called through parentheses around the chain (`(user?.profile().save)()`).

A method call after `?.` on an `@opaque` type (`order?.total.plus(tax)`) was left as it was, with TS9228. It works now.
