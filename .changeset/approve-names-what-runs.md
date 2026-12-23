---
"@typesugar/transformer": patch
---

When a package's `typesugar.macros` names another package's macros, approving the first runs the second's macros. `typesugar approve-macros` and the error for an unapproved package now say so: `acme-ui (runs the macros of acme-engine)`.
