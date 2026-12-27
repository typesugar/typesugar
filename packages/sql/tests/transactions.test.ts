/** Transaction control in the Transactor: what BEGIN, COMMIT and ROLLBACK failures report. */
import { describe, it, expect } from "vitest";
import {
  ConnectionIO,
  Transactor,
  QueryableCompanion,
  mysql,
  postgres,
  sql,
  sqlite,
  type Connection,
  type ConnectionPool,
  type DbConnection,
  type SqlDialect,
  type SqlRow,
} from "../src/index.js";

/** A connection that logs its calls; `fail` maps a call name to the error it throws. */
function loggingConn(fail: Record<string, unknown> = {}) {
  const log: string[] = [];
  const call = async (name: string) => {
    log.push(name);
    if (name in fail) throw fail[name];
  };
  const conn: DbConnection = {
    query: async (text) => (await call(text), []),
    execute: async (text) => (await call(text), 1),
    begin: () => call("BEGIN"),
    commit: () => call("COMMIT"),
    rollback: () => call("ROLLBACK"),
  };
  return { conn, log, xa: Transactor.fromConnection(conn) };
}

const boom = ConnectionIO.delay((): number => {
  throw new Error("boom");
});

describe.each([
  ["Transactor.transact", (xa: Transactor, p: ConnectionIO<number>) => xa.transact(p)],
  ["ConnectionIO.transact", (xa: Transactor, p: ConnectionIO<number>) => xa.run(p.transact())],
])("%s", (_name, transact) => {
  it("keeps the original error when ROLLBACK fails, and attaches the rollback error", async () => {
    const lost = new Error("connection lost");
    const { xa, log } = loggingConn({ ROLLBACK: lost });
    const error = await transact(xa, boom).then(
      () => undefined,
      (e) => e as Error & { rollbackError?: unknown }
    );
    expect(error?.message).toBe("boom");
    expect(error?.rollbackError).toBe(lost);
    expect(log).toEqual(["BEGIN", "ROLLBACK"]);
  });

  it("reports the BEGIN's error", async () => {
    const { xa } = loggingConn({ BEGIN: new Error("no begin"), ROLLBACK: new Error("none open") });
    await expect(transact(xa, ConnectionIO.pure(1))).rejects.toThrow("no begin");
  });

  it("rolls back when COMMIT fails", async () => {
    const { xa, log } = loggingConn({ COMMIT: new Error("deferred constraint") });
    await expect(transact(xa, ConnectionIO.pure(1))).rejects.toThrow("deferred constraint");
    expect(log).toEqual(["BEGIN", "COMMIT", "ROLLBACK"]);
  });
});

describe("Transactor.transact after a failed BEGIN", () => {
  it("rolls back on a pooled connection: the transaction may have opened", async () => {
    const { conn, log } = loggingConn({ BEGIN: new Error("timeout") });
    const xa = Transactor.fromPool({ connect: async () => conn, release: async () => {} });
    await expect(xa.transact(ConnectionIO.pure(1))).rejects.toThrow("timeout");
    expect(log).toEqual(["BEGIN", "ROLLBACK"]);
  });

  it("leaves a shared connection alone: the open transaction is another call's", async () => {
    const { xa, log } = loggingConn({ BEGIN: new Error("already in a transaction") });
    await expect(xa.transact(ConnectionIO.pure(1))).rejects.toThrow("already in a transaction");
    expect(log).toEqual(["BEGIN"]);
  });
});

describe("a nested transact() whose savepoint can't be rolled back", () => {
  it("keeps the outer transaction from committing, though the failure was handled", async () => {
    const { conn, log, xa } = loggingConn();
    conn.savepoint = async () => ({
      release: async () => {},
      rollback: async () => {
        throw new Error("savepoint gone");
      },
    });
    const program = boom.transact().handleError(() => ConnectionIO.pure(0));
    await expect(xa.transact(program)).rejects.toThrow(/whole transaction was rolled back/);
    expect(log).toEqual(["BEGIN", "ROLLBACK"]);
  });
});

/** A driver's client that logs its statements, and its instances. */
class Client {
  readonly log: string[] = [];
  constructor(readonly fail: Record<string, unknown> = {}) {}
}
const onClient: Connection<Client> = {
  dialect: postgres,
  run: async (client, text) => {
    client.log.push(text);
    if (text in client.fail) throw client.fail[text];
    return { rows: [], rowCount: 1 };
  },
};
class ClientPool {
  readonly log: string[] = [];
  constructor(readonly client: Client) {}
}
const onPool: ConnectionPool<ClientPool> = {
  acquire: async (pool) => ({
    connection: pool.client,
    instance: onClient,
    release: (broken) => void pool.log.push(broken ? "closed" : "given back"),
  }),
};

