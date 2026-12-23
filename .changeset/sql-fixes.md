---
"@typesugar/sql": minor
---

Fixes to tags, column values and transaction errors:

- The `sql` and `sql$` macros only expand tags that come from `@typesugar/sql`. Drizzle's and Kysely's `sql` tags were rewritten as ours in a project that also used this package. A file that uses `sql` without importing it no longer gets the import added.
- `Meta.dateOnly` writes back the day it read. A `Date` at local midnight, as `pg` returns for a `DATE` column, was written as the day before in time zones east of Greenwich.
- `Meta.boolean` reads MySQL `BIT(1)` zero and `"0"` as `false`.
- `Meta.nullable` writes NULL for `undefined`, so `@derive(Write)` accepts an omitted `Date | null` field.
- `@derive` accepts `Buffer` fields with current `@types/node`.
- When a rollback fails, `transact` throws the error that caused it, with the second one as `rollbackError`. A failed `BEGIN` is reported as itself, not as the failed rollback after it, and with `Transactor.fromConnection` it no longer rolls back a transaction that another call has open on the same connection.
