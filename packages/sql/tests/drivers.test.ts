/**
 * Every driver instance, through the driver itself. Postgres is PGlite, in the process and
 * behind a socket for `pg`; SQLite is real in both its drivers. MySQL has no server here:
 * `mysql2` talks its own protocol to a stand-in that runs the statements on SQLite.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import type { Connection as MysqlConnection } from "mysql2/promise";
import Database from "better-sqlite3";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import {
  ConnectionIO,
  Fragment,
  Get,
  Transactor,
  mysql,
  postgres,
  sql,
  sqlite,
  type SqlDialect,
  type SqlRow,
} from "../src/index.js";
import { pgClient, pgPool } from "../src/drivers/pg.js";
import { mysqlConnection, mysqlPool } from "../src/drivers/mysql2.js";
import { betterSqlite3 } from "../src/drivers/better-sqlite3.js";
import { nodeSqlite } from "../src/drivers/node-sqlite.js";
import { pglite } from "../src/drivers/pglite.js";
import { startStandIn } from "./mysql-stand-in.js";

const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

/** A driver under test: how to make a Transactor on it, and how to close everything. */
interface Driver {
  xa: Transactor;
  /** Runs a statement on the same connection, but not through a program. For Postgres. */
  client?: (text: string) => Promise<unknown>;
  /** Connections still lent by the pool, if there is one. */
  lent?: () => number;
  /** Connections the pool holds open. */
  open?: () => number;
  close(): Promise<void>;
}

/** One Postgres for all of `pg`'s classes; each has a connection while its tests run. */
let server: { config: pg.ClientConfig; close(): Promise<void> } | undefined;
afterAll(() => server?.close());
async function pgServer() {
  return (server ??= await startPgServer());
}

async function startPgServer() {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 4 });
  await socket.start();
  const [host, port] = socket.getServerConn().split(":");
  const config = { host, port: Number(port), user: "postgres", database: "postgres" };
  const close = async () => {
    await socket.stop();
    await db.close();
  };
  return { config, close };
}

interface Subject {
  dialect: SqlDialect;
  /** Set for a pool. It is made to hold one connection. */
  pool?: true;
  start(): Promise<Driver>;
}

const drivers: Record<string, Subject> = {
  "pg Pool": {
    dialect: postgres,
    pool: true,
    start: async () => {
      const { config } = await pgServer();
      const pool = new pg.Pool({ ...config, max: 1 });
      let client: pg.PoolClient;
      pool.on("connect", (connected) => (client = connected));
      return {
        xa: Transactor.fromPool(pool, pgPool()),
        client: (text) => client.query(text),
        lent: () => pool.totalCount - pool.idleCount,
        open: () => pool.totalCount,
        close: () => pool.end(),
      };
    },
  },
  "pg Client": {
    dialect: postgres,
    start: async () => {
      const { config } = await pgServer();
      const client = new pg.Client(config);
      await client.connect();
      return {
        xa: Transactor.fromConnection(client, pgClient()),
        client: (text) => client.query(text),
        close: () => client.end(),
      };
    },
  },
  "pg PoolClient": {
    dialect: postgres,
    start: async () => {
      const { config } = await pgServer();
      const pool = new pg.Pool({ ...config, max: 1 });
      const client = await pool.connect();
      return {
        xa: Transactor.fromConnection(client, pgClient()),
        client: (text) => client.query(text),
        close: async () => (client.release(), await pool.end()),
      };
    },
  },
  PGlite: {
    dialect: postgres,
    start: async () => {
      const db = await PGlite.create();
      return {
        xa: Transactor.fromConnection(db, pglite()),
        client: (text) => db.query(text),
        close: () => db.close(),
      };
    },
  },
  "better-sqlite3": {
    dialect: sqlite,
    start: async () => {
      const db = new Database(":memory:");
      return {
        xa: Transactor.fromConnection(db, betterSqlite3()),
        close: async () => void db.close(),
      };
    },
  },
  "node:sqlite": {
    dialect: sqlite,
    start: async () => {
      const db = new DatabaseSync(":memory:");
      return { xa: Transactor.fromConnection(db, nodeSqlite()), close: async () => db.close() };
    },
  },
  "mysql2 Pool, on the stand-in": {
    dialect: mysql,
    pool: true,
    start: async () => {
      const server = await startStandIn();
      const pool = server.mysql.createPool({ ...server.config, connectionLimit: 1 });
      return {
        xa: Transactor.fromPool(pool, mysqlPool()),
        open: () => server.connections(),
        close: async () => (await pool.end(), server.close()),
      };
    },
  },
  "mysql2 Connection, on the stand-in": {
    dialect: mysql,
    start: async () => {
      const server = await startStandIn();
      const connection = await server.mysql.createConnection(server.config);
      return {
        xa: Transactor.fromConnection(connection, mysqlConnection()),
        close: async () => (await connection.end(), server.close()),
      };
    },
  },
  "mysql2 PoolConnection, on the stand-in": {
    dialect: mysql,
    start: async () => {
      const server = await startStandIn();
      const pool = server.mysql.createPool({ ...server.config, connectionLimit: 1 });
      const connection = await pool.getConnection();
      return {
        xa: Transactor.fromConnection(connection, mysqlConnection()),
        close: async () => (connection.release(), await pool.end(), server.close()),
      };
    },
  },
};

