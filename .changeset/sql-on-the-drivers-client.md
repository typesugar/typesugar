---
"@typesugar/sql": minor
---

`Transactor` runs on your driver's own pool or client, so there is no adapter to write:

```typescript
import pg from "pg";
import { Transactor } from "@typesugar/sql";
import { pgPool } from "@typesugar/sql/pg";

const xa = Transactor.fromPool(new pg.Pool(), pgPool);
```

There is an entry for each of `pg`, `mysql2`, `better-sqlite3`, `node:sqlite` (Node 22.16 or later) and PGlite. Each gives an instance of the new typeclasses `Connection<C>` (one connection) and `ConnectionPool<P>`, and with it the database's dialect. For another driver, [write the instance](https://github.com/typesugar/typesugar/blob/main/docs/guides/sql.md#another-driver-or-a-test-double): a dialect and one function that runs a statement.

On a client passed this way, and unlike before:

- Programs on one connection run one after the other. Started at once, two transactions used to share one: the second failed with "cannot start a transaction within a transaction", and a failing one could undo what another program had written.
- A pool's connection whose `ROLLBACK` failed is closed, not lent again. On a single connection, the next program starts by rolling back what was left.
- A nested `transact()` always undoes only its own work.
- `transact` fails if the database has undone the transaction. Postgres does that after any error, also one that the program handled, and its `COMMIT` then reports success. To go on after an error, put `transact()` around the statement that may fail.

`Get.buffer` and `Meta.buffer` also read a `Uint8Array`, which is what `node:sqlite` and PGlite give for bytes. They gave `null`.

Deprecated, gone in typesugar 0.7.0: `DbConnection`, `DbConnectionPool`, `TransactorOptions` and `new Transactor(acquire, release)`. They work as before until then. Pass the driver's pool and its instance instead.
