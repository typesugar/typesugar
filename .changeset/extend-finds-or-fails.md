---
"@typesugar/transformer-core": patch
---

`extend(value).method()` for which there is no instance, no extension and no method of the value's own is an error that says what is missing. It was left as `value.method()` without a message, and threw at run time. The same goes for a value whose type typesugar can't tell, such as an `any`: give it a type annotation, or call the function or the value's own method without `extend()`.
