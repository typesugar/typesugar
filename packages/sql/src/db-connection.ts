/**
 * The hand-written adapter that `Connection` and `ConnectionPool` replace.
 *
 * remove-in 0.7.0: this file, and what connection-io.ts takes from it
 *
 * @module
 */
import type { DialectLike } from "./dialect.js";
import type { Savepoint, Session } from "./session.js";
import type { SqlRow } from "./row.js";

// remove-in 0.7.0: with this file
/**
 * A database connection, written by hand for a driver.
 *
 * @deprecated Pass the driver's own client and its instance:
 * `Transactor.fromConnection(client, pgClient)`, with `pgClient` from `@typesugar/sql/pg`.
 * For a driver without an entry here, write a `Connection` instance.
 */
export interface DbConnection {
  query(sql: string, params: readonly unknown[]): Promise<SqlRow[]>;
  execute(sql: string, params: readonly unknown[]): Promise<number>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /**
   * Set a savepoint in the open transaction (`SAVEPOINT name`). Optional: a
   * nested `transact()` uses it to undo only its own work when it fails.
   * Without it a nested `transact()` joins the outer transaction, which can then
   * no longer commit once the nested one has failed. `name` is a plain identifier.
   */
  savepoint?(name: string): Promise<Savepoint>;
}

// remove-in 0.7.0: with this file
/**
 * Options for a `Transactor` made from {@link DbConnection}s.
 *
 * @deprecated A `Connection` instance says its dialect.
 */
export interface TransactorOptions {
  /** Placeholder dialect for rendering queries (default Postgres `$n`). */
  readonly dialect?: DialectLike;
}

// remove-in 0.7.0: with this file
/**
 * A pool of {@link DbConnection}s.
 *
 * @deprecated Pass the driver's own pool and its instance: `Transactor.fromPool(pool, pgPool)`.
 */
export interface DbConnectionPool {
  connect(): Promise<DbConnection>;
  release(conn: DbConnection): Promise<void>;
}

/** Sessions on hand-written connections. `owned`: no other call uses the one acquired. */
export function dbConnectionSessions(
  acquire: () => Promise<DbConnection>,
  release: (conn: DbConnection) => Promise<void>,
  { dialect = "postgres" }: TransactorOptions = {},
  owned = true
): () => Promise<Session> {
  return async () => {
    const conn = await acquire();
    const { savepoint } = conn;
    return {
      dialect,
      query: (sql, params) => conn.query(sql, params),
      execute: (sql, params) => conn.execute(sql, params),
      begin: async () => {
        try {
          await conn.begin();
        } catch (error) {
          // The transaction may have opened before `begin` failed. On a shared
          // connection the open one is another call's.
          if (owned) await conn.rollback().catch(() => {});
          throw error;
        }
      },
      commit: () => conn.commit(),
      rollback: () => conn.rollback(),
      ...(savepoint && { savepoint: (name: string) => savepoint.call(conn, name) }),
      broken: false,
      own: conn,
      release: () => release(conn),
    };
  };
}
