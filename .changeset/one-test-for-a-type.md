---
"@typesugar/macros": minor
"@typesugar/std": minor
"@typesugar/validate": minor
"@typesugar/derive": minor
"typesugar": minor
---

A derived `TypeGuard` and `fromJson` of a derived `Json` test a value for the type TypeScript has for each field, with the code that `is<T>()` uses. They used to go by how the type was written.

- A field whose type is an alias of a union (`type Color = "red" | "green"`) is tested for its members. `TypeGuard` took any value there, and `fromJson` threw for every value.
- The elements of an array, tuple, `Set` or `Map`, the fields of a nested object, and those of a union's member are tested too. `TypeGuard` took `{}` for an array, a nested object or a `Set`, and both looked only at a union's tag.
- `TypeGuard`'s `is` returns `value is A`, so it narrows. An instance written by hand has to say so: `is: (v): v is string => typeof v === "string"`.
- `fromJson` throws for what JSON changed and it can't change back: `null` for a `NaN`, and `{}` for a `RegExp`, an `Error` or a typed array.
- Deriving either is an error (TS9106) for a type that no code can test for, such as a `unique symbol` or a type without an end. So is `TypeGuard` for a union with a member that has a `#private` field.

`is`, `assert` and `validate` accept a template literal type with one `string` or `number` placeholder, such as `` `user-${string}` ``, and a branded array or object.
