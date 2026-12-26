---
"@typesugar/core": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

The check of the expanded code (`check --strict`, `--check=expanded`, and `check` and `build` with TypeScript 7.1) and the
declarations read a call of an instance's method as you wrote it. The body that takes its place is only in the
JavaScript. It could have another type than the method, or be an error by itself:

- `S.formatter(n)()` was "Expected 1 arguments" (TS2554) where the method returns `(width?: number) => string` and its
  code `(width) => …`.
- `E.equals(OK, GONE)` was "no overlap" (TS2367), for two constants.
- A parameter that only the method gives a type to had none (TS7006).

In a JavaScript file, which can't hold types, that check doesn't report the missing ones of generated code.
