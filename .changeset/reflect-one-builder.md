---
"@typesugar/macros": minor
"@typesugar/reflect": minor
---

- **`typeInfo<T>()`, `fieldNames<T>()` and `@reflect` no longer list private members.**
  `#private`, `private` and `protected` members and symbol keys are gone from `fields`, `methods`
  and `fieldNames<T>()`.
- **`kind` changes for types that are not declarations.** `typeInfo<T>()` gives `"primitive"`,
  `"union"`, `"intersection"`, `"tuple"` or `"function"` where it gave `"type"`, and `"array"` where
  it gave `"interface"`. An enum member is `"enum"`; `typeof` a class or enum is `"type"`. A
  primitive, array, tuple or enum has no fields and no methods, also as part of a union or a brand;
  it listed the standard library's.
- **`@reflect` on a type alias describes the type the alias names.** An alias of an interface, class
  or enum has that `kind`, a union or intersection lists its fields, and methods are in `methods`.
- **`@reflect` types a method as the type checker does.** An unannotated return type was `"void"`
  and an unannotated parameter `"unknown"`; a return type `this` is now the class's name; a
  parameter with a default is `optional`; a destructured parameter is named `__0`. An interface's
  methods move from `fields` to `methods`, where nothing says that a method is optional.
- **`readonly` is the type checker's answer.** It ignored `-readonly`, `Readonly<T>` in a base,
  `as const` and accessors, and was always `false` for `@reflect` on a type alias.
- A mapped type's member that can't be called is a field; it was missing. An optional one has the
  mapped type's type, not the source's.
- Long types are written out, without `... 28 more ...`. A type guard's return type is its
  predicate, `x is string`.
- Static methods are listed, with `isStatic: true`. A declaration's `extends` (names without type
  arguments) and a union's `variants` are in the metadata.
