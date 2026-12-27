---
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A method that shares a macro's name, on a type of the package that has the macro, is no longer taken for the macro: `checker.validate(data)`, with `checker` of an interface that `@typesugar/validate` declares, was expanded as `validate<T>()`.
