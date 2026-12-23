---
"@typesugar/codec": minor
"@typesugar/core": minor
"@typesugar/transformer-core": minor
---

`@codec` reads a field's `@since(2)`, `@removed(3)`, `@renamed(3, "old")` and `@defaultValue("")`
from JSDoc tags too, on interface members and class fields, with the same result as the decorators.
`@codec 2`, `@codec v2`, `@codec {version: 2}`, `@codec({ version: V })` and other versions it can't read are now
errors, and `{ "version": 3 }` is read; before, all of them meant version 1. `@since 1.2.0` on a type is documentation.
A `format` that isn't the literal `"json"` or `"binary"`, such as `format: FORMAT` or `"json" as const`, is now an
error; before, it was ignored.
A field with two annotations of one kind, or a type with two `@codec`, is now an error; before, one of them was
silently used.

New `codecSchema<User>(2, { theme: DEFAULT_THEME })` generates a type's schema with defaults that aren't
literals, which TypeScript checks against the members' types.

An attribute macro can set `tagArgumentsAdvice`, which ends the error for an argument that its JSDoc tag can't pass.
