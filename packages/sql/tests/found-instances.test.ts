/** Instances that a program doesn't name: the transformer passes them, from the entries it imports. */
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import * as drizzle from "drizzle-orm/better-sqlite3";
import * as columns from "drizzle-orm/sqlite-core";
import * as kysely from "kysely";
import { PGlite } from "@electric-sql/pglite";
import * as betterEntry from "../src/drivers/better-sqlite3.js";
import * as nodeEntry from "../src/drivers/node-sqlite.js";
import * as pgliteEntry from "../src/drivers/pglite.js";
import * as kyselyEntry from "../src/query-builders/kysely.js";
import * as drizzleEntry from "../src/query-builders/drizzle.js";
import { expand, expandAndRun, typecheck } from "./expand-helper.js";

const modules = {
  "node:sqlite": process.getBuiltinModule("node:sqlite"),
  "better-sqlite3": Database,
  "@electric-sql/pglite": { PGlite },
  "drizzle-orm/better-sqlite3": drizzle,
  "drizzle-orm/sqlite-core": columns,
  kysely,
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
    // Its type is `PGlite & {…}`, with the extensions.
    ["pglite", `import { PGlite } from "@electric-sql/pglite";`, `await PGlite.create()`],
    [
      "better-sqlite3",
      `import Database from "better-sqlite3";\nclass Db extends Database { mine = 1; }`,
      `new Db(":memory:")`,
    ],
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
    ["pg", "fromConnection", "await new pg.Pool().connect()", "pgClient"],
    ["pg", "fromPool", "new MyPool()", "pgPool"],
    ["pg", "fromConnection", "new MyClient()", "pgClient"],
    ["pg", "fromConnection", "new pg.Client() as pg.ClientBase", "pgClient"],
    ["pg", "fromConnection", "new pg.Client() as pg.Client | pg.PoolClient", "pgClient"],
    ["mysql2", "fromPool", "mysql.createPool({})", "mysqlPool"],
    ["mysql2", "fromConnection", "await mysql.createConnection({})", "mysqlConnection"],
    ["mysql2", "fromConnection", "await mysql.createPool({}).getConnection()", "mysqlConnection"],
    [
      "mysql2",
      "fromConnection",
      "(await mysql.createConnection({})) as mysql.Connection | mysql.PoolConnection",
      "mysqlConnection",
    ],
  ])("comes from @typesugar/sql/%s: Transactor.%s(%s)", (entry, method, client, instance) => {
    const { code, errors } = expand(
      `import pg from "pg";
       import mysql from "mysql2/promise";
       import { Transactor } from "@typesugar/sql";
       import "@typesugar/sql/${entry}";
       class MyClient extends pg.Client { mine = 1; }
       class MyPool extends pg.Pool { mine = 1; }
       const client = ${client};
       export const xa = Transactor.${method}(client);`,
      { strict: true }
    );
    expect(errors).toEqual([]);
    expect(code).toContain(`Transactor.${method}(client, (${instance}_2 ??= ${instance}()));`);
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
  it.each([
    ["a pool as a connection", "fromConnection", "Pool", "pg", "Connection<Pool>"],
    ["a connection as a pool", "fromPool", "Client", "pg", "ConnectionPool<Client>"],
    // Its types allow it: a mysql2 pool has all that a connection has.
    ["a mysql2 pool as one", "fromConnection", "MysqlPool", "mysql2", "Connection<Pool>"],
    ["a class of one's own", "fromConnection", "Own", "pg", "Connection<Own>"],
    ["a client of type any", "fromConnection", "any", "pg", "Connection<any>"],
    ["a pool of type any", "fromPool", "any", "pg", "ConnectionPool<any>"],
    ["an entry that isn't imported", "fromPool", "Pool", "mysql2", "ConnectionPool<Pool>"],
    ["a query that nobody knows", "fromQueryable", "Own", "kysely", "Queryable<Own>"],
  ])("reports %s", (_, method, type, entry, missing) => {
    const from = method === "fromQueryable" ? "ConnectionIO" : "Transactor";
    const { errors } = expand(
      `import type { Client, Pool } from "pg";
       import type { Pool as MysqlPool } from "mysql2/promise";
       import { ConnectionIO, Transactor } from "@typesugar/sql";
       import "@typesugar/sql/${entry}";
       interface Own { mine: true }
       export const f = (it: ${type}) => ${from}.${method}(it);`,
      { strict: true }
    );
    expect(errors).toEqual([expect.stringContaining(`No instance found for \`${missing}\``)]);
  });
});

