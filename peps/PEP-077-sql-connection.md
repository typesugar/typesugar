# PEP-077: sql Runs on the Driver's Own Client

**Status:** Implemented (Waves 1–5)
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-073](PEP-073-generic-instances.md) (generic instances), PEP-076 (finding instances), PEP-078 and PEP-079 (the same question for `validate`, `graph` and `collections`)
**Diagram:** [flow](PEP-077-sql-connection-flow.html) (open in a browser; click a step)
**Evidence:** [programs](reviews/2026-12-sql-connection/README.md)

## Summary

Today every user of `@typesugar/sql` writes an adapter object, a `DbConnection`, before the first query runs. This PEP replaces it with two typeclasses, `Connection<C>` and `ConnectionPool<P>`, and ships their instances for `pg`, `mysql2`, `better-sqlite3`, `node:sqlite` and PGlite.

| Before                                                                                        | After                                                       |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| About 15 lines per project, with `begin`, `commit`, `rollback` and savepoints written by hand | `import "@typesugar/sql/pg";`                               |
| `Transactor.fromPool(adapter, { dialect: "mysql" })`; without the option, MySQL gets `$1`     | `Transactor.fromPool(pool)`; the instance knows the dialect |
| Two programs on one connection share a transaction, and one can undo what the other wrote     | They run one after the other                                |

## The problem

This is the shortest correct adapter for a `pg` pool:

```typescript
import pg from "pg";
import { Transactor, type DbConnection } from "@typesugar/sql";

const pool = new pg.Pool();
const clients = new WeakMap<DbConnection, pg.PoolClient>();

const xa = Transactor.fromPool({
  connect: async () => {
    const client = await pool.connect();
    const conn: DbConnection = {
      query: async (text, params) => (await client.query(text, [...params])).rows,
      execute: async (text, params) => (await client.query(text, [...params])).rowCount ?? 0,
      begin: async () => void (await client.query("BEGIN")),
      commit: async () => void (await client.query("COMMIT")),
      rollback: async () => void (await client.query("ROLLBACK")),
      // and savepoint(), or a nested transact() can't fail on its own
    };
    clients.set(conn, client);
    return conn;
  },
  release: async (conn) => clients.get(conn)!.release(),
});
```

It is easy to get wrong without noticing:

- **The dialect is a separate option.** Leave it out for MySQL or SQLite, and the SQL has Postgres placeholders.
- **A connection whose `ROLLBACK` failed goes back to the pool** with its transaction open, because `release` isn't told.
- **One connection has no protection.** With `Transactor.fromConnection`, the usual form for SQLite, this program loses a row that it reported as written:

```typescript
await Promise.allSettled([
  xa.transact(insert(1).andThen(insert(2)).andThen(fail)), // rolled back, as it should be
  xa.run(insert(3)), // resolves, but its INSERT ran inside the other's transaction
]);
// rows in the table: none
```

## The typeclasses

```typescript
/** C is one connection to a database. */
export interface Connection<C> {
  readonly dialect: SqlDialect;
  /** The statement that opens a transaction; BEGIN if left out. */
  readonly begin?: string;
  run(
    connection: C,
    sql: string,
    params: readonly unknown[]
  ): StatementResult | Promise<StatementResult>;
}

export interface StatementResult {
  readonly rows: SqlRow[]; // objects by column name
  readonly rowCount: number; // rows changed, or returned
}

/** P is a pool that lends connections. */
export interface ConnectionPool<P> {
  readonly acquire: (pool: P) => Promise<LentConnection>;
}

export interface LentConnection<C = unknown> {
  readonly connection: C;
  readonly instance: Connection<C>;
  /** `broken`: a transaction may still be open on it, so close it. */
  release(broken: boolean): void | Promise<void>;
}
```

For a driver that has no entry here, the instances are written once:

