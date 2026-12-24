---
"@typesugar/transformer": patch
---

`typesugar build`, `typesugar watch` and ts-patch: names that a macro writes now work in CommonJS output. An imported or exported instance that `summon`, `implicit()` or `===` uses stayed a bare name (`eqPoint.equals(...)`), a ReferenceError when the program ran, and `exports` lacked the companion of an exported derived type (`Point.Eq`). In every module format, generated code can now also use what its own `namespace` exports.