describe("the instances for a column's type", () => {
  it.each(["Get", "Put", "Meta"])("are found: %s", (typeclass) => {
    const types = ["string", "number", "bigint", "boolean", "Date", "Buffer"];
    const { code, errors } = expand(
      `import { summon } from "typesugar";
       import { ${typeclass} } from "@typesugar/sql";
       export const all = [${types.map((type) => `summon<${typeclass}<${type}>>()`).join(", ")}];`,
      { strict: true }
    );
    expect(errors).toEqual([]);
    const instances = types.map((type) => `${typeclass}.${type.toLowerCase()}`);
    expect(code).toContain(`[${instances.join(", ")}]`);
  });

  it("come after one of the file's own", () => {
    const { code, errors } = expand(
      `import { summon } from "typesugar";
       import { Get } from "@typesugar/sql";
       /** @impl */
       const trimmed: Get<string> = Get.map(Get.string, (text) => text.trim());
       export const found = summon<Get<string>>();`,
      { strict: true }
    );
    expect(errors).toEqual([]);
    expect(code).toContain("found = trimmed");
  });

  it("are found for no value: Read<void> and Write<void>", () => {
    const { code, errors } = expand(
      `import { summon } from "typesugar";
       import { Read, Write } from "@typesugar/sql";
       export const all = [summon<Read<void>>(), summon<Write<void>>()];`,
      { strict: true }
    );
    expect(errors).toEqual([]);
    expect(code).toContain("[Read.unit, Write.unit]");
  });

  it("are found for a Buffer value where the call says `Buffer`, not its type", () => {
    const bound = (call: string) =>
      expand(
        `import { implicit } from "typesugar";
         import { Put } from "@typesugar/sql";
         const bind = <A,>(a: A, put: Put<A> = implicit()) => put.put(a);
         export const bytes = ${call};`,
        { strict: true }
      );
    const said = bound(`bind<Buffer>(Buffer.from("a"))`);
    expect(said.errors).toEqual([]);
    expect(said.code).toContain(`bind<Buffer>(Buffer.from("a"), Put.buffer)`);
    // `Buffer.from` gives a `Buffer<ArrayBuffer>`.
    expect(bound(`bind(Buffer.from("a"))`).errors.join()).toContain("Put<Buffer<ArrayBuffer>>");
  });

  it("a Meta is a Get and a Put, and a Codec a Read and a Write", () => {
    expect(
      typecheck(`
        import type { Codec, Get, Meta, Put, Read, Write } from "../src/index.js";
        export const column = (m: Meta<Date>): [Get<Date>, Put<Date>] => [m, m];
        export const row = (c: Codec<Date>): [Read<Date>, Write<Date>] => [c, c];
      `)
    ).toEqual([]);
  });
});

describe("what is passed by hand", () => {
  it("doesn't compile for a mysql2 pool as a connection", () => {
    const errors = (client: string) =>
      typecheck(`
        import type { Connection, Pool, PoolConnection } from "mysql2/promise";
        import { Transactor } from "../src/index.js";
        import { mysqlConnection } from "../src/drivers/mysql2.js";
        export const xa = (it: ${client}) => Transactor.fromConnection(it, mysqlConnection());
      `);
    expect(errors("Connection")).toEqual([]);
    expect(errors("PoolConnection")).toEqual([]);
    expect(errors("Pool")).toEqual([expect.stringContaining("NotAPool")]);
  });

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
      export const xa = (it: Client) => Transactor.fromConnection(it, pgClient());`);
    expect(code).toContain("Transactor.fromConnection(it, pgClient())");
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

  // remove-in 0.7.0: with DbConnection
  it.each([
    ["an object", "adapter"],
    ["a class without a savepoint", "new Adapter()"],
    ["a class whose rows are any[], as pg's are", "new AnyRows()"],
    ["a class that says it is one", "new Declared()"],
  ])("stays: an adapter that is %s", (_, adapter) => {
    const code = unchanged(`
      class Adapter {
        readonly log: string[] = [];
        async query(sql: string, params: readonly unknown[]): Promise<Record<string, unknown>[]> { return []; }
        async execute(sql: string, params: readonly unknown[]) { return 0; }
        async begin() {}
        async commit() {}
        async rollback() {}
      }
      class AnyRows extends Adapter {
        async query(sql: string, params: readonly unknown[]): Promise<any[]> { return []; }
      }
      class Declared extends Adapter implements DbConnection {}
      const { query, execute, begin, commit, rollback } = new AnyRows();
      const adapter = { query, execute, begin, commit, rollback };
      const it = ${adapter};
      const pool = { connect: async () => it, release: async () => {} };
      class Pool {
        async connect() { return it; }
        async release(connection: DbConnection) {}
      }
      export const all = [
        Transactor.fromConnection(it),
        Transactor.fromConnection(it, { dialect: "mysql" }),
        Transactor.fromPool(pool),
        Transactor.fromPool(new Pool()),
        Transactor.fromPool({ connect: async () => it, release: async (lent) => lent.commit() }),
      ];`);
    expect(code).toContain("Transactor.fromConnection(it),");
    expect(code).toContain("Transactor.fromPool(pool),");
    expect(code).toContain("Transactor.fromPool(new Pool()),");
  });

  // remove-in 0.7.0: with DbConnection
  it.each([
    ["a driver without types", "() => pool.getConnection()"],
    [
      "a driver with callbacks",
      "() => new Promise((ok, no) => pool.getConnection((e: unknown, c: any) => (e ? no(e) : ok(c))))",
    ],
  ])("stays: a pool written for %s", (_, connect) => {
    const code = unchanged(`
      declare const pool: any;
      export const xa = Transactor.fromPool({
        connect: ${connect},
        release: async (lent) => pool.releaseConnection(lent),
      });`);
    expect(code).toContain("pool.releaseConnection(lent)");
  });
});
