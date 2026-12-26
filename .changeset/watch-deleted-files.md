---
"@typesugar/transformer": patch
---

`typesugar watch` sees at once that a file was deleted or renamed. On macOS under load it could go on reporting "File not found" (TS6053) for it.
