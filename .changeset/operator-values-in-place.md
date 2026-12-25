---
"@typesugar/macros": patch
"@typesugar/transformer": patch
---

`typesugar check` and the editor no longer report "Type 'number' is not assignable to type 'Rational'" (TS2322) on a rewritten `a * b`, `a - b` or `a / b` that is a field of an object, the body of an arrow function, an array element, a class field, a parameter's default, a `yield` or a branch of `? :`. Only a `const`, a `return`, an assignment and an argument were recognised. A value that doesn't fit is still an error, and so is anything else wrong in the literal or call around it.
