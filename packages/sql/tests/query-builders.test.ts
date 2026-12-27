/** Queries that Kysely and Drizzle build, run by a Transactor on real databases. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { PGlite } from "@electric-sql/pglite";
import { Kysely, PostgresDialect, SqliteDialect } from "kysely";
import { eq, gt, sql as drizzleSql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/pglite";
import { drizzle as drizzleLite } from "drizzle-orm/better-sqlite3";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { integer as int, sqliteTable, text as txt } from "drizzle-orm/sqlite-core";
import {
  ConnectionIO,
  QueryableCompanion,
  Transactor,
  sql,
  type Queryable,
  type SqlRow,
} from "../src/index.js";
import { betterSqlite3 } from "../src/drivers/better-sqlite3.js";
import { pglite } from "../src/drivers/pglite.js";
import { kyselyQuery } from "../src/query-builders/kysely.js";
import { drizzleQuery } from "../src/query-builders/drizzle.js";

interface Tables {
  users: { id: number; full_name: string };
}
const lite = new Database(":memory:");
const pg = await PGlite.create();
afterAll(async () => {
  lite.close();
  await pg.close();
});

const onPg = pgTable("users", { id: integer().primaryKey(), fullName: text("full_name") });
const onLite = sqliteTable("users", { id: int().primaryKey(), fullName: txt("full_name") });
const pgDb = drizzlePg(pg);
const liteDb = drizzleLite(lite);

/** The same three statements from each library, for each database. */
const builders = {
  "Kysely on PGlite": kysely(
    new Kysely<Tables>({ dialect: new PostgresDialect({ pool: {} as never }) }),
    Transactor.fromConnection(pg, pglite)
  ),
  "Kysely on better-sqlite3": kysely(
    new Kysely<Tables>({ dialect: new SqliteDialect({ database: {} as never }) }),
    Transactor.fromConnection(lite, betterSqlite3)
  ),
  "Drizzle on PGlite": {
    xa: Transactor.fromConnection(pg, pglite),
    add: (id: number, fullName: string) =>
      ConnectionIO.fromQueryable(pgDb.insert(onPg).values({ id, fullName }).toSQL(), drizzleQuery),
    above: (id: number) =>
      ConnectionIO.fromQueryable(
        pgDb.select().from(onPg).where(gt(onPg.id, id)).toSQL(),
        drizzleQuery
      ),
    remove: (id: number) =>
      ConnectionIO.fromQueryable(
        pgDb.delete(onPg).where(eq(onPg.id, id)).returning().toSQL(),
        drizzleQuery
      ),
  },
  "Drizzle on better-sqlite3": {
    xa: Transactor.fromConnection(lite, betterSqlite3),
    add: (id: number, fullName: string) =>
      ConnectionIO.fromQueryable(
        liteDb.insert(onLite).values({ id, fullName }).toSQL(),
        drizzleQuery
      ),
    above: (id: number) =>
      ConnectionIO.fromQueryable(
        liteDb.select().from(onLite).where(gt(onLite.id, id)).toSQL(),
        drizzleQuery
      ),
    remove: (id: number) =>
      ConnectionIO.fromQueryable(
        liteDb.delete(onLite).where(eq(onLite.id, id)).returning().toSQL(),
        drizzleQuery
      ),
  },
};

function kysely(db: Kysely<Tables>, xa: Transactor) {
  return {
    xa,
    add: (id: number, full_name: string) =>
      ConnectionIO.fromQueryable(
        db.insertInto("users").values({ id, full_name }).compile(),
        kyselyQuery()
      ),
    above: (id: number) =>
      ConnectionIO.fromQueryable(
        db.selectFrom("users").selectAll().where("id", ">", id).compile(),
        kyselyQuery()
      ),
    remove: (id: number) =>
      ConnectionIO.fromQueryable(
        db.deleteFrom("users").where("id", "=", id).returningAll().compile(),
        kyselyQuery()
      ),
  };
}

describe.each(Object.entries(builders))("%s", (_, { xa, add, above, remove }) => {
  beforeEach(async () => {
    await xa.run(ConnectionIO.raw("DROP TABLE IF EXISTS users"));
    await xa.run(ConnectionIO.raw("CREATE TABLE users (id INTEGER PRIMARY KEY, full_name TEXT)"));
  });

  it("gives rows by column name, and none for a statement that returns none", async () => {
    expect(await xa.run(add(1, "Ann"))).toEqual([]);
    await xa.run(add(2, "Bo"));
    const rows: SqlRow[] = await xa.run(above(1));
    expect(rows).toEqual([{ id: 2, full_name: "Bo" }]);
    expect(await xa.run(remove(1))).toEqual([{ id: 1, full_name: "Ann" }]);
  });

  it("is part of the program's transaction, beside sql`…`", async () => {
    const byHand = ConnectionIO.execute(
      sql`INSERT INTO users (id, full_name) VALUES (${3}, ${"Cy"})`.toUpdate()
    );
    await xa.transact(add(1, "Ann").andThen(byHand));
    await expect(xa.transact(add(2, "Bo").andThen(add(1, "again")))).rejects.toThrow();
    expect((await xa.run(above(0))).map((r) => r.id)).toEqual([1, 3]);
  });
});

describe("an instance of one's own", () => {
  it("is a function to SQL", async () => {
    const table: Queryable<{ table: string }> = {
      toSql: ({ table }) => ({ sql: `SELECT count(*) AS n FROM ${table}`, params: [] }),
    };
    const xa = Transactor.fromConnection(lite, betterSqlite3);
    const program = ConnectionIO.fromQueryable({ table: "sqlite_master" }, table);
    expect((await xa.run(program.map((rows) => rows[0].n))) as number).toBeGreaterThan(0);
  });
});

it("refuses a Drizzle placeholder without a value, rather than send the placeholder", async () => {
  const query = liteDb
    .select()
    .from(onLite)
    .where(eq(onLite.id, drizzleSql.placeholder("id")));
  const insert = pgDb.insert(onPg).values({ id: 9, fullName: drizzleSql.placeholder("name") });
  const onLiteXa = Transactor.fromConnection(lite, betterSqlite3);
  const onPgXa = Transactor.fromConnection(pg, pglite);
  await expect(
    onLiteXa.run(ConnectionIO.fromQueryable(query.toSQL(), drizzleQuery))
  ).rejects.toThrow('No value for placeholder "id"');
  await expect(
    onPgXa.run(ConnectionIO.fromQueryable(insert.toSQL(), drizzleQuery))
  ).rejects.toThrow('No value for placeholder "name"');
  // Drizzle looks the name up with `in`, which an object literal's prototype would answer.
  const inherited = pgDb
    .insert(onPg)
    .values({ id: 9, fullName: drizzleSql.placeholder("constructor") });
  await expect(
    onPgXa.run(ConnectionIO.fromQueryable(inherited.toSQL(), drizzleQuery))
  ).rejects.toThrow('No value for placeholder "constructor"');
});

// remove-in 0.7.0: with `make`
it("calls a deprecated instance's `execute` as its method", async () => {
  const logged: string[] = [];
  const own = Object.assign(
    QueryableCompanion.make(async function (this: unknown, query: string) {
      (this as { log(line: string): void }).log(query);
      return 1;
    }),
    { log: (line: string) => logged.push(line) }
  );
  const xa = Transactor.fromConnection(lite, betterSqlite3);
  const program: ConnectionIO<unknown> = ConnectionIO.fromQueryable("SELECT 1", own);
  expect(await xa.run(program)).toBe(1);
  expect(logged).toEqual(["SELECT 1"]);
});
