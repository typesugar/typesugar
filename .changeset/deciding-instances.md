---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
"typesugar": minor
---

**An instance gives a call its types.** With a `GraphLike<Links, number, Link>`, `nodeList(links)` is a `number[]`. It was an `unknown[]`, because TypeScript worked out the types before the instance was added. A second instance that depends on the first is found too, and so is the type of a callback's parameter: `(e) => e.hours`.

This changes some errors. For `= implicit()` with a typeclass of several types:

- An argument of another type than the only instance has is TS9014, which names both types. It was TS9001, "No instance found".
- A result that is used as another type is TypeScript's error. It was TS9001 or none.
- A default (`<S, A = string>`) no longer keeps an instance for another type from being used.

TS9015 warns where typesugar can't do it, because another variable has the instance's name there, for one.
