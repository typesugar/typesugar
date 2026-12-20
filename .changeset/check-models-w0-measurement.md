---
"@typesugar/transformer": patch
---

`typesugar check` and `build` accept two measurement-only environment variables for PEP-060 item 3 W0:
`TYPESUGAR_DIAGNOSTIC_SETS=<file>` writes the unexpanded and expanded programs' diagnostics (before and after the
suppression rules) as JSON, and `TYPESUGAR_MEASURE_SKIP_SOURCE_CHECK=1` skips the unexpanded program's semantic check
and checks all of the expanded program. Without them nothing changes.
