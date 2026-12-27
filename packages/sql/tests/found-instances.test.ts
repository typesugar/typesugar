/** Instances that a program doesn't name: the transformer passes them, from the entries it imports. */
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import * as drizzle from "drizzle-orm/better-sqlite3";
import * as columns from "drizzle-orm/sqlite-core";
import * as kysely from "kysely";
import { PGlite } from "@electric-sql/pglite";
import * as pgEntry from "../src/drivers/pg.js";
import * as mysqlEntry from "../src/drivers/mysql2.js";
import * as betterEntry from "../src/drivers/better-sqlite3.js";
import * as nodeEntry from "../src/drivers/node-sqlite.js";
import * as pgliteEntry from "../src/drivers/pglite.js";
import * as kyselyEntry from "../src/query-builders/kysely.js";
import * as drizzleEntry from "../src/query-builders/drizzle.js";
import { expand, expandAndRun } from "./expand-helper.js";

const modules = {
  "node:sqlite": process.getBuiltinModule("node:sqlite"),
  "better-sqlite3": Database,
  "@electric-sql/pglite": { PGlite },
  "drizzle-orm/better-sqlite3": drizzle,
  "drizzle-orm/sqlite-core": columns,
  kysely,
  "@typesugar/sql/pg": pgEntry,
  "@typesugar/sql/mysql2": mysqlEntry,
  "@typesugar/sql/better-sqlite3": betterEntry,
  "@typesugar/sql/node-sqlite": nodeEntry,
  "@typesugar/sql/pglite": pgliteEntry,
  "@typesugar/sql/kysely": kyselyEntry,
  "@typesugar/sql/drizzle": drizzleEntry,
};
const run = (code: string) => expandAndRun(code, { strict: true, modules });

describe("the instance for a driver's own client", () => {
  it.each([
    ["better-sqlite3", `import Database from "better-sqlite3";`, `new Database(":memory:")`],
    ["node-sqlite", `import { DatabaseSync } from "node:sqlite";`, `new DatabaseSync(":memory:")`],
    ["pglite", `import { PGlite } from "@electric-sql/pglite";`, `new PGlite()`],
  ])("comes from @typesugar/sql/%s, and the program runs", async (entry, driver, client) => {
    const { exports } = await run(`
      import { ConnectionIO, Transactor } from "@typesugar/sql";
      import "@typesugar/sql/${entry}";
      ${driver}
      const xa = Transactor.fromConnection(${client});
      export const rows = await xa.transact(ConnectionIO.raw("SELECT 1 AS one"));
    `);
    expect(exports.rows).toEqual([{ one: 1 }]);
  });

  it.each([
    ["pg", "fromPool", "new pg.Pool()", "pgPool"],
    ["pg", "fromConnection", "new pg.Client()", "pgClient"],
    ["pg", "fromConnection", "await new pg.Pool().connect()", "pgPoolClient"],
    ["mysql2", "fromPool", "mysql.createPool({})", "mysqlPool"],
    ["mysql2", "fromConnection", "await mysql.createConnection({})", "mysqlConnection"],
    [
      "mysql2",
      "fromConnection",
      "await mysql.createPool({}).getConnection()",
      "mysqlPoolConnection",
    ],
  ])("comes from @typesugar/sql/%s: Transactor.%s(%s)", (entry, method, client, instance) => {
    const { code, errors } = expand(
      `import pg from "pg";
       import mysql from "mysql2/promise";
       import { Transactor } from "@typesugar/sql";
       import "@typesugar/sql/${entry}";
       const client = ${client};
       export const xa = Transactor.${method}(client);`,
      { strict: true }
    );
    expect(errors).toEqual([]);
    expect(code).toMatch(new RegExp(`Transactor\\.${method}\\(client, ${instance}\\)`));
  });
});

