---
"@typesugar/core": patch
---

Importing `@typesugar/core` no longer runs the project's `typesugar.config.*`. The config is read when something first asks for a setting.
