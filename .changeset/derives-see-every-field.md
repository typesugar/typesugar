---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/effect": minor
---

Breaking: a derive that would ignore part of a value is now an error, a union's discriminant must differ in every member, and some derived `Ord` and `Hash` results change.

**New errors.** These derives compiled, and their instances gave wrong answers or threw:

- A union in which two members share the discriminant's value, such as `{ kind: "held"; from: "paid" } | { kind: "held"; from: "packed" }`. The instance treated both as one member. The error (TS9103 for `@derive`, TS9106 for `derived<…>()`) names the field, the value and the two members. Give every member a required string-literal field with a value of its own.
- A type with a `#private` field, a field keyed by a `unique symbol` (a phantom `[brand]: T` too, unless it has only one possible value), or an index signature. The instance ignored it, so `Eq` could call two different values equal. `Clone` still derives where it can copy the part, `Default` accepts an index signature, and a union's `TypeGuard` checks only the tag.
- `Eq`, `Ord` and `Hash` for a type with a field that holds a function behind an alias or in an array (TS9101). `@derive` reported only a type written out as a function, and `derived<…>()` left the field out. `Eq` still derives when the function's type has an `Eq` instance, and now compares the field with it.
- The Effect derives and `@typesugar/sql`'s derives for a union that nothing tells apart, `"red" | "green"` included. They read only the fields that all members have.
- `@typesugar/sql`'s derives for a union told apart by a field with a name other than `kind`, `_tag`, `type`, `tag` or `__typename`. They take product types only, and took such a union for one.

**Changed results:**

- `Ord` compares a union's members in the order the union is written, and `Hash` seeds each member by the same order. Both used the type checker's order, which depended on the rest of the program. A union that a conditional type such as `Exclude` computes still has it.
- The discriminant is the first field that qualifies, whatever its name. A union with two such fields may switch on the other one.
- A custom derive macro gets `kind: "sum"`, with no `variants` and no `discriminant`, for a union that nothing tells apart. For a union told apart by a field of any name, it gets the `variants` and an empty `fields`, as it did for `kind`, `_tag`, `type`, `tag` and `__typename`. The callbacks of `defineCustomDerive` and `defineFieldDerive` see only `fields`.

**Now accepted:** a union told apart by a field of any name (`status`, `level`), a union with a union as a member, and `Clone` of a type with a function field among others, which keeps the function as it is.
