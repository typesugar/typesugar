---
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A method that `@typesugar/std` declares on a built-in type, called on what a comprehension gives, is an error: `list.length.clamp(0, 9)` after `const list = seq: { ... }`. TypeScript accepts the call, so `check` and `build` said nothing, also with `--strict`, and it failed at run time. Give `list` a type annotation, or write `clamp(list.length, 0, 9)`.
