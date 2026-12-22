---
"typesugar": minor
---

Breaking: installing `typesugar` no longer installs `@typesugar/fp`, `@typesugar/derive`, `@typesugar/reflect` or `@typesugar/contracts`, which it never used. A project that imports one of them without declaring it now has to add it to its own `package.json`. `derive`, the derive markers, `typeInfo`, `fieldNames` and `validator` can be imported from `typesugar` instead.
