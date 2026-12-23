---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

`check --strict`, `build --strict` and the bundler plugins' strict check honour a `// @ts-expect-error` or `// @ts-ignore` below a labeled block in a template (`${let: { … } yield: { … }}`), and report one that nothing needs. The strict checks and the editor no longer call one unused there when it accepts a broken `requires`.
