---
"@typesugar/std": minor
---

`===` and `!==` between two values of the type `Uint8Array` now compare their bytes, in a file that imports
`@typesugar/std/syntax/eq/ops` and something from `@typesugar/std`. They compared references before, because std had no
instance for the type. The result of `new Uint8Array(n)` has the narrower type `Uint8Array<ArrayBuffer>`, and still
compares by reference; call `eqUint8Array.equals(a, b)`, or declare the variable as `Uint8Array`.

The instances are `eqUint8Array` and `hashUint8Array`, so `@derive(Eq)` accepts a `Uint8Array` field.
