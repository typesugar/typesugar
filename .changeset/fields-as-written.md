---
"@typesugar/core": minor
"@typesugar/macros": minor
---

Breaking: a derived `Ord` compares the fields of `Omit`, `Pick`, `Record` and other mapped types in the order they are written, and refuses a type for which no declaration gives one.

The order used to be the one in which the type checker first met the fields' names, anywhere in the program, so an unrelated `type SortKey = "given" | "surname"` could change how a derived `Ord` sorts. `Omit`, `Pick`, `Partial` and the like now have the fields in the order of the type they are made from, and `Record` in the order of its keys: a named union or an enum. `Ord<Record<"y" | "x", number>>` is now an error (TS9106): declare the fields in an interface, or list their names in a type of its own and use that. An interface that extends `Pick<T, …>` or `Omit<T, …>` of its own type parameter `T` is refused too: declare the fields in it. The type of an object literal with a spread has its fields in the order they are written too: `{ ...defaults, priority: 1 }` starts with those of `defaults`, where it used to start with `priority`. The other derives, `fieldNames<T>()` and `typeInfo<T>()` also use the written order where there is one.
