/** `mysql2`, its promise API (`mysql2/promise`). @module */
import type { Connection as Client, Pool, ResultSetHeader } from "mysql2/promise";
import type { Connection, ConnectionPool } from "../connection.js";
import { mysql } from "../dialect.js";
import type { SqlRow } from "../row.js";

const run: Connection<Client>["run"] = async (client, sql, params) => {
  // For code whose types don't say that it is a pool, which may run each statement on another connection.
  if ("getConnection" in client) {
    throw new TypeError("This is a mysql2 pool: use Transactor.fromPool(pool, mysqlPool())");
  }
  // `execute` sends the values apart from the SQL. MySQL can't prepare every statement
  // (BEGIN is one), so those without values go through `query`.
  const [result, fields] =
    params.length > 0
      ? await client.execute(sql, params.map((p) => (p === undefined ? null : p)) as never)
      : await client.query(sql);
  // CALL, and several statements in one text, give a list of results, and of their fields.
  const several = Array.isArray(fields) && fields.some((f) => f === undefined || Array.isArray(f));
  const results = (several ? result : [result]) as (SqlRow[] | ResultSetHeader)[];
  const last = results[results.length - 1];
  if (Array.isArray(last)) return { rows: last, rowCount: last.length };
  // CALL ends with a header, after the rows that the procedure selected.
  const rows = results.filter((r) => Array.isArray(r)).pop() ?? [];
  return { rows, rowCount: last.affectedRows };
};

/** In mysql2's types, a pool has all that a connection has. */
type NotAPool = { getConnection?: never };

/**
 * For a connection of its own, and one that you have taken from the pool yourself.
 *
 * @impl
 */
export function mysqlConnection<C extends Client & NotAPool>(): Connection<C> {
  return { dialect: mysql, run };
}

/** @impl */
export function mysqlPool<P extends Pool>(): ConnectionPool<P> {
  return {
    acquire: async (pool) => {
      const client = await pool.getConnection();
      return {
        connection: client,
        instance: mysqlConnection(),
        release: (broken) => (broken ? client.destroy() : client.release()),
      };
    },
  };
}
