/** `pg` (node-postgres). @module */
import type { Client, ClientBase, Pool, PoolClient, QueryResult } from "pg";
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

/** @impl */
export const pgClient: Connection<Client> = { dialect: postgres, run };

/**
 * For a client that you have taken from the pool yourself.
 *
 * @impl
 */
export const pgPoolClient: Connection<PoolClient> = { dialect: postgres, run };

/** @impl */
export const pgPool: ConnectionPool<Pool> = {
  acquire: async (pool) => {
    const connection = await pool.connect();
    // The pool doesn't listen while it is lent, and an `error` that nobody hears ends the process.
    let lost = false;
    const onError = () => void (lost = true);
    connection.on("error", onError);
    return {
      connection,
      instance: pgPoolClient,
      release: (broken) => {
        connection.release(broken || lost);
        connection.off("error", onError);
      },
    };
  },
};
