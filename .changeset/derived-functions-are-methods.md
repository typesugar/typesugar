---
"@typesugar/macros": patch
---

A class that derives `Eq` can extend one that does. The functions of a derived instance are now methods, `equals(a, b) { … }`, not `equals: (a, b) => …` (`Destructure`'s `extract`, and the functions of an instance made for `this`, stay as they were). TypeScript refused such a class (TS2417), in the `.d.ts` file and in `check --strict`.
