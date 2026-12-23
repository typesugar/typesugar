/** The package against a real database: Node's built-in SQLite. */
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import {
  ConnectionIO,
  Fragment,
  Meta,
  Transactor,
  deriveRead,
  deriveWrite,
  select,
  setTyped,
  sql,
  sql$,
  valuesManyTyped,
  whenTyped,
  whereAndTyped,
  type DbConnection,
} from "../src/index.js";

// Not an import: Vite doesn't know `node:sqlite` is a built-in.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

interface Item {
  id: number;
  tenant: number;
  itemName: string;
  note: string | null;
  active: boolean;
}
const columns = {
  id: { meta: Meta.int },
  tenant: { meta: Meta.int },
  itemName: { meta: Meta.string },
  note: { meta: Meta.nullable(Meta.string), nullable: true },
  active: {
    meta: Meta.make<boolean>(
      (v) => (v === null ? null : v === 1),
      (v) => (v ? 1 : 0),
      "BOOLEAN"
    ),
  },
};
const ReadItem = deriveRead<Item>(columns);
const WriteItem = deriveWrite<Item>(columns);

let db: InstanceType<typeof DatabaseSync>;
let conn: DbConnection;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const bind = (params: readonly unknown[]) => params as (string | number | null)[];
  conn = {
    query: async (text, params) => db.prepare(text).all(...bind(params)) as never,
    execute: async (text, params) => Number(db.prepare(text).run(...bind(params)).changes),
    begin: async () => db.exec("BEGIN"),
    commit: async () => db.exec("COMMIT"),
    rollback: async () => db.exec("ROLLBACK"),
  };
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, tenant INT, item_name TEXT, note TEXT, active INT);
    CREATE TABLE "odd ""table" ("select" TEXT);
    INSERT INTO "odd ""table" VALUES ('kept')`);
});
afterEach(() => db.close());

const xa = () => Transactor.fromConnection(conn, { dialect: "sqlite" });
const items: Item[] = [
  { id: 1, tenant: 1, itemName: "pen", note: null, active: true },
  { id: 2, tenant: 1, itemName: "ink", note: "blue", active: false },
  { id: 3, tenant: 2, itemName: "cap", note: "red", active: true },
];
const insertItems = ConnectionIO.execute(
  sql$`INSERT INTO items (id, tenant, item_name, note, active) VALUES ${valuesManyTyped(WriteItem, items)}`.toUpdate()
);
const ids = (rows: { id: number }[]) => rows.map((r) => r.id);

describe("on SQLite", () => {
  it("rows written through a Write come back through the Read", async () => {
    expect(await xa().run(insertItems)).toBe(3);
    const q = sql$<Item>`SELECT * FROM items ORDER BY id`.toQuery();
    expect(await xa().run(ConnectionIO.queryMany(q, ReadItem))).toEqual(items);
  });

  it("setTyped updates only the given fields", async () => {
    await xa().run(insertItems);
    const set = setTyped(WriteItem, { note: "black" });
    expect(
      await xa().run(ConnectionIO.execute(sql`UPDATE items SET ${set} WHERE id = ${1}`.toUpdate()))
    ).toBe(1);
    const q = sql`SELECT * FROM items WHERE id = ${1}`.toQuery<Item>();
    expect(await xa().run(ConnectionIO.query(q, ReadItem))).toEqual({ ...items[0], note: "black" });
  });

  it("a hostile value matches nothing and a hostile name is only a name", async () => {
    await xa().run(insertItems);
    const byName = (name: string) =>
      ConnectionIO.queryMany(sql`SELECT id FROM items WHERE item_name = ${name}`.toQuery());
    expect(await xa().run(byName("pen' OR 1=1 --"))).toEqual([]);
    const byColumn = (column: string) =>
      ConnectionIO.queryMany(
        sql`SELECT id FROM items WHERE ${Fragment.inList(Fragment.ident(column), ["pen"])}`.toQuery()
      );
    expect(await xa().run(byColumn("item_name"))).toEqual([{ id: 1 }]);
    await expect(xa().run(byColumn('item_name" OR 1=1 --'))).rejects.toThrow(/no such column/);
  });

  it("names that need quoting work through Fragment.ident", async () => {
    const q = select<Record<string, unknown>>(Fragment.ident("select")).from(
      Fragment.ident('odd "table')
    );
    expect(await xa().run(ConnectionIO.queryMany(q.toFragment().toQuery()))).toEqual([
      { select: "kept" },
    ]);
  });
});

describe("combining conditions, on SQLite", () => {
  const select1 = (where: Fragment) =>
    ConnectionIO.queryMany(
      sql`SELECT id FROM items ${where} ORDER BY id`.toQuery<{ id: number }>()
    );
  const either = sql`note = ${"red"} OR active = ${1}`;
  const tenant = sql`tenant = ${1}`;

  it("an OR condition can't widen the ones it is combined with", async () => {
    await xa().run(insertItems);
    for (const where of [
      Fragment.whereAnd([tenant, either]),
      sql`WHERE ${Fragment.and([either, tenant])}`,
      whereAndTyped(sql$`tenant = ${1}`, sql$`note = ${"red"} OR active = ${1}`).toFragment(),
      select<{ id: number }>("id").from("items").where(tenant).where(either).toFragment(),
    ]) {
      const q = /^SELECT/.test(where.text)
        ? ConnectionIO.queryMany(where.toQuery<{ id: number }>())
        : select1(where);
      expect(ids(await xa().run(q))).toEqual([1]);
    }
  });

  it("nor SQL appended to it, when it is the only one", async () => {
    await xa().run(insertItems);
    const where = Fragment.whereAnd([either]).append(sql`AND ${tenant}`);
    expect(ids(await xa().run(select1(where)))).toEqual([1]);
  });

  it("a condition that is switched off is skipped", async () => {
    await xa().run(insertItems);
    const off = Fragment.when(false, () => either);
    expect(ids(await xa().run(select1(Fragment.whereAnd([off, tenant]))))).toEqual([1, 2]);
    expect(ids(await xa().run(select1(Fragment.whereAnd([off, off]))))).toEqual([1, 2, 3]);
    const typedOff = whenTyped(false, sql$`note = ${"red"}`);
    expect(
      ids(await xa().run(select1(whereAndTyped(typedOff, sql$`tenant = ${2}`).toFragment())))
    ).toEqual([3]);
  });
});

describe("offset without limit", () => {
  it("runs on SQLite, and gives MySQL the LIMIT it needs", async () => {
    await xa().run(insertItems);
    const q = select<{ id: number }>("id").from("items").orderBy("id").offset(1);
    expect(ids(await xa().run(ConnectionIO.queryMany(q.toFragment().toQuery())))).toEqual([2, 3]);
    expect(q.build("mysql").sql).toBe(
      "SELECT id FROM items ORDER BY id LIMIT 18446744073709551615 OFFSET 1"
    );
    expect(q.build().sql).toBe("SELECT id FROM items ORDER BY id OFFSET 1");
    expect(q.limit(1).build("sqlite").sql).toBe(
      "SELECT id FROM items ORDER BY id LIMIT 1 OFFSET 1"
    );
  });
});

describe("a trailing -- comment", () => {
  it("does not swallow the SQL that follows the fragment", async () => {
    await xa().run(insertItems);
    const del = sql`DELETE FROM items -- clean up`;
    for (const stmt of [del.append(sql`WHERE id = ${1}`), sql`${del} WHERE id = ${2}`]) {
      expect(await xa().run(ConnectionIO.execute(stmt.toUpdate()))).toBe(1);
    }
  });
});

describe("nested transact(), on SQLite", () => {
  const count = ConnectionIO.query(
    sql`SELECT count(*) AS n FROM items`.toQuery<{ n: number }>().map((r) => r.n)
  );
  const add = (id: number) =>
    ConnectionIO.execute(sql`INSERT INTO items (id) VALUES (${id})`.toUpdate());
  const fail = ConnectionIO.delay((): number => {
    throw new Error("later step failed");
  });
  const withSavepoints = () => {
    conn.savepoint = async (name) => {
      db.exec(`SAVEPOINT ${name}`);
      return {
        release: async () => db.exec(`RELEASE ${name}`),
        rollback: async () => db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`),
      };
    };
  };

  it.each([false, true])(
    "a failure after the inner one undoes everything (savepoints: %s)",
    async (savepoints) => {
      if (savepoints) withSavepoints();
      const program = add(1).andThen(add(2).transact()).andThen(fail);
      await expect(xa().transact(program)).rejects.toThrow("later step failed");
      await expect(xa().run(program.transact())).rejects.toThrow("later step failed");
      expect(await xa().run(count)).toBe(0);
    }
  );

  it("with savepoints, a handled inner failure undoes only the inner work", async () => {
    withSavepoints();
    const inner = add(2).andThen(add(3).transact()).andThen(fail).transact();
    await xa().transact(add(1).andThen(inner.attempt()).andThen(add(4)));
    expect(await xa().run(sql_ids())).toEqual([1, 4]);
  });

  it("without savepoints, a handled inner failure still can't commit half its work", async () => {
    const program = add(1).andThen(add(2).andThen(fail).transact().attempt()).andThen(add(3));
    const error = await xa()
      .transact(program)
      .then(
        () => undefined,
        (e) => e as Error
      );
    expect(error?.message).toMatch(/nested transact\(\) failed.*savepoint/);
    expect((error?.cause as Error).message).toBe("later step failed");
    expect(await xa().run(count)).toBe(0);
  });

  function sql_ids() {
    return ConnectionIO.queryMany(
      sql`SELECT id FROM items ORDER BY id`.toQuery<{ id: number }>().map((r) => r.id)
    );
  }
});
