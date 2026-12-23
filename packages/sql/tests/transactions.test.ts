/** Transaction control in the Transactor: what BEGIN, COMMIT and ROLLBACK failures report. */
import { describe, it, expect } from "vitest";
import { ConnectionIO, Transactor, type DbConnection } from "../src/index.js";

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
