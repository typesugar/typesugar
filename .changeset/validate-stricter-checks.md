---
"@typesugar/validate": minor
---

**Breaking:** `is`, `assert` and `validate` reject values, and report types, that they used to let through.

Values now rejected:

- An object without a key its type requires, even if the key's type includes `undefined` or is `unknown`. Make the key optional (`a?: number`) if it may be missing.
- A `Map` or `Set` with a key or value of the wrong type.
- A function without the properties its type declares, such as `tag` in `{ (): void; tag: string }`.
- An array with holes, unless its element type includes `undefined`.
- An array, `Map`, `Date` or `Error` where the type is a record such as `Record<string, unknown>`.
- An array where every property of the object type is optional and the array has none of them, such as `[]` for `{ size?: number }`.
- With `exactOptionalPropertyTypes`, `undefined` in an optional key whose type doesn't include it.

Types that are now a compile-time error, because their check let wrong values through:

- A type TypeScript could not resolve, for example because its import is missing.
- A mapped type over a type parameter, such as `Partial<T>`.
- An index signature whose pattern the macros can't check, such as `Record<Uppercase<string>, V>`.
- An interface or class that extends an unresolved type.
- A `Map` or `Set` whose key or value type the macros can't check.
- An index signature on pattern or branded keys, or on number keys beside a string signature, whose value type the macros can't check.
- A type parameter inside an intersection, such as `keyof T & string`.
- A function type with a property the macros can't check, such as a template literal.

`assert` and `assertType` throw a `ValidationFailedError`, which lists every problem in `errors`. Its message starts with "Validation failed:", as before, but now includes them all.
