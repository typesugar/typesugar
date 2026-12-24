---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
---

Breaking: an instance is no longer used for a type with other fields. With only an `Eq<Note>` in scope, `summon<Eq<Memo>>()` and `memo1 === memo2` used it for a `Memo` with one more optional field, `by`, so two memos that differ in `by` compared equal.

`summon`, `= implicit()`, operators, method syntax and `extend()` now follow the rule that derived fields follow: an instance serves its own type, or one with exactly the same fields, each of the same type. Otherwise you get TS9001, which names the instance and the field: "`eqNote` is for Note, which has no `by`". `summon` and `= implicit()` first try to derive an instance in place, as they do with none in scope. Derive the typeclass for the type you use, write an instance for it, or call the instance yourself (`eqNote.equals(memo1, memo2)`).

An instance that reads all of the value although its type is another one is still used: a union's for an operand that was narrowed to a member, `number`'s for an enum, and a type's for an object literal that leaves out its optional fields.

The rule also refuses some instances that read everything:

- One for a type with an optional field that the value's declared type lacks: an `Eq<Memo>` for a `Note`.
- One for another class, also for a class that extends it and adds nothing, and one for an interface with a class's fields.
- One for a type with an `any` in it (`any[]`, `{ v: any }`) where the value's type has another type there (`number[]`), and the reverse.
- One for a type with a brand that no value has (`{ id: string }` for `{ id: string; __brand?: "User" }`).
- One for a function type's alias (`type Callback = () => void`) where the type is written out.
- One for a type that declares the same method again, or that inherits a method which returns `this`.
