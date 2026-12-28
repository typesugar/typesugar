---
"@typesugar/macros": patch
---

A derive that is switched off (`"use no typesugar"`, or `// @ts-no-typesugar derive` on the line) makes nothing for another file either. `summon<Eq<Off>>()` there became `Off.Eq`, which nothing makes, and threw when it ran. It now derives the instance where it is called, with warning TS9009.
