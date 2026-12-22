---
"@typesugar/validate": patch
---

Fixes to `is`, `assert` and `validate`:

- Number and pattern index signatures are checked on the keys they cover. `{ [k: number]: string; name: number }` no longer rejects valid values, and ``{ [k: `data-${string}`]: string }`` no longer accepts wrong ones.
- Properties declared on a function type are checked. `Function`, and intersections with a function type, accept functions.
- The generated code works in a file that has its own `Date`, `Array`, `Error` or `Record`, and `is<Date>()` accepts real dates in a program that adds members to `Date`.
- Error paths point inside recursive types, for example `$.children[0].value`.
- A type used in several places is generated once. Output size no longer doubles with each level of nesting.
