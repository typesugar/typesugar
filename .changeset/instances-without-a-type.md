---
"@typesugar/core": patch
"@typesugar/macros": patch
---

**An instance whose type can't be written is made at each use.** typesugar keeps an instance that a function makes, such as `eqSet(eqNumber)`, in a variable of the file, with its type. Two of those variables were wrong, and are gone:

- For a type that has itself in it, such as a Zod schema with a getter, the variable's type ended in `any`. What such a call gave was then `any` too, so `check` missed errors in what was done with it.
- In a JavaScript file any type is a syntax error: TS8010, with `checkJs`.
