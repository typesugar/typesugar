---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

With `noUnusedLocals`, `--check=expanded` and the bundler plugin's `strict` option no longer report an import that a macro added: `export const toUser = assert<User>();` gave `TS6133: 'ValidationFailedError' is declared but its value is never read`.
