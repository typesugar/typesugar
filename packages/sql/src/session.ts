/**
 * One connection, taken for the length of one program: what `Transactor` runs it on.
 *
 * @module
 */
import type { LentConnection } from "./connection.js";
import type { DialectLike } from "./dialect.js";
import type { DbConnection } from "./db-connection.js";
import type { SqlRow } from "./row.js";

/** A savepoint in the open transaction. */
export interface Savepoint {
  /** Keep the work done since the savepoint. */
  release(): Promise<void>;
  /** Undo the work done since the savepoint. */
  rollback(): Promise<void>;
}

export interface Session {
  readonly dialect: DialectLike;
  query(sql: string, params: readonly unknown[]): Promise<SqlRow[]>;
  execute(sql: string, params: readonly unknown[]): Promise<number>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  // remove-in 0.7.0: the `?`, with DbConnection
  savepoint?(name: string): Promise<Savepoint>;
  /** The hand-written connection behind this session, if there is one. */
  // remove-in 0.7.0: with DbConnection
  readonly own?: DbConnection;
  /** Give the connection back. */
  release(): void | Promise<void>;
}

export function sessionOn(lent: LentConnection): Session {
  const { connection, instance } = lent;
  /** A transaction may still be open on the connection. */
  let broken = false;
  let failure: { readonly cause: unknown } | undefined;
  const run = async (sql: string, params: readonly unknown[]) => {
    try {
      return await instance.run(connection, sql, params);
    } catch (cause) {
      failure ??= { cause };
      throw cause;
    }
  };
  const command = async (sql: string) => void (await run(sql, []));
  /**
   * After an error, Postgres refuses every statement but COMMIT, which then rolls back and
   * reports success. Any other statement tells.
   */
  const checkStillOpen = async () => {
    if (!failure) return;
    const { cause } = failure;
    try {
      await instance.run(connection, "SELECT 1", []);
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      throw new Error(
        "A statement in this transaction failed (see `cause`), and the database now refuses " +
          `the rest: ${said}. To go on after such an error, put transact() around the statement`,
        { cause }
      );
    }
  };
  return {
    dialect: instance.dialect,
    query: async (sql, params) => (await run(sql, params)).rows,
    execute: async (sql, params) => (await run(sql, params)).rowCount,
    begin: async () => {
      failure = undefined;
      // A driver that throws at once has refused it, so a transaction that is open isn't ours.
      const begun = instance.run(connection, instance.begin ?? "BEGIN", []);
      try {
        await begun;
      } catch (error) {
        broken = true;
        throw error;
      }
    },
    async commit() {
      await checkStillOpen();
      await command("COMMIT");
    },
    rollback: async () => {
      try {
        await command("ROLLBACK");
      } catch (error) {
        broken = true;
        throw error;
      }
    },
    savepoint: async (name) => {
      await command(`SAVEPOINT ${name}`);
      const before = failure;
      failure = undefined;
      return {
        release: async () => {
          await checkStillOpen();
          await command(`RELEASE SAVEPOINT ${name}`);
          failure ??= before;
        },
        rollback: async () => {
          await command(`ROLLBACK TO SAVEPOINT ${name}`);
          await command(`RELEASE SAVEPOINT ${name}`);
          failure = before;
        },
      };
    },
    release: () => lent.release(broken),
  };
}