```typescript
import type { ReservedSql, Sql } from "postgres";

/** @impl */
const reserved: Connection<ReservedSql> = {
  dialect: postgres,
  run: async (client, sql, params) => {
    const result = await client.unsafe(sql, [...params] as never[]);
    if (sql === "COMMIT" && result.command === "ROLLBACK") throw new Error("Rolled back instead");
    return { rows: [...result], rowCount: result.count ?? 0 };
  },
};

/** @impl */
export const postgresJs: ConnectionPool<Sql> = {
  acquire: async (pool) => {
    const connection = await pool.reserve();
    return { connection, instance: reserved, release: () => connection.release() };
  },
};
```

### One method, not seven

The starting point was `query`, `execute`, `begin`, `commit`, `rollback` and `savepoint`. Only the way to run a statement differs between drivers:

- **Transactions are SQL.** `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `RELEASE SAVEPOINT` and `ROLLBACK TO SAVEPOINT` are the same text in Postgres, MySQL and SQLite. `Transactor` runs them through `run`, so an instance can't leave out savepoints. If a dialect with other words is added (SQL Server's `SAVE TRANSACTION`), they go in `SqlDialect`.
- **`query` and `execute` are one call in every driver** except `better-sqlite3` and `node:sqlite`, and there the prepared statement says whether it returns rows. With two methods, `ConnectionIO.raw("DELETE …")` throws on `better-sqlite3`, because `raw` always asks for rows.

**`Transactor` handles three faults that a driver doesn't report**, once for every instance:

- After a failed `ROLLBACK` the transaction may still be open. A pool closes the connection; on a single one, the next program starts with a `ROLLBACK`, and fails if that fails.
- After an error, Postgres answers `COMMIT` with success and rolls back. So when a statement in the transaction has failed, a `SELECT 1` goes before the `COMMIT`: it is refused if the transaction is gone, and `transact` fails.
- An instance that throws, at any point, gives the connection back.

`begin` is there for `{ ...betterSqlite3(), begin: "BEGIN IMMEDIATE" }`, which a hand-written adapter can do today.

### A client and a pool

A transaction needs one connection from its first statement to its last, and `pool.query` may use another one each time. So a pool is not a `Connection`, and a file that mixes them up doesn't build:

| Written                                      | Result                                                              |
| -------------------------------------------- | ------------------------------------------------------------------- |
| `Transactor.fromPool(new pg.Pool())`         | Each program has a connection to itself, given back when it is done |
| `Transactor.fromConnection(new pg.Client())` | Programs run one after the other on it                              |
| `Transactor.fromConnection(new pg.Pool())`   | TS9001: no `Connection<Pool>`                                       |

`mysql2`'s types make a `Pool` a kind of `Connection`. So its instance is for a connection without a `getConnection`, and also refuses a pool when it runs, for code whose types don't say that it is one.

A waiting line per connection makes the second row true, also across several `Transactor`s on one client. **Its cost:** a program that waits for another program on the same connection waits forever, as with a pool of one: `ConnectionIO.async(() => xa.run(other))`. Today the inner program joins the outer one's transaction. The documentation says to use `flatMap`.

The two names, `fromPool` and `fromConnection`, exist already. One `Transactor.from(either)` would need an instance made from another, and would hide the difference that matters.

`ConnectionPool` has one type parameter. With a second one for the client, `ConnectionPool<P, C>`, only the instance would know `C`, and `main` finds no instance for such a type.

### Synchronous drivers, and effects other than `Promise`

`run` returns the result or a promise of it, so `better-sqlite3` needs no wrapper. `transact` and `run` return a promise for every driver.

The general form, `Connection<F, C>`, would let `xa.run(program)` return an `Effect`. **It costs the user who only has `pg`:**

```typescript
Transactor.fromPool(pool); // TS9001: no Connection<unknown, Pool>
Transactor.fromPool<PromiseF, pg.Pool>(pool); // works
```

Only the instance knows `F`, and TypeScript has typed the call before it is found. This is measured on `main` and on #332. A loop through a `Monad` instance also took 68 ms where `await` took 13 ms, for 200,000 steps.

So the typeclass is written for `Promise`. An Effect user wraps the call, `Effect.tryPromise(() => xa.run(program))`, and loses interruption inside a program. If PEP-076 makes types known in time that only an instance knows, `F` can be added with `PromiseF` as its default.

### What belongs where

| Question                                                | Answered by                                                                                                                      |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| How are placeholders, quoted names and `LIMIT` written? | `SqlDialect`, in `dialect.ts`, as today                                                                                          |
| Which dialect does this database read?                  | `Connection.dialect`. The `dialect` option of `Transactor` goes                                                                  |
| What does the driver return?                            | `Connection.run` turns it into rows by column name, and a count                                                                  |
| Which values does the driver refuse?                    | `Connection.run` converts them. SQLite's drivers throw on `true`, a `Date` and `undefined`, so they get `1`, ISO text and `NULL` |
| How does a column become a `Money`, and back?           | `Get` and `Put`, as today. They read what each driver returns: `1` or `true`, `"42"` or `42`                                     |

Two columns with the same name in one row still collide, as they do in `pg` and `mysql2` themselves.

## Where the instances live

**In one entry per driver, named after its package:** `@typesugar/sql/pg`, `/mysql2`, `/better-sqlite3`, `/node-sqlite` and `/pglite`. Each driver is an optional peer dependency, and the entries import only its types, so nobody installs a driver they don't use. PEP-078 and PEP-079 use the same rule.

| Option                         | Why, or why not                                                                                                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An entry per driver**        | `import "@typesugar/sql/pg";` brings the instances into scope, and one version covers all                                                           |
| A package per driver           | Five more packages to publish and keep in step, for about 30 lines each. Right for a library that needs macros or an API of its own, as Effect does |
| All in `@typesugar/sql` itself | Without `pg` installed, its types are errors, or `any` with `skipLibCheck`, and a `Connection<any>` would fit every client                          |

| Entry             | Instances for                                              | Checked against                                                                                                                                                                                                                                                                                 |
| ----------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/pg`             | `Pool`, `ClientBase` (`Client` and `PoolClient`)           | PGlite behind a socket: the real driver and Postgres's own code. It runs one session at a time, so not two at once                                                                                                                                                                              |
| `/pglite`         | `PGlite`                                                   | PGlite                                                                                                                                                                                                                                                                                          |
| `/better-sqlite3` | `Database`                                                 | SQLite                                                                                                                                                                                                                                                                                          |
| `/node-sqlite`    | `DatabaseSync` (Node 22.16 or later)                       | SQLite                                                                                                                                                                                                                                                                                          |
| `/mysql2`         | `Pool`, `Connection`, `PoolConnection` of `mysql2/promise` | **Not MySQL.** 3.24.0 or later: the ones before send every number as a `DOUBLE`, which MySQL 8.0.22 and later refuse in `LIMIT ?`. The types, and `mysql2`'s own protocol against a stand-in that runs the SQL on SQLite: prepared statements, result shapes, connections given back and closed |

