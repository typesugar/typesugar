/** `better-sqlite3`. @module */
import type { Database } from "better-sqlite3";
import type { Connection } from "../connection.js";
import { sqlite } from "../dialect.js";
import type { SqlRow } from "../row.js";
import { sqliteValue } from "./sqlite-value.js";

/**
 * For a `Database`, and a class that extends it.
 *
 * @impl
 */
export function betterSqlite3<C extends Database>(): Connection<C> {
  return {
    dialect: sqlite,
    run: (db, sql, params) => {
      const statement = db.prepare(sql);
      const values = params.map(sqliteValue);
      if (!statement.reader) return { rows: [], rowCount: statement.run(...values).changes };
      const rows = statement.all(...values) as SqlRow[];
      return { rows, rowCount: rows.length };
    },
  };
}
