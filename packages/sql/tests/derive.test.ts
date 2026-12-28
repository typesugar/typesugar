/** `@derive(Read)`, `@derive(Write)` and `@derive(Codec)`: `User.Read` and so on. */
import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import type { Codec, Read, Write } from "../src/index.js";
import { expand, expandAndRun, typecheck } from "./expand-helper.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const strict = { strict: true };

/** What the derives write for a type: `exports.User`. */
type Derived = {
  Read: Read<unknown>;
  Write: Write<unknown>;
  Codec: Codec<unknown>;
};

const run = async (code: string) => {
  const { exports, expanded } = await expandAndRun(code, strict);
  return { exports: exports as Record<string, Derived>, code: expanded.code };
};

const IMPORTS = `import { Codec, Get, Meta, Put, Read, Write } from "@typesugar/sql";
  import { summon } from "typesugar";`;

const MONEY = `
  export class Money { constructor(readonly cents: number) {} }
  /** @impl */
  export const getMoney: Get<Money> = Get.map(Get.number, (n) => new Money(n));
  /** @impl */
  export const putMoney: Put<Money> = Put.contramap(Put.number, (m: Money) => m.cents);`;

describe("@derive(Read, Write, Codec)", () => {
  it("writes them on the type, and its output type-checks", async () => {
    const { exports, code } = await run(`
      import type { Read, Write, Codec } from "@typesugar/sql";
      /** @derive(Read, Write, Codec) */
      export interface Account { id: number; ownerName: string }
    `);
    const { Account } = exports;
    const row = { id: 1, owner_name: "a" };
    expect(Account.Read.read(row)).toEqual({ id: 1, ownerName: "a" });
    expect(Account.Write.write({ id: 2, ownerName: "b" })).toEqual([2, "b"]);
    expect(Account.Codec.read(row)).toEqual({ id: 1, ownerName: "a" });
    expect(Account.Codec.write({ id: 3, ownerName: "c" })).toEqual([3, "c"]);
    expect(Account.Codec.fields).toEqual(["id", "ownerName"]);
    expect(typecheck(code)).toEqual([]);
  });

  it.each([
    ["type User = { id: number }", "type Read as R, type Write as W"],
    [
      "class User { constructor(readonly id: number) {} greet() { return 1; } }",
      "type Read as R, type Write as W",
    ],
    ["interface User { id: number }", "Read as R, Write as W"],
  ])("takes %s, with { %s } imported", async (declaration, names) => {
    const { exports } = await run(`
      import { ${names} } from "@typesugar/sql";
      /** @derive(R, W) */
      export ${declaration}
    `);
    const { R, W } = exports.User as unknown as { R: Read<unknown>; W: Write<{ id: number }> };
    expect(R.read({ id: 1 })).toEqual({ id: 1 });
    expect(W.write({ id: 2 })).toEqual([2]);
  });

  it("lets a class extend another that derives them too", async () => {
    const { exports, code } = await run(`
      import type { Read, Write, Codec } from "@typesugar/sql";
      /** @derive(Read, Write, Codec) */
      export class Animal { name = "a"; }
      /** @derive(Read, Write, Codec) */
      export class Dog extends Animal { legs = 4; }
    `);
    expect(exports.Dog.Write.write({ name: "b", legs: 3 })).toEqual(
      exports.Dog.Codec.write({ name: "b", legs: 3 })
    );
    expect(exports.Animal.Write.write({ name: "b" })).toEqual(["b"]);
    expect(typecheck(code)).toEqual([]);
  });

  it("gives an error for a value that lacks a field", () => {
    const errors = typecheck(`
      import { type Write, valuesManyTyped, valuesTyped } from "@typesugar/sql";
      interface User { id: number; name: string }
      declare const write: Write<User>;
      const partial = { id: 1 };
      const more = { id: 1, name: "a", more: true };
      export const wrong = [valuesTyped(write, partial), valuesManyTyped(write, [partial])];
      export const right = [valuesTyped(write, more), valuesManyTyped(write, [more])];
    `);
    expect(errors).toEqual([expect.stringMatching(/^TS2345/), expect.stringMatching(/^TS2741/)]);
  });

  it("leaves a tag alone in a file that doesn't import its name", () => {
    const { code, errors } = expand(`
      import { sql } from "@typesugar/sql";
      /** @derive(Read) */
      export interface User { id: number; tags: Map<string, string> }
    `);
    expect(errors).toEqual([]);
    expect(code).not.toContain("namespace");
  });

  it("leaves a constant with the name of its own alone", async () => {
    const { exports } = await run(`
      import { Read } from "@typesugar/sql";
      export const _UserRead = 1;
      /** @derive(Read) */
      export interface User { id: number }
    `);
    expect(exports._UserRead).toBe(1);
    expect(exports.User.Read.read({ id: 1 })).toEqual({ id: 1 });
  });

  it("takes the column from a @column tag", async () => {
    const { exports } = await run(`
      import { Read } from "@typesugar/sql";
      /** @derive(Read) */
      export interface Row {
        /** @column("created_at_x") */
        a: string;
        /** @column 'b_col' */
        b: string;
        /** @column c_col */
        c: string;
        userIDs: string;
      }
    `);
    expect(exports.Row.Read.columns).toEqual(["created_at_x", "b_col", "c_col", "user_ids"]);
  });
});

