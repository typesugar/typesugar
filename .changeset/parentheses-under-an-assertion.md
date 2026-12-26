---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

The expanded code keeps the parentheses it needs under `as` and `satisfies`. `f(a, b) as T`, where `f` is inlined to
`a ?? b`, was printed as `a ?? b as T`, which asserts `b` alone: a wrong error, or, in
`if (f(a, b) as number > 9)`, a wrong program from `typesugar run`, a bundler plugin or TypeScript 7.1.
