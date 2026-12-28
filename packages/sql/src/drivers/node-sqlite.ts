/** Node's own SQLite, `node:sqlite`. Needs Node 22.16 or later. @module */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Connection } from "../connection.js";
import { sqlite } from "../dialect.js";
import type { SqlRow } from "../row.js";
import { sqliteValue } from "./sqlite-value.js";

// Each part starts and ends in one way only, so that no text takes long.
const NO_STATEMENT = /^(?:[\s;]|--[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*(?:\*\/|$))*$/;

/**
 * For a `DatabaseSync`, and a class that extends it.
 *
 * @impl
 */
export function nodeSqlite<C extends DatabaseSync>(): Connection<C> {
  return {
    dialect: sqlite,
    run: (db, sql, params) => {
      if (NO_STATEMENT.test(sql)) throw new Error("The SQL text contains no statements");
      const statement = db.prepare(sql);
      // `prepare` reads one statement and says nothing about the rest.
      if (!NO_STATEMENT.test(sql.slice(statement.sourceSQL.length))) {
        throw new Error(
          "node:sqlite runs one statement at a time, and this text has more than one"
        );
      }
      const values = params.map(sqliteValue) as SQLInputValue[];
      if (statement.columns().length === 0) {
        // `changes` is the last write's count, also after a statement that writes nothing.
        const total = () => db.prepare("SELECT total_changes() AS n").get()?.n;
        const before = total();
        const { changes } = statement.run(...values);
        return { rows: [], rowCount: total() === before ? 0 : Number(changes) };
      }
      const rows = statement.all(...values) as SqlRow[];
      return { rows, rowCount: rows.length };
    },
  };
}
