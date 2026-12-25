---
"@typesugar/macros": minor
---

`@derive(Json)` and `@derive(Debug)` keep what is in a `Set` or a `Map`. Both wrote it as `{}`, and `fromJson` accepted that.

- `toJson` gives a `Set` as an array of its elements and a `Map` as an array of its `[key, value]` pairs, at any depth in the type, and `fromJson` makes the `Set` or `Map` again. It throws for anything else, the old `{}` included.
- `fromJson` makes a `Date` from its ISO string. It used to refuse one in a field of the type itself, and to leave it a string deeper down.
- `@derive(Json)` is now an error (TS9106) where `fromJson` couldn't tell what to make: a `Set`, `Map` or `Date` in a union of object types that no literal field tells apart (`Set<string> | string[]`) or in a tuple of varying length, a type that extends one of them, and one with fields of its own beside (`Set<string> & { label: string }`). The derive guide has the whole list.
- `debug` prints a `Set` and a `Map` in the same form.
