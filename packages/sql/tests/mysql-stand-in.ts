/**
 * Not MySQL: mysql2's own server half, running the statements on SQLite. It shows that the
 * instance speaks to `mysql2` correctly (prepared statements, result shapes, giving
 * connections back), and nothing about how MySQL reads SQL.
 */
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type * as Promised from "mysql2/promise";

const load = createRequire(import.meta.url);
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

/** The parts of mysql2's server connection that its types leave out. */
interface ServerConnection {
  serverHandshake(options: object): void;
  writeOk(result?: object): void;
  writeEof(): void;
  writeError(error: { message: string; code: number }): void;
  writeColumns(columns: object[]): void;
  writeTextResult(rows: object[], columns: object[], binary: boolean): void;
  writePacket(packet: unknown): void;
  sequenceId: number;
  on(event: string, listener: (...args: never[]) => void): void;
  stream: { on(event: string, listener: () => void): void };
}

const VAR_STRING = 253;
const column = (name: string) => ({
  catalog: "def",
  schema: "",
  table: "",
  orgTable: "",
  name,
  orgName: name,
  characterSet: 45,
  columnLength: 1000,
  columnType: VAR_STRING,
  flags: 0,
  decimals: 0,
});

const { Packet, Execute, ColumnDefinition } = load(
  load.resolve("mysql2").replace(/index\.js$/, "lib/packets/index.js")
);

/** Parameters of each prepared statement; mysql2's server half guesses their number, wrongly. */
const parameterCounts = new Map<number, number>();
let statements = 0;

Execute.fromPacket = (packet: Record<string, (n?: unknown) => never> & { offset: number }) => {
  const stmtId: number = packet.readInt32();
  packet.offset += 5;
  const count = parameterCounts.get(stmtId) ?? 0;
  const nulls = Array.from({ length: (count + 7) >> 3 }, () => packet.readInt8() as number);
  packet.offset += 1;
  const types = Array.from({ length: count }, () => packet.readInt16() as number);
  const values = types.map((type, i) => {
    if (nulls[i >> 3] & (1 << (i & 7))) return null;
    if (type === 5) return packet.readDouble();
    if (type === 1) return packet.readInt8();
    if (type === 12) return packet.readDateTime();
    return packet.readLengthCodedString("utf8" as never);
  });
  return { stmtId, values };
};

/** The answer to PREPARE, which mysql2 can read but not write. */
function preparedHeader(id: number, params: number): unknown {
  const packet = new Packet(0, Buffer.alloc(16), 0, 16);
  packet.offset = 4;
  packet.writeInt8(0);
  packet.writeInt32(id);
  packet.writeInt16(0);
  packet.writeInt16(params);
  packet.writeInt8(0);
  packet.writeInt16(0);
  return packet;
}

export async function startStandIn() {
  const mysql2 = load("mysql2");
  const mysql = load("mysql2/promise") as typeof Promised;
  const db = new DatabaseSync(":memory:");
  const server = mysql2.createServer();
  let open = 0;

  server.on("connection", (conn: ServerConnection) => {
    open++;
    conn.stream.on("close", () => open--);
    conn.on("error", () => {}); // the client has hung up
    conn.serverHandshake({
      protocolVersion: 10,
      serverVersion: "stand-in",
      connectionId: 1,
      statusFlags: 2,
      characterSet: 45,
      capabilityFlags: 0xffffff ^ 0x800 ^ 0x20,
      authCallback: (_: unknown, done: (error: null) => void) => {
        done(null);
        conn.sequenceId = 0;
      },
    });
    const prepared = new Map<number, string>();
    const answer = (sql: string, values: unknown[], binary: boolean) => {
      try {
        const statement = db.prepare(sql);
        const names = statement.columns().map((c) => c.name);
        if (names.length === 0) {
          const { changes } = statement.run(...(values as string[]));
          conn.writeOk({ affectedRows: Number(changes) });
          return;
        }
        const rows = statement
          .all(...(values as string[]))
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([k, v]) => [k, v === null ? null : String(v)])
            )
          );
        conn.writeTextResult(rows, names.map(column), binary);
      } catch (error) {
        conn.writeError({ message: (error as Error).message, code: 1064 });
      }
    };
    /** The numbering of packets starts again at each command. */
    const command = (event: string, reply: (...args: never[]) => void) =>
      conn.on(event, (...args) => {
        conn.sequenceId = 1;
        reply(...args);
        conn.sequenceId = 0;
      });
    command("query", (sql: string) => answer(sql, [], false));
    command("stmt_prepare", (sql: string) => {
      // As MySQL does (error 1295).
      if (/^(BEGIN|SAVEPOINT|RELEASE|ROLLBACK TO)/.test(sql)) {
        conn.writeError({ message: `can't be prepared: ${sql}`, code: 1295 });
        return;
      }
      const params = sql.split("?").length - 1;
      const id = ++statements;
      parameterCounts.set(id, params);
      prepared.set(id, sql);
      conn.writePacket(preparedHeader(id, params));
      if (params === 0) return;
      for (let i = 0; i < params; i++)
        conn.writePacket(ColumnDefinition.toPacket(column("?"), "utf8"));
      conn.writeEof();
    });
    command("stmt_execute", (id: number, _f: number, _n: number, values: unknown[]) =>
      answer(
        prepared.get(id)!,
        values.map((v) => (v instanceof Date ? v.toISOString() : v)),
        true
      )
    );
  });

  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server._server.once("listening", resolve));
  const { port } = server._server.address() as AddressInfo;
  return {
    mysql,
    config: { host: "127.0.0.1", port, user: "root" },
    connections: () => open,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
