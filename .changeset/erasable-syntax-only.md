---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

With `"erasableSyntaxOnly": true`, `typesugar check` no longer reports TS1294 at `@derive` and `@impl`. The option is about the source that you write, and the namespaces that these macros generate are compiled to JavaScript. Your own enums, namespaces and parameter properties are still reported.
