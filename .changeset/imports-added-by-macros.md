---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

With `noUnusedLocals`, `--check=expanded` no longer reports an import that a macro added: `export const toUser = assert<User>();` gave `TS6133: 'ValidationFailedError' is declared but its value is never read`.