The drivers' instances have a bound, which PEP-076's Wave 2 allows: `PGlite.create()` gives `PGlite & {…its extensions}`, and `pglite<C extends PGlite>(): Connection<C>` covers them all. So do the others for a class that extends the driver's, and `pgClient` for a union such as `Client | PoolClient`.

One suite of tests runs on all of them: rows and counts, values, commit and rollback, nested transactions, an error from the database, and programs that run at once. A run against a MySQL server would need one in CI, which is a change to the workflow and is left out here.

## What happens to `DbConnection`

It is deprecated with the release that has `Connection`, and gone in typesugar 0.7.0. Until then, code that has one compiles, runs and shows a deprecation in the editor.

`typesugar fix` doesn't rewrite it. The adapter is the user's own code, and nothing in it says which driver it wraps, so there is no safe edit to make. The same goes for `Queryable`'s `execute` in Wave 2, whose body can do anything with its connection.

| Before                                                          | Write instead                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------- |
| `Transactor.fromConnection(adapter, { dialect })`               | `Transactor.fromConnection(client)`, with the driver's import |
| `Transactor.fromPool({ connect, release }, { dialect })`        | `Transactor.fromPool(pool)`                                   |
| `new Transactor(getConnection, releaseConnection, { dialect })` | A `ConnectionPool` instance                                   |
| A `DbConnection` that logs, for a test                          | A `Connection` for a class of your own, or PGlite             |

