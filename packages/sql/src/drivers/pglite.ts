/** PGlite, Postgres in the process (`@electric-sql/pglite`). @module */
import type { PGlite } from "@electric-sql/pglite";
import type { Connection } from "../connection.js";
import { postgres } from "../dialect.js";
import { UNDONE } from "./undone.js";
import type { SqlRow } from "../row.js";

/**
 * For `new PGlite()`, for `PGlite.create()`, whose type also has the extensions, and for a class that
 * extends `PGlite`.
 *
 * @impl
 */
export function pglite<C extends PGlite>(): Connection<C> {
  return {
    dialect: postgres,
    run: async (db, sql, params) => {
      // Its results don't tell a COMMIT from the rollback that Postgres makes of it after an error.
      if (sql === "COMMIT") {
        await db.query("SELECT 1").catch((cause) => {
          throw new Error(UNDONE, { cause });
        });
      }
      const { rows, affectedRows } = await db.query<SqlRow>(sql, [...params]);
      // 0 for a SELECT, whose count is its rows.
      return { rows, rowCount: Math.max(rows.length, affectedRows ?? 0) };
    },
  };
}
