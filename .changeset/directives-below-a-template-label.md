---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

`check --strict`, `build --strict` and the bundler plugins' strict check honour a `// @ts-expect-error` or `// @ts-ignore` below a labeled block in a template (`${let: { … } yield: { … }}`), and report one that nothing needs. They no longer call a used one unused inside a nested labeled block or a callback in one, and report none as unused in a `// @ts-nocheck` file. The editor no longer calls one below such a template unused when it accepts a broken `requires`.

A comment between `const x =`, `return` or `export default` and a labeled block, or between two declarators, stays where it is, so a directive there applies to the line below it.
