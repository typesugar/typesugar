---
"@typesugar/sql": minor
---

**Breaking:** the AND combinators print different SQL text, and a nested `transact()` no longer
starts a second transaction.

What to change:

- `and`, `whereAnd`, `andTyped` and `whereAndTyped` put parentheses around each condition, so one
  containing `OR` keeps its meaning. Tests that compare SQL text need the new text.
- A `transact()` inside a transaction no longer sends a second `BEGIN`. It uses the new optional
  `DbConnection.savepoint` method. Without that method it joins the outer transaction, which can't
  commit after a nested failure, even one the program handled.
- `Fragment.or([])`, `orTyped()`, `Fragment.set({})`, `setTyped(write, {})`, `Fragment.values([])`
  and `valuesManyTyped(write, [])` throw instead of rendering incomplete SQL. `Fragment.set` leaves
  out `undefined` values, and also takes `[name, value]` pairs for names that need
  `Fragment.ident`.
- `Meta.nullable(m).unsafeGet(null)` returns `null` instead of throwing.
- `let:` blocks work on `ConnectionIO`: the package exports the `FlatMap` instance they need. If you
  export your own `FlatMap<ConnectionIO>` instance from another module, delete it: two of them are
  reported as ambiguous.
- `@schema`, `parZip` and `parSequence` are gone. `@schema` had no effect. The other two ran their
  programs one after the other: use `zip` and `sequence`.
- `@derive(Read)` and the other derives reject a generic type unless its type parameters have
  defaults, and a field whose type is your own class or interface named `Date`.
- `Meta.json` returns a string that is not JSON text as it is. It returned `null`, which lost JSON
  strings that `pg` had already parsed.

Fixed as well: a trailing line comment no longer swallows what is appended after it, `OFFSET`
without `LIMIT` works in MySQL and SQLite, `RETURNING` inside a string literal or a CTE is not mistaken
for the statement's own, `sql$` types `WITH … SELECT` rows and reports the same syntax warnings as `sql`, and
the warnings ignore string literals.