describe("a Transactor on a driver's own client", () => {
  it("runs the statements of transactions and savepoints through the instance", async () => {
    const client = new Client();
    const step = ConnectionIO.raw("step");
    const xa = Transactor.fromConnection(client, onClient);
    await xa.transact(step.transact().andThen(boom.transact().attempt()));
    expect(client.log).toEqual([
      "BEGIN",
      "SAVEPOINT typesugar_1",
      "step",
      "RELEASE SAVEPOINT typesugar_1",
      "SAVEPOINT typesugar_2",
      "ROLLBACK TO SAVEPOINT typesugar_2",
      "RELEASE SAVEPOINT typesugar_2",
      "COMMIT",
    ]);
  });

  it("runs programs one after the other, also those of another Transactor", async () => {
    const client = new Client();
    const slow = (name: string) =>
      ConnectionIO.async(() => new Promise((r) => setTimeout(r, 5))).andThen(
        ConnectionIO.raw(name)
      );
    const a = Transactor.fromConnection(client, onClient);
    const b = Transactor.fromConnection(client, onClient);
    await Promise.all([a.transact(slow("a")), b.run(ConnectionIO.raw("b")), a.transact(slow("c"))]);
    expect(client.log).toEqual(["BEGIN", "a", "COMMIT", "b", "BEGIN", "c", "COMMIT"]);
  });

  it("lets the next program in after one that failed", async () => {
    const client = new Client({ BEGIN: new Error("no begin") });
    const xa = Transactor.fromConnection(client, onClient);
    await expect(xa.transact(ConnectionIO.unit)).rejects.toThrow("no begin");
    await xa.run(ConnectionIO.raw("next"));
    expect(client.log).toEqual(["BEGIN", "ROLLBACK", "next"]);
  });

  it.each([
    [{}, boom, "given back"],
    [{ BEGIN: new Error("timeout") }, ConnectionIO.pure(1), "closed"],
    [{ ROLLBACK: new Error("lost") }, boom, "closed"],
  ])("tells the pool whether to keep the connection (%o)", async (fail, program, expected) => {
    const pool = new ClientPool(new Client(fail));
    await expect(Transactor.fromPool(pool, onPool).transact(program)).rejects.toThrow();
    expect(pool.log).toEqual([expected]);
  });

  it("rolls back what a failed ROLLBACK left, before the next program", async () => {
    const client = new Client({ ROLLBACK: new Error("timeout") });
    const xa = Transactor.fromConnection(client, onClient);
    await expect(xa.transact(boom)).rejects.toThrow();
    await expect(xa.run(ConnectionIO.raw("next"))).rejects.toThrow(/may still be open/);
    delete client.fail.ROLLBACK;
    client.log.length = 0;
    // Another Transactor on the same client knows too.
    await Transactor.fromConnection(client, onClient).run(ConnectionIO.raw("later"));
    await xa.run(ConnectionIO.raw("last"));
    expect(client.log).toEqual(["ROLLBACK", "later", "last"]);
  });

  /** A database that refuses ROLLBACK when nothing is open, and BEGIN when something is. */
  function strictClient(dialect: SqlDialect) {
    const state = { open: false, log: [] as string[] };
    const strict: Connection<typeof state> = {
      dialect,
      run: (c, text) => {
        c.log.push(text);
        if (text === "BEGIN" && c.open) throw new Error("within a transaction");
        if (/^(ROLLBACK|COMMIT)$/.test(text) && !c.open) throw new Error("none is active");
        if (/^(BEGIN|ROLLBACK|COMMIT)$/.test(text)) c.open = text === "BEGIN";
        return { rows: [], rowCount: 0 };
      },
    };
    return { state, xa: Transactor.fromConnection(state, strict) };
  }

  it("goes on after a program that ended its transaction itself", async () => {
    const { state, xa } = strictClient(sqlite);
    await expect(xa.transact(ConnectionIO.raw("COMMIT").andThen(boom))).rejects.toThrow("boom");
    await xa.run(ConnectionIO.raw("next"));
    expect(state.log.slice(-4)).toEqual(["ROLLBACK", "BEGIN", "ROLLBACK", "next"]);
  });

  it("sends MySQL no BEGIN, which would commit, after a ROLLBACK that failed", async () => {
    const { state, xa } = strictClient(mysql);
    await expect(xa.transact(ConnectionIO.raw("COMMIT").andThen(boom))).rejects.toThrow("boom");
    await expect(xa.run(ConnectionIO.raw("next"))).rejects.toThrow(/may still be open/);
    expect(state.log.slice(1)).toEqual(["COMMIT", "ROLLBACK", "ROLLBACK"]);
  });

  it("leaves a transaction alone that it didn't open", async () => {
    const { state, xa } = strictClient(sqlite);
    state.open = true; // the app's own BEGIN
    await expect(xa.transact(ConnectionIO.unit)).rejects.toThrow("within a transaction");
    await xa.run(ConnectionIO.raw("next"));
    expect(state).toEqual({ open: true, log: ["BEGIN", "next"] });
  });

  it("names the error that ended the transaction, not one that a savepoint undid", async () => {
    const undone = new Error("undone");
    const wrong = new Error("wrong");
    const client = new Client({ undone, wrong, "SELECT 1": new Error("aborted") });
    const xa = Transactor.fromConnection(client, onClient);
    const nested = ConnectionIO.raw("undone").transact().attempt();
    const bare = ConnectionIO.raw("wrong").attempt();
    await expect(xa.transact(nested.andThen(bare))).rejects.toMatchObject({ cause: wrong });
    await expect(xa.transact(bare.transact())).rejects.toMatchObject({ cause: wrong });
    client.log.length = 0;
    await xa.transact(nested);
    expect(client.log).not.toContain("SELECT 1");
    client.fail.COMMIT = new Error("connection lost");
    await expect(xa.transact(nested)).rejects.toThrow("connection lost");
  });

  it("fails when a handled error has ended the transaction, with that error as its cause", async () => {
    const wrong = new Error("no such column");
    const client = new Client({ wrong, "SELECT 1": new Error("transaction is aborted") });
    const program = ConnectionIO.raw("wrong").attempt().andThen(ConnectionIO.pure(1));
    const failed = Transactor.fromConnection(client, onClient).transact(program);
    await expect(failed).rejects.toMatchObject({ cause: wrong });
    expect(client.log).toEqual(["BEGIN", "wrong", "SELECT 1", "ROLLBACK"]);
  });

  it("gives the connection back when the instance itself is wrong", async () => {
    const client = new Client();
    const wrong = { ...onClient, dialect: "oracle" as never };
    const query = ConnectionIO.execute(sql`x`.toUpdate());
    await expect(Transactor.fromConnection(client, wrong).run(query)).rejects.toThrow(/oracle/);
    await Transactor.fromConnection(client, onClient).run(ConnectionIO.raw("next"));
    const pool = new ClientPool(client);
    const wrongPool: ConnectionPool<ClientPool> = {
      acquire: async (p) => ({ ...(await onPool.acquire(p)), instance: wrong }),
    };
    await expect(Transactor.fromPool(pool, wrongPool).run(query)).rejects.toThrow(/oracle/);
    expect(pool.log).toEqual(["given back"]);
  });

  it("opens a transaction with the instance's own statement", async () => {
    const client = new Client();
    const immediate = { ...onClient, begin: "BEGIN IMMEDIATE" };
    await Transactor.fromConnection(client, immediate).transact(ConnectionIO.unit);
    expect(client.log).toEqual(["BEGIN IMMEDIATE", "COMMIT"]);
  });

  it("takes a client that isn't an object of its own, and a synchronous instance", async () => {
    const rows: Connection<SqlRow[]> = {
      dialect: postgres,
      run: (client) => ({ rows: client, rowCount: client.length }),
    };
    const xa = Transactor.fromConnection([{ id: 1 }], rows);
    expect(await xa.run(ConnectionIO.raw("SELECT"))).toEqual([{ id: 1 }]);
  });

  it("says what is missing when there is no instance", () => {
    expect(() => Transactor.fromPool(new ClientPool(new Client()) as never)).toThrow(
      /no ConnectionPool instance.*@typesugar\/sql\/pg/
    );
    expect(() => Transactor.fromConnection(new Client() as never)).toThrow(
      /no Connection instance.*@typesugar\/sql\/pg/
    );
    expect(() => ConnectionIO.fromQueryable({ sql: "SELECT 1" })).toThrow(
      /no Queryable instance.*@typesugar\/sql\/kysely/
    );
  });
});

describe("a hand-written DbConnection", () => {
  it("reaches a Queryable as itself", async () => {
    const { conn, xa } = loggingConn();
    const own = Object.assign(conn, { client: "mine" });
    const queryable = QueryableCompanion.make<string>(async (_, c) => (c as typeof own).client);
    expect(await xa.run(ConnectionIO.fromQueryable("q", queryable))).toBe("mine");
  });
});
