---
"@typesugar/transformer": minor
---

A macro package from outside typesugar runs on typesugar's TypeScript 6, also in a project on TypeScript 7. Before, its
`import ts from "typescript"` found the project's, which has no compiler API from version 7. A library that the macro
package loads still gets the project's, so bundle one that uses `typescript`. Before Node.js 22.15, and in the VS Code
extension, nothing changes yet: there a macro package needs TypeScript 6 in the project.
