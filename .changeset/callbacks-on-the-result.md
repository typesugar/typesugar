---
"@typesugar/macros": patch
---

`typesugar check` and the editor no longer report TS7006 or TS7031 for a callback given to one of the returned value's own methods in an `ensures:` block (`ensures: { result.every((r) => r > 0); }`). A callback that still has no type once `result` has one is reported from the expanded code.
