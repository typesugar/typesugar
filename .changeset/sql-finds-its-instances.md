---
"@typesugar/sql": minor
---

With the transformer, `Transactor` and `ConnectionIO.fromQueryable` find the instance themselves. Import the driver's or the query builder's entry, and pass only the pool, the client or the query:

```typescript
import pg from "pg";
import { ConnectionIO, Transactor } from "@typesugar/sql";
import "@typesugar/sql/pg";
import "@typesugar/sql/kysely";

const xa = Transactor.fromPool(new pg.Pool());
const users = await xa.run(
  ConnectionIO.fromQueryable(db.selectFrom("users").selectAll().compile())
);
```

The instances are also for a class of your own that extends the driver's, and for a client from `PGlite.create()`.

A forgotten import is an error when you build (TS9001), and so is a pool passed to `fromConnection`. An instance passed by hand still works, and is how a project without the transformer uses sql.
