---
"@typesugar/core": patch
"@typesugar/effect": patch
"@typesugar/macros": patch
---

Error messages and `typesugar explain` show the forms that stay: JSDoc tags, `seq:` and `par:` blocks, and `layer<…>()` calls.

`/** @impl Show<Point> */` on a class says that the tag goes on a const. It has never registered a class.
