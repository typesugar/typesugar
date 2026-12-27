---
"@typesugar/transformer": patch
---

`typesugar watch` sees at once that a file was deleted or renamed. On macOS under load it could go on reporting "File not found" (TS6053) for it. It also sees that such a file is back when macOS doesn't say so.
