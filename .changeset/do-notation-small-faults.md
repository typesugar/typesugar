---
"@typesugar/std": patch
"@typesugar/macros": patch
"@typesugar/core": patch
---

More of what do-notation left without a message:

- TS9235 (error) is for `seq:` too: a bind that can hold a value the `FlatMap` isn't for, such as one typed `Task<number> | Failed` with a `FlatMap<Task>`, when the instance's functions get the value (`style=static`). They crashed on that value, or went on with it. It is also reported where `par:` chains through such a `FlatMap`. If the functions handle the other type already, declare the instance for the union.
- TS9234 (warning) is also given for a `ParCombine` for a tag that is named through a namespace import (`ParCombine<Tags.ResultF>`), and for one of your own for a built-in type, such as `ParCombine<Array>`, that has no `all=`: `par:` uses its own output for those types.
- TS9225 names the type as TypeScript shows it. It named only the first member of a union, the object that the bind calls a method of (`api` for `api.load()`), or `__object`. For a type without a name it says to give it one.
- A bind that is a union of a class of your own called `Promise` or `Array` is TS9225 when it has no instance. It got std's instance for the built-in type, and the program failed when it ran.
