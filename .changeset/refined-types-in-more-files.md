---
"@typesugar/transformer": patch
"@typesugar/type-system": patch
---

- An unchecked value is also reported where the refined type comes from a declaration file with `export as namespace`.
- JavaScript files with a JSDoc cast no longer stop with TS9706 in a project on TypeScript 7.1.
