// Today: what happens when two programs use one connection at once (Transactor.fromConnection, main 91bbef742).
import Database from "better-sqlite3";
import { sql, ConnectionIO, Transactor } from "@typesugar/sql";
const fresh = () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE t(id INTEGER)");
  const conn = {
    query: async (s, p) => db.prepare(s).all(...p),
    execute: async (s, p) => db.prepare(s).run(...p).changes,
    begin: async () => void db.exec("BEGIN"),
    commit: async () => void db.exec("COMMIT"),
    rollback: async () => void db.exec("ROLLBACK"),
  };
  return {
    xa: Transactor.fromConnection(conn, { dialect: "sqlite" }),
    ids: () => db.prepare("SELECT id FROM t").pluck().all(),
  };
};
const add = (id) => ConnectionIO.execute(sql`INSERT INTO t VALUES (${id})`.toUpdate());
const fail = ConnectionIO.delay(() => {
  throw new Error("boom");
});
{
  const { xa, ids } = fresh();
  const r = await Promise.allSettled([xa.transact(add(1).andThen(add(2))), xa.transact(add(3))]);
  console.log(
    "two transactions:",
    r.map((x) => x.reason?.message ?? "ok"),
    ids()
  );
}
{
  const { xa, ids } = fresh();
  const r = await Promise.allSettled([
    xa.transact(add(1).andThen(add(2)).andThen(fail)),
    xa.run(add(3)),
  ]);
  console.log(
    "failing transaction + run:",
    r.map((x) => x.reason?.message ?? "ok"),
    "rows kept:",
    ids()
  );
}
