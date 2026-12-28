---
"@typesugar/core": patch
"@typesugar/macros": patch
---

**The variable of a kept instance has a type that is right where it is written.** typesugar keeps an instance that a function makes, such as `eqSet(eqNumber)`, in a variable of the file. Two of those variables were wrong:

- For a type that has itself in it, such as a Zod schema with a getter, the variable's type ended in `any`. What such a call gave was then `any` too, so `check` missed errors in what was done with it. Such a type can't be written, so there is no variable now: the instance is made at each use.
- In a JavaScript file the variable had a type, which is a syntax error there. It is now in a comment: `/** @type {Eq<Set<number>> | undefined} */`.
