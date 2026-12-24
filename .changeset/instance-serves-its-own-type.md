---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

Breaking: an instance is no longer used for a type with other fields. With only an `Eq<Note>` in scope, `summon<Eq<Memo>>()` and `memo1 === memo2` used it for a `Memo` with one more optional field, `by`, so two memos that differ in `by` compared equal.

`summon`, `= implicit()`, operators, method syntax and `extend()` now follow the rule that derived fields follow: an instance serves its own type, or one with exactly the same fields, all the way down, whatever the types are called. A class is served only by an instance for that class. Otherwise you get TS9001, which names the instance and the field: "`eqNote` is for Note, which has no `by`". `summon` and `= implicit()` first try to derive an instance in place, as they do with none in scope. Derive the typeclass for the type you use, write an instance for it, or call the instance yourself (`eqNote.equals(memo1, memo2)`).

An instance that reads all of the value although its type is another one is still used: a union's for an operand that was narrowed to a member, `number`'s for an enum, and a type's for an object literal that leaves out its optional fields. That also goes for a field: an `Eq<{ size: number }>` serves `{ size: Size }` when `Size` is an enum.

The rule also refuses some instances that read everything:

- One for a type with an optional field that the value's declared type lacks: an `Eq<Memo>` for a `Note`.
- One for another class, also for a class that extends it and adds nothing, and one for an interface with a class's fields, or with those of a type made from a class (`Pick<C, "id">`).
- One for a type with an `any` in it (`any[]`, `{ v: any }`) where the value's type has another type there (`number[]`), and the reverse.
- One for a type with a brand that no value has (`{ id: string }` for `{ id: string; __brand?: "User" }`).
- One for a type with a function that takes other parameters: `{ on: () => void }` for `{ on: (e?: string) => void }`.
- One for a type with a generic or overloaded function, a constructor, or a function with properties, that the value's type declares again.
- One for an empty interface, for `{}` or another empty interface.
- One for the same values written as another union: `{ ok: true } | { ok: false }` for `{ ok: boolean }`.

An enum's instance no longer serves a `number`, which can be one that the enum doesn't have.
