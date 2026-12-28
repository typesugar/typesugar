# @typesugar/sql

> 📖 **Full documentation:** [SQL guide](https://typesugar.org/guides/sql). The microsite is the canonical reference; this README is a quickstart.

Doobie-inspired type-safe SQL for TypeScript: composable `sql` fragments, compile-time validation, and `ConnectionIO` for pure database operations.

## Installation

```bash
npm install @typesugar/sql pg   # or mysql2, better-sqlite3, @electric-sql/pglite; Node's own SQLite needs nothing
```

## Quick Start

```typescript
import pg from "pg";
import { sql, ConnectionIO, Transactor, deriveRead, Meta } from "@typesugar/sql";
import { pgPool } from "@typesugar/sql/pg";

const name = "Alice";
const age = 30;

const query = sql`SELECT * FROM users WHERE name = ${name} AND age > ${age}`;
console.log(query.text); // "SELECT * FROM users WHERE name = $1 AND age > $2"
console.log(query.values); // ["Alice", 30]

interface User {
  id: number;
  name: string;
}

// Row decoder (or generate it: import `Read` and put `/** @derive(Read) */` on `User`, for `User.Read`)
const ReadUser = deriveRead<User>({ id: { meta: Meta.int }, name: { meta: Meta.string } });

// A pure description of a database program — nothing runs yet
const getUserName = (id: number) =>
  ConnectionIO.query(
    sql`SELECT id, name FROM users WHERE id = ${id}`.toQuery<User>(),
    ReadUser
  ).map((user) => user?.name ?? "nobody");

// Your driver's own pool, and the instance that says how to use it
const transactor = Transactor.fromPool(new pg.Pool(), pgPool());
const userName = await transactor.run(getUserName(1));
```

With the [typesugar transformer](https://typesugar.org/getting-started/), leave the instance out:
`import "@typesugar/sql/pg";` and `Transactor.fromPool(new pg.Pool())`.

There is an entry for each driver: `@typesugar/sql/pg`, `/mysql2`, `/better-sqlite3`,
`/node-sqlite` and `/pglite`. For another one, or for a test, write a
[`Connection` instance](https://typesugar.org/guides/sql#another-driver-or-a-test-double).

Queries built with Kysely or Drizzle run in the same programs:
[`@typesugar/sql/kysely` and `/drizzle`](https://typesugar.org/guides/sql#queryable-queries-from-other-libraries).

A `Transactor` writes placeholders as its driver's database reads them. Outside one they are
Postgres-style (`$1, $2, …`) unless you ask: `fragment.render("sqlite")` gives `?`.

Identifiers (table and column names) can't be bound as parameters. APIs that take a name
(`Fragment.set`, `inList`, `select(...)`, …) accept a plain identifier as a string and throw
for any other string; for those, pass `Fragment.ident(name)`, which is quoted for the dialect
the query is rendered with. `Fragment.set` takes it in a `[name, value]` pair.

## Documentation

- [SQL guide](https://typesugar.org/guides/sql) — full reference
- [API Reference](https://typesugar.org/reference/packages#sql)

## License

MIT
