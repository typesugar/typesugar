---
"@typesugar/macros": patch
"@typesugar/transformer": patch
---

`typesugar check` and the editor no longer report "Type 'number' is not assignable to type 'Rational'" (TS2322) on a rewritten `a * b`, `a - b` or `a / b` that is a field of an object, the body of an arrow function, an array element, a class field, a default (of a parameter or in destructuring), a JSX attribute or child, a `yield`, a branch of `? :` or a side of `??` or `||`. Only a `const`, a `return`, an assignment and an argument were recognised. A value that doesn't fit is still an error, and so is anything else wrong in the literal, JSX element or call around it.
