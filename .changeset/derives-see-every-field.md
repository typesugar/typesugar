---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/effect": minor
---

Breaking: a derive that would ignore part of a value is now an error, and some derived `Ord`, `Hash` and `TypeGuard` results change.

**New errors.** These derives compiled, and their instances gave wrong answers or threw:

- A union whose members share a tag, such as `{ kind: "held"; from: "paid" } | { kind: "held"; from: "packed" } | { kind: "open" }`, also when another field tells them apart. The instance treated both as one member. The error (TS9103 for `@derive`, TS9106 for `derived<…>()`) names the field, the value and the two members. Give every member a required string-literal field with a value of its own. `Json`, `TypeGuard` and `Show` read only the tag, and still accept such a union.
- `Eq`, `Clone`, `Semigroup` and `Monoid` for a type with a field, or an array's element, whose only instance in scope is for another type. With an `Eq` for `Note` (`{ n: number }`), a field of type `Memo` (`{ n: number; by?: string }`) was compared without `by`, and with a hand-written `Clone<Note>` its copy could lose `by`. An instance now serves only the type it was written for, or a type with exactly the same fields, methods and index signatures, each of the same type, such as `Readonly<Note>`. A class, or a type made from one, is served only by the class's own. The error (TS9106, TS9107 or TS9001) names the instance and the field it doesn't read. Derive the typeclass for the field's type, or write an instance for it. A field written `() => void` needs one too: an instance for `type Callback = () => void` serves only fields declared as `Callback`.
- A type with a `#private` field, a field keyed by a `unique symbol`, or an index signature. The instance ignored it, so `Eq` could call two different values equal. `Eq`, `Ord`, `Hash`, `Clone`, `Show`, `Debug` and `TypeGuard` now read a symbol-keyed field when the file can name its key; a key with a name that the generated code uses itself, such as `a` or `value`, is an error that says to rename it. `Clone` still derives where it can copy the part, `Default` accepts an index signature, and a union's `TypeGuard` checks only the tag. A brand that holds nothing is accepted.
- `Clone` for a type whose fields aren't all of the value: one made from a class with a `#private` member or an `accessor` field (`extends`, `&`, `Readonly<…>`), one built on a built-in (`Date & { zone?: string }`, an interface that extends `Map` or an array), and one that takes a class's method without the data the class keeps (`Pick<Cart, "size">`). The copy threw on use, or lost its methods. A `Clone` instance written for the type is still used.
- `Eq`, `Ord`, `Hash`, `Clone`, `TypeGuard`, `Default`, `Semigroup` and `Monoid` for a type whose values are functions (`{ (e: string): void; id: number }`).
- `Eq`, `Ord`, `Hash`, `Default`, `Semigroup` and `Monoid` for a type with a field that holds a function (TS9101), also behind an alias or in an array (for which `Default` gives `[]`). `Eq` still derives when the function's type has an `Eq` instance, and now compares the field with it.
- `Ord` for a union whose order no declaration gives. It used the type checker's order, whatever the program said: `derived<Ord<Readonly<Low | High>>>()` and `derived<Ord<Readonly<High | Low>>>()` sorted alike. For a union written inside `derived<…>()`, give the type a name (`type Level = Readonly<Low | High>`) and derive `Ord` for that. For a computed one, such as `Exclude<Level, High>`, write the members out (`type Lower = Low | Mid`).
- `Ord` for a union member with a field that mixes kinds of primitive, such as `string | number`. `"a"` and `1` compared as equal. `Ord` already refused such a field of a class or interface.
- The Effect derives and `@typesugar/sql`'s derives for a union that nothing tells apart, `"red" | "green"` included. They read only the fields that all members have.
- `@typesugar/sql`'s derives for a union told apart by a field with a name other than `kind`, `_tag`, `type`, `tag` or `__typename`. They take product types only, and took such a union for one.

**Changed results:**

- `Ord` compares a union's members in the order the union is written, also through a generic alias, `Readonly<…>` or an intersection. `Hash` seeds each member by the same order. Both used the type checker's order, which depended on the rest of the program. `Hash` still does for a union such as `Exclude<Level, High>`, so its hashes can differ from one build to the next.
- `Ord` puts `undefined` (or an absent field) first, then `null`, then the values. `null` compared as equal to `0` and to every string, so a sort could leave the rest out of order.
- `Ord` compares an array field element by element, and then by length. It compared the arrays as strings, so `[10]` came before `[9]`.
- `TypeGuard` checks that a field declared as a function, or as `Function`, holds one. It accepted any value there, and refused a function for `Function`.
- `Default` gives `[]` or `undefined` for a field whose type is an alias of an array or of a type with `null`. It gave `{}`.
- `Clone` for a union copies a member that has a hand-written `Clone` instance through that instance. It copied the member field by field. An instance that is the union's `Clone`, or hands the member itself back to it, now never returns: copy the member's fields there. An instance declared below a top-level call of the union's `Clone` must move above it.
- The derived `Clone` of a field whose type is made from a class, such as `Point & { label?: string }`, keeps the prototype. The copy was a plain object. No copy runs a setter any more, or gets a field for what a getter computes.
- `Eq`, `Ord` and `Hash` read a union's member by its own fields when the only instance in scope is for another type. They used that instance.
- A derive uses the own derive of a field's type when the file declares or imports that type, also one that comes later. It could use another type's instance instead. A type whose instance is used by a top-level call must now be declared above that call.
- The discriminant is the first field that qualifies, whatever its name. A union with two such fields may switch on the other one.
- A custom derive macro, and so the Effect derives, sees the fields of `Record<"n", number>`, others that no declaration writes, and those that an interface declares with `get` or `Pick` takes from a class's getters.
- A custom derive macro gets `kind: "sum"`, with no `variants` and no `discriminant`, for a union that nothing tells apart. For a union told apart by a field of any name, it gets the `variants` and an empty `fields`, as it did for `kind`, `_tag`, `type`, `tag` and `__typename`. The callbacks of `defineCustomDerive` and `defineFieldDerive` see only `fields`.

**Now accepted:** a union told apart by a field of any name (`status`, `level`), a union with a union as a member, and `Clone` of a type with a function field among others, which keeps the function as it is.

**Not changed:** with `exactOptionalPropertyTypes`, an absent optional field still goes wrong. `Eq` throws when the other value has an object or an array there, `Show` throws for an array field, and `TypeGuard` rejects the value. `Semigroup` gives `NaN` for a number and loses a boolean, and `Default` gives a number the value 0.
