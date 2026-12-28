/**
 * Connection<C> and ConnectionPool<P>: how a program reaches a database driver.
 *
 * An instance of one of them is all that `Transactor` needs to run programs on a
 * driver's own client or pool:
 *
 * ```typescript
 * import pg from "pg";
 * import { Transactor } from "@typesugar/sql";
 * import "@typesugar/sql/pg";
 *
 * const xa = Transactor.fromPool(new pg.Pool());
 * ```
 *
 * The transformer passes the instance. Without the transformer, pass it as the second
 * argument: `pgPool()`.
 *
 * The instances live in one entry per driver (`@typesugar/sql/pg`, `/mysql2`,
 * `/better-sqlite3`, `/node-sqlite`, `/pglite`), so that this one needs no driver.
 *
 * @module
 */
import type { SqlDialect } from "./dialect.js";
import type { SqlRow } from "./row.js";

/** What one statement gave back. */
export interface StatementResult {
  /** The rows, each an object by column name; empty for a statement that returns none. */
  readonly rows: SqlRow[];
  /** The rows changed, or returned by a statement that changes none. */
  readonly rowCount: number;
}

/**
 * Typeclass: `C` is one connection to a database.
 *
 * Transactions need nothing from an instance. `Transactor` runs `BEGIN`, `COMMIT`,
 * `ROLLBACK` and `SAVEPOINT` through {@link run}, so it must accept them, and `SELECT 1` to
 * ask whether an error has ended the transaction.
 */
export interface Connection<C> {
  /** The SQL that the database reads: its placeholders and quotes. */
  readonly dialect: SqlDialect;
  /** The statement that opens a transaction, `BEGIN` if left out. */
  readonly begin?: string;
  /**
   * Run one statement. `params` are the values for its placeholders, in order, and an
   * instance converts those that the driver doesn't take. A synchronous driver returns
   * the result itself, and one that waits returns a promise. If `sql` holds several
   * statements, run them all or fail. A COMMIT must fail if the database rolled back
   * instead, where the driver can tell.
   */
  run(
    connection: C,
    sql: string,
    params: readonly unknown[]
  ): StatementResult | Promise<StatementResult>;
}

/** A connection that a pool has lent for one program. */
export interface LentConnection<C = unknown> {
  readonly connection: C;
  readonly instance: Connection<C>;
  /**
   * Give it back. `broken` says that a transaction may still be open on it, so it must
   * be closed, not lent again.
   */
  release(broken: boolean): void | Promise<void>;
}

/** Typeclass: `P` is a pool that lends connections. */
export interface ConnectionPool<P> {
  /** Lend a connection that nobody else uses until it is released. */
  // A property, so that an instance for a pool isn't taken for the connections in it.
  readonly acquire: (pool: P) => Promise<LentConnection>;
}

interface Shared {
  /** The last turn taken on each connection; settled when that program is done. */
  readonly turns: WeakMap<object, Promise<void>>;
  /** Connections on which a program may have left its transaction open. */
  readonly unsettled: WeakSet<object>;
}

/** One for the process, because an app can load both the ESM and the CommonJS build. */
function shared(): Shared {
  const global = globalThis as { [key: symbol]: Shared | undefined };
  return (global[Symbol.for("@typesugar/sql connections")] ??= {
    turns: new WeakMap(),
    unsettled: new WeakSet(),
  });
}

/**
 * Wait until no program uses `connection`, and hold it until the function returned is
 * called. Two programs on one connection would otherwise share a transaction: one that
 * fails would undo what the other wrote.
 */
async function takeTurn(connection: object): Promise<() => void> {
  const { turns } = shared();
  const before = turns.get(connection);
  let done!: () => void;
  turns.set(connection, new Promise<void>((resolve) => (done = resolve)));
  await before;
  return done;
}

/** End a transaction that an earlier program may have left open, or fail. */
async function settle<C>(connection: C, instance: Connection<C>): Promise<void> {
  const run = async (sql: string) => void (await instance.run(connection, sql, []));
  try {
    try {
      await run("ROLLBACK");
    } catch (error) {
      // If nothing is open, a BEGIN works now. Elsewhere it might commit what is open.
      if (!instance.dialect.idleRollbackFails) throw error;
      await run(instance.begin ?? "BEGIN");
      await run("ROLLBACK");
    }
  } catch (cause) {
    throw new Error(
      "An earlier program's transaction may still be open on this connection, and it can't be " +
        "rolled back, so no other program runs on it",
      { cause }
    );
  }
}

/** Lend `connection` itself, to one program at a time. */
export async function lendInTurn<C>(
  connection: C,
  instance: Connection<C>
): Promise<LentConnection> {
  const key = connection as object;
  const done = await takeTurn(key);
  const { unsettled } = shared();
  try {
    if (unsettled.has(key)) await settle(connection, instance);
    unsettled.delete(key);
  } catch (error) {
    done();
    throw error;
  }
  return {
    connection,
    instance: instance as Connection<unknown>,
    release: (broken) => {
      if (broken) unsettled.add(key);
      done();
    },
  };
}
