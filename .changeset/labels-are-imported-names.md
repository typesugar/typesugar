---
"@typesugar/core": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/contracts": minor
"@typesugar/effect": minor
"@typesugar/testing": minor
---

Labels are imported names (PEP-066 Wave 0). A label such as `let:` or `requires:` means a macro only in a file that imports it, and a named import can rename it: `import { let as doLet } from "@typesugar/std/syntax/do"`, then `doLet: { ... }`. Side-effect imports of a syntax module work as before and bring in all its labels. A renamed label works in statement position only for now. Two packages may offer the same label; importing both under one name is an error in that file (TS9227).

For macro authors: a label macro must declare `syntaxModule`, and that module must export each label under its own name. Removed from `@typesugar/core`: `getLabeledBlock`, `getAttributeByTriggerLabel`, `activateLabelSyntax`, `isLabelSyntaxActivated`, and the `labels` tier of the syntax-marker fallback.