describe("a field", () => {
  it("of a type that sql reads itself, with null, optional, in a list, a literal or an enum", async () => {
    const { exports } = await run(`
      import { Read, type Write } from "@typesugar/sql";
      enum Color { Red = "red", Blue = "blue" }
      enum Level { Low, High }
      /** @derive(Read, Write) */
      export interface Row {
        isActive: boolean | null;
        status: "on" | "off";
        color: Color;
        level: Level;
        score: number | null;
        nick?: string;
        tags: string[];
        roles: readonly ("admin" | "guest")[];
        data: Buffer;
        thumb: Buffer | null;
        big: bigint;
        "odd-name": number;
      }
    `);
    const data = Buffer.from([1, 2]);
    const row = { is_active: null, status: "on", color: "red", level: 1, score: null, nick: null };
    const rest = { tags: ["x"], roles: ["admin"], data, thumb: null, big: "7", "odd-name": 1 };
    const value = { isActive: null, status: "on", color: "red", level: 1, score: null };
    const { Row } = exports;
    expect(Row.Read.read({ ...row, ...rest })).toEqual({ ...value, ...rest, big: 7n });
    expect(Row.Write.write({ ...value, ...rest, big: 7n })).toEqual([
      null,
      "on",
      "red",
      1,
      null,
      null,
      ["x"],
      ["admin"],
      data,
      null,
      "7",
      1,
    ]);
  });

  it("that is a literal, an enum, a brand or a readonly list gives code that type-checks", () => {
    const { code, errors } = expand(
      `import { Read, Write } from "@typesugar/sql";
       enum Color { Red = "red", Blue = "blue" }
       type UserId = string & { readonly brand: "UserId" };
       /** @derive(Read, Write) */
       export interface Row {
         status: "on" | "off";
         statuses: ("on" | "off")[];
         color: Color | null;
         id: UserId;
         others: readonly UserId[];
         levels?: readonly (1 | 2)[];
         at?: Date | null;
         data: Buffer<ArrayBuffer> | null;
       }`,
      strict
    );
    expect(errors).toEqual([]);
    expect(typecheck(code)).toEqual([]);
  });

  it("of the type that `Buffer.from` gives goes through the instance for `Buffer`", async () => {
    const { exports } = await run(`
      ${IMPORTS}
      /** @impl */
      export const getBuffer: Get<Buffer> = Get.map(Get.string, (s) => Buffer.from(s));
      /** @derive(Read, Write) */
      export class File { data = Buffer.from("a"); }
    `);
    const data = Buffer.from("b");
    expect(exports.File.Read.read({ data: "b" })).toEqual({ data });
    expect(exports.File.Write.write({ data })).toEqual([data]);
  });

  it("that holds a function needs an instance too", async () => {
    const fields = "{ id: number; go: (s: string) => number }";
    const { errors } = expand(
      `${IMPORTS}
       /** @derive(Read) */
       export interface Row ${fields}`,
      strict
    );
    expect(errors).toEqual([expect.stringMatching(/Get<\(s: string\) => number>/)]);
    const { exports } = await run(`
      ${IMPORTS}
      type Go = (s: string) => number;
      /** @impl */
      export const getGo: Get<Go> = Get.map(Get.number, (n) => () => n);
      /** @impl */
      export const putGo: Put<Go> = Put.contramap(Put.number, (go: Go) => go(""));
      /** @derive(Read, Write) */
      export interface Row ${fields}
    `);
    const row = exports.Row.Read.read({ id: 1, go: 5 }) as { go: () => number };
    expect(row.go()).toBe(5);
    expect(exports.Row.Write.write(row)).toEqual([1, 5]);
  });

  it("omitted from a `Date | null` is written as NULL", async () => {
    const { exports } = await run(`
      import type { Write } from "@typesugar/sql";
      /** @derive(Write) */
      export interface Ev { id: number; at?: Date | null }
    `);
    expect(exports.Ev.Write.write({ id: 1 })).toEqual([1, null]);
  });

  it("goes through the project's own Get and Put, also with null and in a list", async () => {
    const { exports } = await run(`
      ${IMPORTS}
      ${MONEY}
      /** @derive(Read, Write, Codec) */
      export interface Order { price: Money; discount: Money | null; tip?: Money; parts: (Money | null)[] }
      export const values = [new Money(1), new Money(2)];
    `);
    const { Order } = exports;
    const [one, two] = exports.values as unknown as unknown[];
    const row = { price: 1, discount: null, tip: 2, parts: [1, null] };
    const order = { price: one, discount: null, tip: two, parts: [one, null] };
    expect(Order.Read.read(row)).toEqual(order);
    expect(Order.Codec.read(row)).toEqual(order);
    expect(Order.Write.write(order)).toEqual([1, null, 2, [1, null]]);
  });

  it("goes through an instance for the whole type first", async () => {
    const { exports } = await run(`
      ${IMPORTS}
      /** @impl */
      export const getTags: Get<string[]> = Get.map(Get.string, (s) => s.split(","));
      /** @impl */
      export const getName: Get<string | null> = Get.make((v) => (v === "" ? null : String(v)));
      /** @derive(Read) */
      export interface Post { tags: string[]; name: string | null }
    `);
    expect(exports.Post.Read.read({ tags: "a,b", name: "" })).toEqual({
      tags: ["a", "b"],
      name: null,
    });
  });

  it("goes through a Meta where its type has no Get or Put", async () => {
    const { exports } = await run(`
      ${IMPORTS}
      type UserId = string & { readonly brand: unique symbol };
      export interface Point { x: number }
      /** @impl */
      export const metaPoint: Meta<Point> = Meta.jsonAs<Point>();
      /** @derive(Read, Write) */
      export interface Place { id: UserId; at: Point | null; path: Point[] }
    `);
    const { Place } = exports;
    const row = { id: "a", at: '{"x":1}', path: ['{"x":2}'] };
    const place = { id: "a", at: { x: 1 }, path: [{ x: 2 }] };
    expect(Place.Read.read(row)).toEqual(place);
    expect(Place.Write.write(place)).toEqual(["a", '{"x":1}', ['{"x":2}']]);
  });

  it("goes through an instance with the name of the code's own parameter", async () => {
    const { exports } = await run(`
      ${IMPORTS}
      export interface Point { x: number }
      /** @impl */
      export const value: Meta<Point> = Meta.jsonAs<Point>();
      /** @derive(Write) */
      export interface Place { at: Point }
    `);
    expect(exports.Place.Write.write({ at: { x: 1 } })).toEqual(['{"x":1}']);
  });

  it("without an instance is an error that names the type to give one", () => {
    const { errors } = expand(
      `${IMPORTS}
       export interface Point { x: number }
       /** @derive(Read) */
       export interface Place { at: Point | null }`,
      strict
    );
    expect(errors).toEqual([expect.stringMatching(/Read.*Place[^]*Get<Point> — no instance/)]);
  });

  it("with an instance that an import for something else brought is TS9053", () => {
    // Outside sql's own package, as an app is: in it, `Get.string` is as near as `getName`.
    const root = path.resolve(here, "../../..");
    const files = {
      [path.join(root, "names.ts")]: `
        ${IMPORTS}
        export const helper = 1;
        /** @impl */
        export const getName: Get<string | null> = Get.map(Get.string, (s) => s || null);
        /** @impl */
        export const getNames: Get<string[]> = Get.map(Get.string, (s) => s.split(","));`,
    };
    const derive = (names: string) =>
      expand(
        `${IMPORTS}
         import { ${names} } from "./names.js";
         export const one = helper;
         /** @derive(Read) */
         export interface Post { id: number; name: string | null; tags: string[] }`,
        { strict: true, files, file: path.join(root, "post.ts") }
      );
    const { errors, warnings } = derive("helper");
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      expect.stringMatching(/`name` is handled by getName,.*names.js.*, not by the derive itself/),
      expect.stringMatching(/`tags` is handled by getNames,.*names.js.*, not by Get.array/),
    ]);
    expect(warnings[0]).toContain("import getName by name");
    expect(derive("getName, getNames, helper").warnings).toEqual([]);
  });

  it("with two instances that fit equally well is TS9052, also if a Meta fits", () => {
    const { errors } = expand(
      `${IMPORTS}
       ${MONEY}
       /** @impl */
       export const other: Get<Money> = Get.map(Get.int, (n) => new Money(n));
       /** @impl */
       export const meta: Meta<Money> = Meta.make(getMoney, putMoney);
       /** @derive(Read) */
       export interface Order { price: Money }`,
      strict
    );
    expect(errors).toEqual([expect.stringMatching(/Get<Money>/)]);
  });
});

