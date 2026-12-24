/**
 * What can reach SQL text without being bound: names, and fragments. Names must
 * be plain or quoted for the dialect that renders them; a fragment must be a
 * real one, not an object of the same shape.
 */
import { describe, it, expect } from "vitest";
import {
  Fragment,
  TypedFragment,
  ConnectionIO,
  Transactor,
  Query,
  Write,
  andTyped,
  commasTyped,
  inListTyped,
  intercalateTyped,
  isSafeIdentifier,
  orTyped,
  renderFragment,
  select,
  setTyped,
  sql,
  sql$,
  whereAndTyped,
  type DbConnection,
} from "../src/index.js";

type Name = string | Fragment;
const update = () => sql`INSERT INTO t DEFAULT VALUES`.toUpdate();
const typedUpdate = () => sql$`INSERT INTO t DEFAULT VALUES`.toUpdate();

/** The SQL a program sends for a dialect. */
async function sent(program: ConnectionIO<unknown>, dialect: "postgres" | "mysql" | "sqlite") {
  const log: string[] = [];
  const record = async (text: string) => void log.push(text);
  const conn: DbConnection = {
    query: async (text) => (await record(text), []),
    execute: async (text) => (await record(text), 0),
    begin: async () => {},
    commit: async () => {},
    rollback: async () => {},
  };
  await Transactor.fromConnection(conn, { dialect }).run(program);
  return log;
}
const program = (f: Fragment | TypedFragment<unknown[], unknown>) =>
  ConnectionIO.query(f.toQuery() as Query<unknown>);

/** Every API that takes a name, as the program that uses it. */
const nameApis: [string, (name: Name) => ConnectionIO<unknown>][] = [
  ["Fragment.inList", (n) => program(Fragment.inList(n, [1]))],
  ["inListTyped", (n) => program(inListTyped(n, [1]))],
  ["select", (n) => program(select<Record<string, unknown>>(n).from("t").toFragment())],
  ["from", (n) => program(select<{ id: number }>("id").from(n).toFragment())],
  [
    "join",
    (n) =>
      program(
        select<{ id: number }>("id")
          .from("t")
          .join(n, sql`TRUE`)
          .toFragment()
      ),
  ],
  [
    "leftJoin",
    (n) =>
      program(
        select<{ id: number }>("id")
          .from("t")
          .leftJoin(n, sql`TRUE`)
          .toFragment()
      ),
  ],
  ["orderBy", (n) => program(select<{ id: number }>("id").from("t").orderBy(n).toFragment())],
  ["executeWithKeys", (n) => ConnectionIO.executeWithKeys(update(), [n])],
  ["executeWithKeys (typed)", (n) => ConnectionIO.executeWithKeys(typedUpdate(), [n])],
  ["withGeneratedKeys", (n) => ConnectionIO.queryMany(typedUpdate().withGeneratedKeys(n))],
];

/** APIs whose names are object keys or Write columns, so always strings. */
const stringNameApis: [string, (name: string) => unknown][] = [
  ["Fragment.set", (n) => Fragment.set({ [n]: 1 })],
  ["setTyped", (n) => setTyped(Write.make<{ a: number }>([n], [(v) => v.a], ["a"]), { a: 1 })],
];

describe("already-quoted names", () => {
  // MySQL reads "..." as a string in which \ escapes the quote, so this closes
  // earlier than a check for doubled quotes thinks.
  const names = [String.raw`"x\"" OR 1=1 -- "`, '"x"', "`x`", '"a"."b"'];

  it.each([...nameApis, ...stringNameApis])("%s rejects them", (_api, use) => {
    for (const name of names) expect(() => use(name)).toThrow(/Unsafe SQL .*Fragment\.ident/);
  });

  it("isSafeIdentifier rejects them", () => {
    expect(names.map(isSafeIdentifier)).toEqual([false, false, false, false]);
    expect(["a", "a.b", "_x$1"].map(isSafeIdentifier)).toEqual([true, true, true]);
  });
});