## `Queryable`

`Queryable<Q>` lifts another library's query into a program. Today its instance runs the query itself, on a `DbConnection`, so it has to know the driver as well as the query builder. With `Connection`, each typeclass has one job: **`Queryable` gives SQL, `Connection` runs it.**

```typescript
export interface Queryable<Q> {
  toSql(query: Q): { readonly sql: string; readonly params: readonly unknown[] };
}
```

```typescript
import "@typesugar/sql/kysely";
import "@typesugar/sql/pg";

const adults = db.selectFrom("users").select(["id", "name"]).where("age", ">", 18);

const program = ConnectionIO.fromQueryable(adults.compile()) // today: (adults, kyselyQueryable)
  .flatMap((rows) => ConnectionIO.execute(audit(rows.length)));
```

- **It is found by itself, like `Connection`.** Kysely's `CompiledQuery<O>` needs a generic instance, so that waits for #332. Drizzle's `Query`, from `query.toSQL()`, doesn't.
- **The instance is for the compiled query, not the builder.** Kysely has a builder type for each kind of statement, and #332 refuses an instance for them: in `SelectQueryBuilder<DB, TB extends keyof DB, O>` one type parameter depends on another.
- **The rows are `SqlRow`**, whatever `O` says, unless the caller gives the type. Types that the instance knows are PEP-076's subject.
- An instance with `execute` keeps working until 0.7.0.

## `Get`, `Put` and `Meta`

Before Wave 4, `summon<Get<string>>()` was TS9001. The documented instances (`Get.string`, `Meta.date`) had no `@impl` tag, and the ten tagged ones were for an older copy of the typeclasses.

**The tags are on the documented instances**, one per type: `string`, `number`, `bigint`, `boolean`, `Date`, `Buffer`. `int`, `dateOnly` and `uuid` have none, because each is a second instance for its type, and nor has `json`, which is for `unknown`. `Get.array`, `Put.array` and `Meta.array` have it too, so an array's instance is made from its element's.

**They count as imported by name in a file that imports `Get`**, because they are members of its namespace. So one of the user's own, brought in by an import without names, loses to `Get.string` without a message. PEP-073 puts the declaring package's instances last; a typeclass's own namespace should be among those. That is for the engine, and the guide names the limit until then.

**A `Meta` is a `Get` and a `Put` for TypeScript too**, and a `Codec` a `Read` and a `Write`. The types only differed in `_tag`, which nothing read, so the six typeclasses no longer have it. PEP-073's Wave 5 lets an instance count for each typeclass that its own extends, so that one `Meta<Money>` serves both.

### Derived rows

**`@derive(Read, Write, Codec)` writes `User.Read`, `User.Write` and `User.Codec`**, by the ordinary derivation, as `@derive(Eq)` writes `User.Eq`. It wrote `ReadUser`, `WriteUser` and `CodecUser` with a macro of its own, and that had three faults:

- `typesugar check` and the editor didn't know the names: `ReadUser` was TS2304 in its own file and TS2305 in another one, although the build worked. They know `User.Read` from the `@derive` tag.
- `summon<Read<User>>()` didn't find `ReadUser`, which had no `@impl` tag.
- A field of a type like `Money` was an error, "unsupported type", whatever instances were in scope.

**A field takes the instance that `summon` would find for its type**: a `Get` for a `Read`, a `Put` for a `Write`. A `Meta` is used where there is none. That second question goes when PEP-073's Wave 5 lets an instance count for each typeclass that its own extends, and a `Meta<Date>` then competes with sql's `Get<Date>`. Until then `summon<Read<User>>()` doesn't take a `User.Codec`, and the guide says to derive `Read` too.

**A literal, an enum or a brand uses the `Get` of its primitive**, as before. `summon<Get<"on" | "off">>()` finds none, and rightly: `Get.string` can give any string. A row is trusted to hold what its type says, so the derive makes that step itself, and writes it down: `Get.string as Get<"on" | "off">`.

