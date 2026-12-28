---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

A warning for a macro's tag in a comment on the same line as the code before it, such as `namespace Shop { /** @derive(Eq) */ export interface Item …`. TypeScript gives such a comment to no declaration, so the tag did nothing without a word. The `@op` of a typeclass's method is the same.
