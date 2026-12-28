---
"@typesugar/core": patch
"@typesugar/macros": patch
---

**A kept instance has no type where none can be written.** typesugar keeps an instance that a function makes, such as `eqSet(eqNumber)`, in a variable of the file. Two of those variables were wrong:

- For a type that has itself in it, such as a Zod schema with a getter, the variable's type ended in `any`. What such a call gave was then `any` too, so `check` missed errors in what was done with it. The instance is now made at each use.
- In a JavaScript file the variable had a type, which is a syntax error there: TS8010, with `checkJs`.
