---
"@typesugar/core": minor
"@typesugar/macros": minor
---

Breaking: a derived `Ord` compares the fields of `Omit`, `Pick`, `Record` and other mapped types in the order they are written, and refuses a type for which no declaration gives one.

The order used to be the one in which the type checker first met the fields' names, anywhere in the program, so an unrelated `type SortKey = "given" | "surname"` could change how a derived `Ord` sorts. `Ord<Record<"y" | "x", number>>` is now an error (TS9106): declare the fields in an interface, or give the union of keys a name. The other derives, `fieldNames<T>()` and `typeInfo<T>()` also use the written order where there is one.