const add = (id: number, name = `n${id}`) =>
  ConnectionIO.execute(sql`INSERT INTO t (id, name) VALUES (${id}, ${name})`.toUpdate());
const ids = ConnectionIO.queryMany(
  sql`SELECT id FROM t ORDER BY id`.toQuery<{ id: number }>().map((r) => Number(r.id))
);
const fail = ConnectionIO.delay((): number => {
  throw new Error("boom");
});

describe.each(Object.entries(drivers))("%s", (_, { dialect, pool, start }) => {
  let driver: Driver;
  beforeAll(async () => {
    driver = await start();
    await driver.xa.run(ConnectionIO.raw("DROP TABLE IF EXISTS t"));
    await driver.xa.run(ConnectionIO.raw("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)"));
  });
  afterAll(() => driver.close());
  beforeEach(async () => {
    await driver.xa.run(ConnectionIO.raw("DELETE FROM t"));
  });

  it("gives rows by column name, and the count of rows changed", async () => {
    const { xa } = driver;
    expect(await xa.run(add(1).zip(add(2)))).toEqual([1, 1]);
    const all = ConnectionIO.queryMany(sql`SELECT name FROM t WHERE id > ${0}`.toQuery());
    expect((await xa.run(all)).map((r) => ({ ...(r as object) }))).toEqual([
      { name: "n1" },
      { name: "n2" },
    ]);
    const update = sql`UPDATE t SET name = ${"x"} WHERE id IN (${1}, ${2}, ${3})`.toUpdate();
    expect(await xa.run(ConnectionIO.execute(update))).toBe(2);
    const none = sql`SELECT name FROM t WHERE id = ${9}`.toQuery();
    expect(await xa.run(ConnectionIO.query(none))).toBeNull();
  });

  it.each([
    [null, /^null$/],
    [undefined, /^null$/],
    [true, /^"?(true|1|1\.0)"?$/],
    [new Date("2026-01-02T12:00:00Z"), /2026-01-02/],
  ])("takes %o as a value", async (value, expected) => {
    const insert = sql`INSERT INTO t (id, name) VALUES (1, ${value})`.toUpdate();
    const read = ConnectionIO.query(sql`SELECT name FROM t`.toQuery<{ name: unknown }>());
    const row = await driver.xa.run(ConnectionIO.execute(insert).andThen(read));
    expect(JSON.stringify(row?.name)).toMatch(expected);
  });

  it("commits a transaction, and undoes a failed one", async () => {
    const { xa } = driver;
    await xa.transact(add(1).andThen(add(2)));
    await expect(xa.transact(add(3).andThen(fail))).rejects.toThrow("boom");
    expect(await xa.run(ids)).toEqual([1, 2]);
  });

  it("undoes only the nested part when that fails", async () => {
    const { xa } = driver;
    const nested = add(2).andThen(fail).transact().attempt();
    await xa.transact(add(1).andThen(nested).andThen(add(3)));
    expect(await xa.run(ids)).toEqual([1, 3]);
  });

  it("goes on after a statement that the database refuses", async () => {
    const { xa } = driver;
    await xa.run(add(1));
    await expect(xa.transact(add(2).andThen(add(1)))).rejects.toThrow();
    await xa.transact(add(3).andThen(add(1).transact().attempt()));
    expect(await xa.run(ids)).toEqual([1, 3]);
  });

  it("says whether the database kept a transaction with a refused statement", async () => {
    const { xa } = driver;
    const refused = ConnectionIO.raw("SELECT nope FROM t").attempt();
    const kept = await xa.transact(add(1).andThen(refused)).then(
      () => true,
      () => false
    );
    expect(kept).toBe(dialect !== postgres);
    expect(await xa.run(ids)).toEqual(kept ? [1] : []);
  });

  if (dialect === postgres)
    it("sees a failed statement that went past the program", async () => {
      const { xa, client } = driver;
      const behind = ConnectionIO.async(() => client!("SELECT nope FROM t").catch(() => {}));
      await expect(xa.transact(add(1).andThen(behind))).rejects.toThrow(/undone/);
      expect(await xa.run(ids)).toEqual([]);
    });

  // The stand-in for MySQL has only text.
  if (dialect !== mysql)
    it("keeps bytes", async () => {
      const column = dialect === postgres ? "BYTEA" : "BLOB";
      await driver.xa.run(ConnectionIO.raw(`CREATE TABLE IF NOT EXISTS b (v ${column})`));
      const bytes = Buffer.from([0, 1, 255]);
      await driver.xa.run(
        ConnectionIO.execute(sql`INSERT INTO b (v) VALUES (${bytes})`.toUpdate() as never)
      );
      const [row] = (await driver.xa.run(ConnectionIO.raw("SELECT v FROM b"))) as SqlRow[];
      const read = Get.buffer.get(row.v);
      expect(Buffer.isBuffer(read) && read.equals(bytes)).toBe(true);
    });

  it("keeps programs that run at once apart", async () => {
    const { xa } = driver;
    const done = await Promise.allSettled([
      xa.transact(add(1).andThen(add(2)).andThen(fail)),
      xa.run(add(3)),
      xa.transact(add(4).andThen(add(5))),
    ]);
    expect(done.map((d) => d.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(await xa.run(ids)).toEqual([3, 4, 5]);
  });

  if (pool)
    it("gives each connection back", async () => {
      const { xa, open, lent } = driver;
      await xa.run(add(1));
      await expect(xa.transact(add(2).andThen(fail))).rejects.toThrow("boom");
      // The pool holds one connection, so a second one lent would wait forever.
      expect(await xa.run(ids)).toEqual([1]);
      expect(open?.()).toBe(1);
      if (lent) expect(lent()).toBe(0);
    });

  if (pool && dialect === mysql)
    it("closes one whose rollback failed", async () => {
      const { xa, open } = driver;
      // The program ends the transaction itself, so the Transactor's ROLLBACK is refused.
      const program = add(1).andThen(ConnectionIO.raw("COMMIT")).andThen(fail);
      await expect(xa.transact(program)).rejects.toThrow("boom");
      await expect.poll(() => open?.()).toBe(0);
      expect(await xa.run(ids)).toEqual([1]);
    });
});

describe("a pg pool", () => {
  let pool: pg.Pool;
  let client: pg.PoolClient;
  let xa: Transactor;
  beforeEach(async () => {
    const { config } = await pgServer();
    pool = new pg.Pool({ ...config, max: 1 });
    pool.on("connect", (connected) => (client = connected));
    xa = Transactor.fromPool(pool, pgPool());
  });
  afterEach(() => pool.end());

  it("closes a client whose rollback failed", async () => {
    const refuse = ConnectionIO.delay(
      () => void vi.spyOn(client, "query").mockRejectedValue(new Error("refused") as never)
    );
    await expect(xa.transact(refuse.andThen(fail))).rejects.toThrow("boom");
    expect(pool.totalCount).toBe(0);
  });

  it("survives the loss of a client while a program has it", async () => {
    pool.on("error", () => {});
    // An error event with no listener would throw here.
    const lose = ConnectionIO.async(async () => client.emit("error", new Error("lost") as never));
    await xa.run(lose);
    expect(pool.totalCount).toBe(0);
    expect(await xa.run(ConnectionIO.raw("SELECT 1 AS one"))).toEqual([{ one: 1 }]);
    expect(await pool.connect().then((c) => (c.release(), c.listenerCount("error")))).toBe(1);
  });
});

describe.each([
  ["better-sqlite3", () => Transactor.fromConnection(new Database(":memory:"), betterSqlite3())],
  ["node:sqlite", () => Transactor.fromConnection(new DatabaseSync(":memory:"), nodeSqlite())],
])("%s's own rules", (_, open) => {
  const run = (xa: Transactor, text: string) => xa.run(ConnectionIO.raw(text));

  it("refuses a second statement, and not a comment", async () => {
    const xa = open();
    await run(xa, "CREATE TABLE t (id) ; -- the table; of ids\n /* ; */ ");
    await expect(run(xa, "INSERT INTO t VALUES (1); INSERT INTO t VALUES (2)")).rejects.toThrow(
      /one statement|more than one/
    );
    expect(await run(xa, "SELECT id FROM t")).toEqual([]);
  });

  it("answers at once for a long comment before a second statement", async () => {
    const xa = open();
    for (const comment of ["-- " + "-".repeat(20_000) + "\n", "/* a */ ".repeat(20_000)]) {
      await expect(run(xa, `SELECT 1; ${comment} SELECT 2`)).rejects.toThrow(/statement/);
    }
    expect(await run(xa, "SELECT 1 AS n; /* not closed")).toEqual([{ n: 1 }]);
  }, 2000);

  it("says so when there is no statement", async () => {
    await expect(run(open(), " -- nothing")).rejects.toThrow(/no statements/);
  });

  it("counts only the rows that this statement changed", async () => {
    const xa = open();
    const count = (text: string) => xa.run(ConnectionIO.execute(Fragment.raw(text).toUpdate()));
    expect(await count("CREATE TABLE t (id)")).toBe(0);
    expect(await count("INSERT INTO t VALUES (1), (2), (3)")).toBe(3);
    expect(await count("CREATE TABLE u (id)")).toBe(0);
    expect(await count("UPDATE t SET id = 1 WHERE id = 9")).toBe(0);
    expect(await count("PRAGMA foreign_keys = ON")).toBe(0);
  });

  it.each([[[]], [["a"]], [{}], [{ a: 1 }], [() => 1]])("refuses %o as a value", async (value) => {
    const xa = open();
    await run(xa, "CREATE TABLE t (id, v)");
    const insert = sql`INSERT INTO t (id, v) VALUES (${value as never}, ${7})`.toUpdate();
    await expect(xa.run(ConnectionIO.execute(insert))).rejects.toThrow(/Put\.json/);
  });
});

describe("mysql2's own shapes", () => {
  it("refuses a pool whose type says that it is a connection", async () => {
    const server = await startStandIn();
    const pool: MysqlConnection = server.mysql.createPool(server.config);
    const xa = Transactor.fromConnection(pool, mysqlConnection());
    await expect(xa.run(ConnectionIO.raw("SELECT 1"))).rejects.toThrow(/fromPool/);
    await pool.end();
    await server.close();
  });

  const header = (affectedRows: number) => ({ affectedRows, fieldCount: 0 });
  it.each([
    ["CALL p()", [[{ a: 1 }], header(0)], [[{}], undefined], [{ a: 1 }], 0],
    ["two updates", [header(5), header(4)], [undefined, undefined], [], 4],
    ["two selects", [[{ a: 1 }], [{ b: 2 }]], [[{}], [{}]], [{ b: 2 }], 1],
    ["no rows", [], [{}], [], 0],
  ])("reads the last of several results: %s", async (_, result, fields, rows, rowCount) => {
    const client = { query: async () => [result, fields] };
    expect(await mysqlConnection().run(client as never, "x", [])).toEqual({ rows, rowCount });
  });
});
