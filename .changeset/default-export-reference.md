---
"@typesugar/core": patch
---

`ctx.ensureImport("default", module)` returns a usable reference: the file's own default import of the module, or an aliased import. It used to add `import { default } from …`, which is a syntax error. A default import that a local of the same name shadows is referred to through the same aliased import.
