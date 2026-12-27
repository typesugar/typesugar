---
"@typesugar/sql": minor
---

Queries built with Kysely or Drizzle run in a `ConnectionIO` program, on its connection and in its transaction, without an adapter:

```typescript
import { kyselyQuery } from "@typesugar/sql/kysely";

ConnectionIO.fromQueryable(db.selectFrom("users").selectAll().compile(), kyselyQuery());
```

For Drizzle, pass `query.toSQL()` and `drizzleQuery` from `@typesugar/sql/drizzle`. [The guide](https://github.com/typesugar/typesugar/blob/main/docs/guides/sql.md#queryable-queries-from-other-libraries) says what differs from running the query with the library itself.

An instance of `Queryable` now gives the SQL, `toSql(query): { sql, params }`, and the `Transactor` runs it. Deprecated, gone in typesugar 0.7.0: `QueryableCompanion.make(execute)`, whose instance ran the query itself. It works as before until then, with three changes to types:

- A `Queryable` written as an object, without `make`, needs `toSql` now.
- `Queryable<Q>` no longer has `execute`, so `instance.execute(query, conn)` doesn't compile on a value annotated with that type. Leave the annotation out, or run the query with `ConnectionIO.fromQueryable`.
- `ConnectionIO.fromQueryable` gives `ConnectionIO<SqlRow[]>` unless you name another type; it was `ConnectionIO<unknown>`. It still is for an instance from `make`, if that isn't annotated as `Queryable<Q>`.
