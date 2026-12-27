---
"@typesugar/core": patch
---

A generic extension is also called on a value with a method that returns a `Record` of its own type parameter, such as `groupBy<K extends string>(f: (a: A) => K): Record<K, A[]>`. With `@typesugar/std/globals`, that includes every class that extends `Array`.
