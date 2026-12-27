---
"@typesugar/core": minor
"@typesugar/contracts": patch
"@typesugar/transformer": minor
---

In a project on TypeScript 7.1 or later, macros can ask the project's own type checker instead of TypeScript 6's: set `checker: "project"` in typesugar's configuration. It applies to `typesugar build`, `check`, `watch`, `fix` and `expand`, and is off by default. A question TypeScript 7 can't answer is an error, TS9706.
