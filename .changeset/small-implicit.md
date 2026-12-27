---
"@typesugar/macros": patch
---

A function with an `= implicit()` parameter adds 0.2 KB to a browser bundle instead of 3.9 KB (minified, esbuild). The bundler kept the instances for `number`, `string` and the other primitives in every program that imports `implicit`, `pipe` or another placeholder.