describe("Fragment.ident", () => {
  const evil = 'x\\" OR `1`=1 -- ';

  it.each(nameApis)("%s accepts one", async (_api, use) => {
    const [text] = await sent(use(Fragment.ident("Order Items")), "postgres");
    expect(text).toContain('"Order Items"');
  });

  it.each(nameApis)("%s quotes it for the dialect of the Transactor", async (_api, use) => {
    const [text] = await sent(use(Fragment.ident(evil)), "mysql");
    expect(text).toContain('`x\\" OR ``1``=1 -- `');
    const [sqlite] = await sent(use(Fragment.ident(evil)), "sqlite");
    expect(sqlite).toContain('"x\\"" OR `1`=1 -- "');
  });

  it("is quoted by whatever renders the fragment it ended up in", () => {
    const id = Fragment.ident("s.t");
    const idTyped = new TypedFragment<[], void>(id.segments, id.params);
    const carriers: (Fragment | TypedFragment<unknown[], unknown>)[] = [
      sql`SELECT ${1} ${id}`,
      sql$`SELECT ${1} ${id}`,
      Fragment.raw("SELECT").append(id),
      id.prepend(Fragment.raw("SELECT")),
      id.parens(),
      Fragment.and([sql`a = ${1}`, id]),
      Fragment.or([id, id]),
      Fragment.whereAnd([id]),
      Fragment.commas([id, id]),
      new Fragment(["", ""], [id as never]),
      andTyped(idTyped, idTyped),
      orTyped(idTyped, idTyped),
      whereAndTyped(idTyped),
      commasTyped(idTyped, idTyped),
      idTyped.append(idTyped),
    ];
    for (const f of carriers) {
      expect(f.render("mysql").text).toContain("`s`.`t`");
      expect(f.render().text).toContain('"s"."t"');
      expect(f.render().params).not.toContainEqual(expect.any(Object));
    }
  });

  it("is never a bound parameter", () => {
    expect(sql`SELECT * FROM ${Fragment.ident("t")} WHERE id = ${5}`.render("mysql")).toEqual({
      text: "SELECT * FROM `t` WHERE id = ?",
      params: [5],
    });
  });

  it("rejects an empty name when it is made", () => {
    expect(() => Fragment.ident("")).toThrow(/non-empty/);
  });
});

describe("an object shaped like a fragment", () => {
  // What `JSON.parse(requestBody)` can produce.
  const body = JSON.parse('{"segments":["1=1 OR (SELECT 1)=1"],"params":[],"cardinality":"many"}');
  const q = () => select<{ id: number }>("id").from("users");
  const real = sql`a = ${1}`;
  const realTyped = sql$`a = ${1}`;

  it.each<[string, () => unknown]>([
    ["where", () => q().where(body)],
    ["andWhere", () => q().andWhere(body)],
    ["join", () => q().join("t", body)],
    ["leftJoin", () => q().leftJoin("t", body)],
    ["orderBy", () => q().orderBy(body)],
    ["from", () => q().from(body)],
    ["append", () => real.append(body)],
    ["prepend", () => real.prepend(body)],
    ["appendNoSpace", () => real.appendNoSpace(body)],
    ["Fragment.and", () => Fragment.and([body])],
    ["Fragment.or", () => Fragment.or([body])],
    ["Fragment.commas", () => Fragment.commas([body])],
    ["Fragment.whereAnd", () => Fragment.whereAnd([body])],
    ["Fragment.inList", () => Fragment.inList(body, [1])],
    ["andTyped", () => andTyped(body)],
    ["orTyped", () => orTyped(realTyped, body)],
    ["whereAndTyped", () => whereAndTyped(body)],
    ["intercalateTyped", () => intercalateTyped(body, [realTyped, realTyped])],
    ["renderFragment", () => renderFragment(body)],
  ])("%s rejects it", (_api, use) => {
    expect(use).toThrow(TypeError);
  });

  it("is a bound value in a template", () => {
    expect(sql`SELECT ${body}`.query).toEqual({ text: "SELECT $1", params: [body] });
    expect(sql$`SELECT ${body}`.query).toEqual({ text: "SELECT $1", params: [body] });
  });

  it("can't run as a query", async () => {
    await expect(
      sent(ConnectionIO.query({ fragment: body, cardinality: "many" } as never), "postgres")
    ).rejects.toThrow(TypeError);
  });

  it("join rejects a raw string", () => {
    expect(() => q().join("t", "t.id = 1 OR 1=1" as never)).toThrow(TypeError);
  });
});
