---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
---

An incremental check no longer reads and hashes a file that macros read once per source that uses it. It checks the file's size and times, and reads it again only when they changed.
