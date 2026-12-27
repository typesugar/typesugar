---
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
"@typesugar/transformer": patch
---

A method or property that shares a macro's name is no longer taken for the macro. `checker.validate(data)`, with `checker` of an interface that `@typesugar/validate` declares, was expanded as `validate<T>()`, which is an error. In a file that imports `unwrap` from `@typesugar/type-system`, `ops.unwrap(value)` with `ops: Record<"unwrap", …>` became `value`, without an error.

A package that offers a macro as a member of an object it exports registers it by both names, as `config.when` now is: `defineExpressionMacro({ name: "config.when", module: "@typesugar/core", … })`.
