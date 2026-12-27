---
"@typesugar/transformer": patch
---

`typesugar build` also warns that `removeComments` drops the `@impl` tags of a package's instances (TS9013) when the
project's own TypeScript 7.1 writes the declarations.