describe("what the derives write", () => {
  it("is what summon finds, in the file and from another", async () => {
    const files = {
      [path.join(here, "derived-user.ts")]: `
        import type { Read, Codec } from "@typesugar/sql";
        /** @derive(Read) */
        export interface User { id: number }
        /** @derive(Codec) */
        export interface Post { id: number }`,
    };
    const { code, errors, warnings } = expand(
      `${IMPORTS}
       import { User, Post } from "./derived-user.js";
       /** @derive(Read) */
       export interface Own { id: number }
       export const all = [summon<Read<Own>>(), summon<Read<User>>(), summon<Codec<Post>>()];`,
      { strict: true, files }
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(code).toContain("all = [Own.Read, User.Read, Post.Codec]");
  });
});

/** The derives go through the same code as `@derive(Eq)`, so these hold for both. */
describe.each([
  ["Read", `import { Read } from "@typesugar/sql";`],
  ["Eq", `import { Eq } from "@typesugar/std";`],
])("as every derive does, @derive(%s)", (name, imports) => {
  it("keeps two types of one name in two files apart", () => {
    const files = {
      [path.join(here, "other-user.ts")]: `${imports}
        /** @derive(${name}) */
        export interface User { nick: string }`,
    };
    const { code, errors } = expand(
      `${imports}
       import { summon } from "typesugar";
       import { User as Other } from "./other-user.js";
       /** @derive(${name}) */
       export interface User { id: number }
       export const all = [summon<${name}<User>>(), summon<${name}<Other>>()];`,
      { strict: true, files }
    );
    expect(errors).toEqual([]);
    expect(code).toContain(`all = [User.${name}, Other.${name}]`);
  });

  it("puts it beside a constant of the type's name", () => {
    const { code, errors } = expand(
      `${imports}
       /** @derive(${name}) */
       export interface User { id: number }
       export const User = { of: (id: number): User => ({ id }) };`,
      strict
    );
    expect(errors).toEqual([]);
    expect(code).toMatch(new RegExp(`User.*${name}`));
  });

  it("refuses a generic type", () => {
    const { errors } = expand(
      `${imports}
       /** @derive(${name}) */
       export interface Page<A> { items: A[]; first: string }`,
      strict
    );
    expect(errors).toEqual([expect.stringMatching(new RegExp(`${name}.*Page`))]);
  });

  it("refuses a class with a private field", () => {
    const { errors } = expand(
      `${imports}
       /** @derive(${name}) */
       export class Card { #pin = 1; id = 1; ok() { return this.#pin; } }`,
      strict
    );
    expect(errors).toEqual([expect.stringMatching(new RegExp(`${name}.*Card`))]);
  });
});

describe("the limits", () => {
  it("`Meta` is an error: `Codec` is for a row", () => {
    const { errors, code } = expand(
      `import { Meta } from "@typesugar/sql";
       /** @derive(Meta) */
       export interface User { id: number }`,
      strict
    );
    expect(errors).toEqual([expect.stringMatching(/Meta/)]);
    expect(code).not.toContain("namespace User");
  });

  it("a `Read` where the type only has a `Codec` is derived in place, with TS9009", () => {
    const { code, errors, warnings } = expand(
      `${IMPORTS}
       /** @derive(Codec) */
       export interface User { id: number }
       export const all = [summon<Read<User>>()];`,
      strict
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/Read<User>/)]);
    expect(code).not.toContain("all = [User.Codec]");
  });

  it("a generic type is, for one use of it", async () => {
    const { exports } = await run(`
      ${IMPORTS}
      import { derived } from "typesugar";
      export interface Page<A> { items: A[]; first: A }
      /** @impl */
      export const readPage: Read<Page<string>> = derived<Read<Page<string>>>();
    `);
    const read = exports.readPage as unknown as Read<unknown>;
    expect(read.read({ items: ["a"], first: "a" })).toEqual({ items: ["a"], first: "a" });
  });
});
