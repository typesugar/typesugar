/** `pg` (node-postgres). @module */
import type { ClientBase, Pool, QueryResult } from "pg";
import type { Connection, ConnectionPool } from "../connection.js";
import { postgres } from "../dialect.js";
import { UNDONE } from "./undone.js";

const run: Connection<ClientBase>["run"] = async (client, sql, params) => {
  const result: QueryResult | QueryResult[] = await client.query(sql, [...params]);
  // Several statements in one text give a result each; the types don't say so.
  const last = Array.isArray(result) ? result[result.length - 1] : result;
  if (sql === "COMMIT" && last.command === "ROLLBACK") throw new Error(UNDONE);
  return { rows: last.rows, rowCount: last.rowCount ?? 0 };
};

/**
 * For a `Client`, a client that you have taken from the pool yourself, and a class that extends one.
 *
 * @impl
 */
export function pgClient<C extends ClientBase>(): Connection<C> {
  return { dialect: postgres, run };
}

/**
 * For a `Pool`, and a class that extends it.
 *
 * @impl
 */
export function pgPool<P extends Pool>(): ConnectionPool<P> {
  return {
    acquire: async (pool) => {
      const client = await pool.connect();
      // The pool doesn't listen while it is lent, and an `error` that nobody hears ends the process.
      let lost = false;
      const onError = () => void (lost = true);
      client.on("error", onError);
      return {
        connection: client,
        instance: pgClient(),
        release: (broken) => {
          client.release(broken || lost);
          client.off("error", onError);
        },
      };
    },
  };
}
