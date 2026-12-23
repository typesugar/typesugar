---
"@typesugar/transformer": patch
---

Pipelines in one process share the parsed `.d.ts` files of TypeScript's library and `@types` packages, so a second project, or a second transform in a test run, starts faster.
