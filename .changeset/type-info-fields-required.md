---
"@typesugar/macros": minor
"@typesugar/testing": patch
---

`typeInfo<T>().fields` and `.methods` are always there, and their types say so: neither needs a `?.` or `!`. `@typesugar/testing` gives the same `TypeInfo`, `FieldInfo`, `MethodInfo` and `ParameterInfo`, no longer copies of its own.