**`@derive(Meta)` goes, without a deprecation.** It wrote what `@derive(Codec)` writes, under the name `UserMeta`, and a `Meta` is for one column, not for a row. `@derive(Meta)` is now the error for a typeclass that can't be derived.

### The second API goes

**The second typeclass API and the `Simple*` API are deleted, in one release and without a deprecation** (Dean, 2026-12-27). That is 26 exports:

| Exports                                                                                                                              | Write instead                                         |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `stringMeta`, `numberMeta`, `intMeta`, `bigintMeta`, `booleanMeta`, `dateMeta`, `dateOnlyMeta`, `uuidMeta`, `jsonMeta`, `bufferMeta` | `Meta.string`, `Meta.number` and so on                |
| `nullable`, `optional`, `arrayMeta`                                                                                                  | `Meta.nullable`, `Meta.optional`, `Meta.array`        |
| `makeGet`, `makePut`, `makeMeta`                                                                                                     | `Get.make`, `Put.make`, `Meta.make`                   |
| Types `LegacyGet`, `LegacyPut`, `LegacyMeta`, `LegacyRead`, `LegacyWrite`, `LegacySqlRow`, `LegacySqlTypeName`                       | The same names without `Legacy`                       |
| `SimpleConnectionIO`, `SimpleTransactor`, type `SimpleDbConnection`                                                                  | `ConnectionIO`, `Transactor`, a `Connection` instance |

No guide or README named any of them. The two copies had already drifted: `Meta.boolean` reads MySQL's `BIT(1)` and the string `"0"`, and `booleanMeta` didn't. `SimpleTransactor` had no transactions. Deprecating them until 0.7.0 would have kept the older instances findable for one more release.

## Plan

| Wave | What                                                                                                                                                                                  | Size | Waits for                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------- |
| 1    | The two typeclasses, the five driver entries, one program at a time on a connection, `DbConnection` deprecated. The instance is passed by hand: `Transactor.fromPool(pool, pgPool())` | M    | Nothing                                                        |
| 2    | `Queryable.toSql`, with entries for Kysely and Drizzle                                                                                                                                | S    | Wave 1                                                         |
| 3    | Instances are found by themselves: `Transactor.fromPool(pool)`, `ConnectionIO.fromQueryable(query)`                                                                                   | S    | PEP-076, Wave 1; #332 for Kysely; Wave 2 for `PGlite.create()` |
| 4    | Tags on `Get`, `Put` and `Meta`; a `Meta` is a `Get` and a `Put`; the second API goes                                                                                                 | S    | #332                                                           |
| 5    | `@derive(Read)` writes `User.Read`, which is found, and takes a field of any type with an instance; `@derive(Meta)` goes                                                              | M    | PEP-076, Waves 2 and 3                                         |

**Wave 3 needs the engine to see which parameters of a published function calls fill in.** A `.d.ts` keeps only `instance?: Connection<C>`, so the call would compile and the parameter be missing when it runs. PEP-076's Wave 1 adds a type that says it, `instance?: Implicit<Connection<C>>`, which a package built without the transformer, as sql is, writes in its source. After Wave 3, an instance can still be passed by hand, which is how a project without the transformer uses sql.

Each wave updates the guide, the README and the examples, and has a changeset.

## Risks

- **`mysql2` is checked without MySQL.** What could be wrong is how MySQL reads the statements and converts the values. The guide says so until someone has run it.
- **A program that waits for another on the same connection hangs.** It worked by accident before. Nothing can detect it in the browser, where PGlite runs, so the guide warns about it.
- **A new major version of a driver** changes types that an entry imports. The tests run the newest version only.

## Left out

- **Drivers without statements for transactions.** Cloudflare D1 has none, and Neon over HTTP takes a list of queries. They could run programs without `transact`, and are not worth an entry yet.
- **An isolation level per transaction**, and streaming of large results. Neither exists today.
- **`RETURNING` on MySQL**, which has none: `executeWithKeys` still fails there with MySQL's own error.
