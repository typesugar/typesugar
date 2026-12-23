---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

With `"erasableSyntaxOnly": true`, `typesugar check`, the bundler plugins' strict check and the editor report TS1294 for the enums, namespaces, parameter properties and casts that you write, and no longer at `@derive` and `@impl`. The namespaces that these macros generate are compiled to JavaScript.
