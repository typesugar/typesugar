---
"@typesugar/codec": minor
"@typesugar/core": minor
---

`@codec` reads a field's `@since(2)`, `@removed(3)`, `@renamed(3, "old")` and `@defaultValue("")`
from JSDoc tags too, on interface members and class fields, with the same result as the decorators.
A field with two annotations of one kind, or a type with two `@codec`, is now an error; before, one of them was
silently used.

New `codecSchema<User>(2, { theme: DEFAULT_THEME })` generates a type's schema with defaults that aren't
literals, which TypeScript checks against the members' types.

`readJSDocTagArguments` in `@typesugar/core` also returns where the argument list ends.
