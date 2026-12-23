---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/macros": minor
"@typesugar/type-system": minor
"@typesugar/contracts": minor
---

A JSDoc macro tag passes string, number and boolean literals, and objects and lists of them,
to its macro. `/** @effect("io") */` and `/** @decidable("runtime", "linear") */` do what
their decorators do, `/** @cfgAttr("debug") */` also works on a class's methods, accessors and
fields, and a third-party attribute macro gets the arguments of its tag. Any other
expression in a tag's argument list is an error at that argument.

An attribute macro that sets `expandsTaggedMembers` expands for a JSDoc tag on a class member.
