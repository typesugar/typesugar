---
"@typesugar/transformer": minor
---

A macro package from outside typesugar runs on typesugar's TypeScript 6, whatever TypeScript the project has. Before,
its `import ts from "typescript"` found the project's, which has no compiler API from version 7. This needs Node.js
22.15 or later; before that, the package isn't loaded, and a warning says why. A library that the macro package loads
still gets the project's TypeScript, so bundle one that uses `typescript`.
