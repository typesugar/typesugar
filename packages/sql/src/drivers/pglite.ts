/** PGlite, Postgres in the process (`@electric-sql/pglite`). @module */
import type { PGlite } from "@electric-sql/pglite";
import type { Connection } from "../connection.js";
import { postgres } from "../dialect.js";
import type { SqlRow } from "../row.js";

/** @impl */
export const pglite: Connection<PGlite> = {
  dialect: postgres,
  run: async (db, sql, params) => {
    const { rows, affectedRows } = await db.query<SqlRow>(sql, [...params]);
    // 0 for a SELECT, whose count is its rows.
    return { rows, rowCount: Math.max(rows.length, affectedRows ?? 0) };
  },
};
