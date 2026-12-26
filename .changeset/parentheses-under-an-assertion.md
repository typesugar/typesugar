---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
"unplugin-typesugar": patch
---

The expanded code keeps the parentheses it needs when a call is replaced by the body of an inlined function:

- Under `as` and `satisfies`. `f(a, b) as T`, where `f` is inlined to `a ?? b`, was printed as `a ?? b as T`, which
  asserts `b` alone: a wrong error, or, in `if (f(a, b) as number > 9)`, a wrong program from `typesugar run`, a bundler
  plugin or TypeScript 7.1.
- Around a `<` with a `>` after it in a list of arguments or elements. `g(less(n, m), greater(m, (n + 1) * 2))` was printed as
  `g(n < m, m > (n + 1) * 2)`, which reads as a call with type arguments.
  A bundler that parses the JavaScript as TypeScript, such as esbuild and Vite, read `g((a < b) as boolean, c > (d))` that way
  too, also as you wrote it.
- Around a unary operator left of `**` or after a `-`, also under an assertion (`-(negate(n) as number)`), and an `in` at
  the start of a `for` header. Here TypeScript 6's JavaScript had the fault too.
