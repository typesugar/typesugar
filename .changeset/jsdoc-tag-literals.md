---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/macros": minor
"@typesugar/type-system": minor
"@typesugar/contracts": minor
---

A JSDoc macro tag can pass string, number and boolean literals, and objects and lists of them,
to its macro. `/** @effect("io") */` and `/** @decidable("runtime", "linear") */` do what
their decorators do, and `/** @cfgAttr("debug") */` also works on a class's methods, accessors and
fields. Any other expression in the list is an error at that argument. Such a tag after other text on
its line, or in a comment above the last one, runs nothing, and is now a warning. A mention in backticks,
an `@example` or a `@see` is not.

`/** @effect io */`, with names of built-in effects and no parentheses, is a warning. Other text after
`@effect` is documentation.

Two options for an attribute macro: `takesTagArguments` passes it the arguments of its JSDoc tag, and
`expandsTaggedMembers` expands it for a tag on a class member.