describe("the instance for another library's query", () => {
  it("comes from @typesugar/sql/kysely, whatever the rows", async () => {
    const { exports } = await run(`
      import Database from "better-sqlite3";
      import { Kysely, SqliteDialect } from "kysely";
      import { ConnectionIO, Transactor } from "@typesugar/sql";
      import "@typesugar/sql/better-sqlite3";
      import "@typesugar/sql/kysely";
      const database = new Database(":memory:");
      database.exec("CREATE TABLE t (id INTEGER, name TEXT); INSERT INTO t VALUES (1, 'a'), (2, 'b')");
      const db = new Kysely<{ t: { id: number; name: string } }>({ dialect: new SqliteDialect({ database }) });
      const query = db.selectFrom("t").select("name").where("id", ">", 1).compile();
      export const rows = await Transactor.fromConnection(database).run(ConnectionIO.fromQueryable(query));
    `);
    expect(exports.rows).toEqual([{ name: "b" }]);
  });

  it("comes from @typesugar/sql/drizzle", async () => {
    const { exports } = await run(`
      import Database from "better-sqlite3";
      import { drizzle } from "drizzle-orm/better-sqlite3";
      import { integer, sqliteTable } from "drizzle-orm/sqlite-core";
      import { ConnectionIO, Transactor } from "@typesugar/sql";
      import "@typesugar/sql/better-sqlite3";
      import "@typesugar/sql/drizzle";
      const database = new Database(":memory:");
      database.exec("CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (7)");
      const t = sqliteTable("t", { id: integer() });
      const query = drizzle(database).select().from(t).toSQL();
      export const rows = await Transactor.fromConnection(database).run(ConnectionIO.fromQueryable(query));
    `);
    expect(exports.rows).toEqual([{ id: 7 }]);
  });
});

describe("where there is no instance", () => {
  const errorsOf = (body: string, imports = `import "@typesugar/sql/pg";`) =>
    expand(
      `import type { Client, Pool } from "pg";
       import type { Pool as MysqlPool } from "mysql2/promise";
       import { ConnectionIO, Transactor } from "@typesugar/sql";
       ${imports}
       ${body}`,
      { strict: true }
    ).errors;

  it.each([
    ["a pool as a connection", `(it: Pool) => Transactor.fromConnection(it)`],
    ["a connection as a pool", `(it: Client) => Transactor.fromPool(it)`],
    ["a class of one's own", `(it: { mine: true }) => Transactor.fromConnection(it)`],
    ["a query that nobody knows", `(it: { mine: true }) => ConnectionIO.fromQueryable(it)`],
  ])("reports %s", (_, value) => {
    expect(errorsOf(`export const f = ${value};`).join()).toMatch(/instance/);
  });

  it("reports a mysql2 pool as a connection, though its types allow it", () => {
    const f = `export const f = (it: MysqlPool) => Transactor.fromConnection(it);`;
    expect(errorsOf(f, `import "@typesugar/sql/mysql2";`).join()).toMatch(/instance/);
  });

  it("reports an entry that isn't imported", () => {
    const f = `export const f = (it: Pool) => Transactor.fromPool(it);`;
    expect(errorsOf(f, "").join()).toMatch(/instance/);
  });
});

describe("what is passed by hand", () => {
  const unchanged = (body: string) => {
    const { code, errors } = expand(
      `import { ConnectionIO, QueryableCompanion, Transactor } from "@typesugar/sql";
       import type { Connection, DbConnection, DbConnectionPool } from "@typesugar/sql";
       ${body}`,
      { strict: true }
    );
    expect(errors).toEqual([]);
    return code;
  };

  it("stays: an instance", () => {
    const code = unchanged(`
      import type { Client } from "pg";
      import { pgClient } from "@typesugar/sql/pg";
      export const xa = (it: Client) => Transactor.fromConnection(it, pgClient);`);
    expect(code).toContain("Transactor.fromConnection(it, pgClient)");
  });

  // remove-in 0.7.0: with DbConnection and `make`
  it("stays: the deprecated forms, with nothing filled in", () => {
    const code = unchanged(`
      export const a = (it: DbConnection) => Transactor.fromConnection(it);
      export const b = (it: DbConnection) => Transactor.fromConnection(it, { dialect: "mysql" });
      export const c = (it: DbConnectionPool) => Transactor.fromPool(it);
      const own = QueryableCompanion.make<string>(async () => 1);
      export const d = ConnectionIO.fromQueryable("q", own);`);
    expect(code).toContain("Transactor.fromConnection(it);");
    expect(code).toContain("Transactor.fromPool(it);");
    expect(code).toContain('ConnectionIO.fromQueryable("q", own)');
  });
});
