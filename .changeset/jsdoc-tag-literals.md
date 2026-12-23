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
its line runs nothing, and is now a warning.

Two options for an attribute macro: `takesTagArguments` passes it the arguments of its JSDoc tag, and
`expandsTaggedMembers` expands it for a tag on a class member.
