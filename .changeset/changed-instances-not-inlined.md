---
"@typesugar/macros": patch
---

An `@impl` instance that is declared with `let`, or has a method replaced later (`showN.show = ...`), is no longer inlined from its first definition: `showN.show(1)` calls the method it has by then.
