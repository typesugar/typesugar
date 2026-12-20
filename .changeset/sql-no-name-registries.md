---
"@typesugar/sql": minor
---

**Breaking:** removes the name-keyed runtime instance maps `getRegistry`, `putRegistry`, `metaRegistry`, `readRegistry`, `writeRegistry` and `codecRegistry`; `@derive(Read)` / `@derive(Write)` no longer add the generated instance to them under the type's name (two `User` types in different modules overwrote each other). Import the generated `ReadUser` / `WriteUser` / `CodecUser`, or the primitives `Get.string`, `Meta.number`, … directly. Also removes `registerSchema` from `@typesugar/sql/macros`: nothing filled its table, and `sql$` inference from it was never implemented.
