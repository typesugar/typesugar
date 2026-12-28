---
"@typesugar/macros": patch
---

`===` between two variants of a union whose instance it uses, `card === cash`, is no longer an error (TS2367, "no overlap"): the build calls the instance's `equals`.
