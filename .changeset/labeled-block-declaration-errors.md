---
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

An error in a declaration whose value is a labeled block (`const names: string[] = seq: { … }`), or in `if (…) return seq: { … }`, is reported where it is. With a block of more than one line it was reported below: `check --strict` and the bundler plugins' `strict` put it on the next statement and called a `// @ts-expect-error` above it unused, and `check` and `build` put an unknown name in the type annotation there.
