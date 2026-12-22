/** Which tags and types the SQL macros treat as theirs: decided by declaration, not by name. */
import * as path from "path";
import { fileURLToPath } from "url";
import { describe, it, expect } from "vitest";
import { type Read, Transactor, ConnectionIO, type Write } from "../src/index.js";
import { expand, expandAndRun } from "./expand-helper.js";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("another library's `sql` tag", () => {
  it.each(["sql", "sql$"])("an imported %s from another module is left alone", (tag) => {
    const { code, errors } = expand(
      `
      import { ${tag} } from "other-sql";
      import { ConnectionIO } from "@typesugar/sql";
      export const q = ${tag}\`SELECT \${1}\`;
      export const c = ConnectionIO.unit;
    `,
      {
        files: {
          [path.join(here, "node_modules/other-sql/index.d.ts")]:
            `export declare function ${tag}(s: TemplateStringsArray, ...v: unknown[]): { other: true };`,
        },
      }
    );
    expect(errors).toEqual([]);
    expect(code).toContain(`= ${tag}\`SELECT \${1}\``);
    expect(code).not.toContain("sql_build");
  });

  it("ours still expands when renamed or re-exported by a local module", () => {
    const { code, errors } = expand(
      `
      import { sql as q } from "@typesugar/sql";
      import { sql$ } from "./db.js";
      export const a = q\`SELECT \${1}\`;
      export const b = sql$\`SELECT \${1}\`;
    `,
      { files: { [path.join(here, "db.ts")]: `export { sql$ } from "@typesugar/sql";` } }
    );
    expect(errors).toEqual([]);
    expect(code).toContain("__sql_build([");
    expect(code).toContain("__typed_sql_build<[");
  });
});

describe("a JSDoc @derive tag that may be another tool's", () => {
  it("is left alone in a file that doesn't import the derive", () => {
    const { code, errors } = expand(`
      import { sql } from "@typesugar/sql";
      /** @derive(Read) */
      export interface User { id: number; tags: Map<string, string> }
      export const ReadUser = 1;
    `);
    expect(errors).toEqual([]);
    expect(code.match(/ReadUser/g)).toHaveLength(1);
  });
});

describe("derived field types", () => {
  it("supports Buffer", async () => {
    const { exports } = await expandAndRun(
      `
      import { Read, type Write } from "@typesugar/sql";
      /** @derive(Read, Write) */
      export interface Blob1 { data: Buffer; thumb: Buffer | null }
    `,
      { strict: true }
    );
    const data = Buffer.from([1, 2]);
    expect((exports.ReadBlob1 as Read<unknown>).read({ data, thumb: null })).toEqual({
      data,
      thumb: null,
    });
  });

  it("rejects a user type that shares a built-in's name", () => {
    const { errors } = expand(`
      import { Read } from "@typesugar/sql";
      class Date { constructor(readonly day: string) {} }
      /** @derive(Read) */
      export interface Visit { at: Date }
    `);
    expect(errors.join("\n")).toMatch(/field 'at': unsupported type 'Date'/);
  });

  it("writes NULL for an omitted `Date | null` field", async () => {
    const { exports } = await expandAndRun(
      `
      import { Read, type Write } from "@typesugar/sql";
      /** @derive(Write) */
      export interface Ev { id: number; at?: Date | null }
    `,
      { strict: true }
    );
    expect((exports.WriteEv as Write<unknown>).write({ id: 1 })).toEqual([1, null]);
  });
});

describe("generic types", () => {
  it.each(["Read", "Write", "Codec", "Meta"])("@derive(%s) rejects a generic type", (name) => {
    const { errors } = expand(`
      import { ${name} } from "@typesugar/sql";
      /** @derive(${name}) */
      export interface Page<T> { id: number }
    `);
    expect(errors.join("\n")).toMatch(
      new RegExp(`@derive\\(${name}\\) can't derive a generic type: 'Page' .*'T'`)
    );
  });

  it("accepts a type whose parameters all have defaults", async () => {
    const { exports } = await expandAndRun(`
      import { Read } from "@typesugar/sql";
      /** @derive(Read) */
      export interface Tagged<T = string> { id: number }
    `);
    expect((exports.ReadTagged as Read<unknown>).read({ id: 1 })).toEqual({ id: 1 });
  });
});

describe("sql$ interpolation of a user class named Fragment", () => {
  it("binds it as one value", () => {
    const { code } = expand(`
      import { sql$, Fragment as F, sql } from "@typesugar/sql";
      class Fragment { x = 1 }
      const mine = new Fragment();
      const theirs: F = sql\`a = \${1}\`;
      export const a = sql$\`WHERE x = \${mine}\`;
      export const b = sql$\`WHERE \${theirs}\`;
    `);
    const out = code.replace(/\s+/g, "");
    expect(out).toContain("a=__typed_sql_build<[Fragment],void>");
    expect(out).toContain("b=__typed_sql_build<[...unknown[]],void>");
  });
});

describe("do-notation over ConnectionIO", () => {
  it("let: chains programs with the package's own FlatMap instance", async () => {
    const source = `
      import "@typesugar/std/syntax/do";
      import { sql, ConnectionIO } from "@typesugar/sql";
      const balance = (id: number) =>
        ConnectionIO.query(sql\`SELECT balance FROM accounts WHERE id = \${id}\`.toQuery<{ balance: number }>());
      const add = (id: number, n: number) =>
        ConnectionIO.execute(sql\`UPDATE accounts SET balance = balance + \${n} WHERE id = \${id}\`.toUpdate());
      export const transfer = (from: number, to: number, amount: number) =>
        let: {
          row << balance(from);
          taken << add(from, -Math.min(amount, row!.balance));
          given << add(to, Math.min(amount, row!.balance));
        }
        yield: {
          taken + given;
        }
    `;
    const { exports } = await expandAndRun(source, { strict: true });
    const log: unknown[] = [];
    const xa = Transactor.fromConnection({
      query: async (text, params) => (log.push(text, params), [{ balance: 70 }]),
      execute: async (text, params) => (log.push(text, params), 1),
      begin: async () => void log.push("BEGIN"),
      commit: async () => void log.push("COMMIT"),
      rollback: async () => void log.push("ROLLBACK"),
    });
    const transfer = exports.transfer as (a: number, b: number, n: number) => ConnectionIO<number>;
    expect(await xa.transact(transfer(1, 2, 100))).toBe(2);
    expect(log).toEqual([
      "BEGIN",
      "SELECT balance FROM accounts WHERE id = $1",
      [1],
      "UPDATE accounts SET balance = balance + $1 WHERE id = $2",
      [-70, 1],
      "UPDATE accounts SET balance = balance + $1 WHERE id = $2",
      [70, 2],
      "COMMIT",
    ]);
  });
});
