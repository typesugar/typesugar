---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"typesugar": minor
---

**A generic instance can be for several types.** `mapLookup<K, V>(): Lookup<Map<K, V>, K, V>` is found for a `Map<string, number>`, and the other types have to agree with what the call knows. The first type has to mention every type parameter.

**A generic instance can be for every type under a bound.** `zodSchema<S extends ZodType>(): Schema<S, output<S>>` serves each class that extends `ZodType`. Every instance for a type that has a name comes before it, and a narrower bound comes before a wider one. A bound that everything meets, such as `object`, is TS9012.
