/** What the SQL text scanner decides: trailing comments, RETURNING, rows, and warnings. */
import { describe, it, expect } from "vitest";
import {
  Fragment,
  TypedFragment,
  Write,
  andTyped,
  orTyped,
  setTyped,
  sql,
  valuesManyTyped,
} from "../src/index.js";
import { hasReturning, returnsRows, scanSql } from "../src/sql-text.js";
import { expand } from "./expand-helper.js";

describe("scanSql", () => {
  it.each([
    ["a -- b", true],
    ["a -- b\n", false],
    ["'-- x'", false],
    ['"-- x"', false],
    ["/* -- */ a", false],
    ["$q$ -- $q$", false],
    ["'it''s' -- done", true],
    ["/* a /* -- b */ -- c */", false],
    ["/* never nested /* */ -- d", true],
    ["a # b", true],
    ["a # it's b", true],
    ["a # b\n", false],
    ["a #- b", true],
    ["E'\\' -- ' a", false],
  ])("%j ends in a line comment: %s", (text, ends) => {
    expect(scanSql(text).endsInLineComment).toBe(ends);
  });

  it("finds RETURNING only in code", () => {
    expect(hasReturning("INSERT INTO t VALUES (1) returning id")).toBe(true);
    expect(hasReturning("INSERT INTO t VALUES ('returning customer')")).toBe(false);
    expect(hasReturning("UPDATE t SET a = E'\\'(' RETURNING id")).toBe(true);
    expect(hasReturning('UPDATE t SET "returning" = 1 -- RETURNING')).toBe(false);
    expect(hasReturning("DELETE FROM t /* x /* y */ RETURNING */")).toBe(false);
    expect(hasReturning("DELETE FROM t WHERE a = $x$ RETURNING $x$")).toBe(false);
  });

  it("a RETURNING in a CTE is not the statement's own", () => {
    const text = "WITH d AS (DELETE FROM a RETURNING id) INSERT INTO b SELECT id FROM d";
    expect(hasReturning(text)).toBe(false);
    expect(returnsRows(text)).toBe(false);
    expect(hasReturning(`${text} RETURNING id`)).toBe(true);
  });

  it("reads long and unclosed input in linear time", () => {
    const long = "x".repeat(20_000_000);
    expect(scanSql(`'${long}'`).code).toBe(" ");
    expect(scanSql("/* ".repeat(200_000)).endsInLineComment).toBe(false);
  });

  it.each([
    ["SELECT 1", true],
    ["WITH x AS (SELECT 1) SELECT * FROM x", true],
    ["WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x", true],
    ["WITH x AS (SELECT 1) DELETE FROM t", false],
    ["WHERE id IN (SELECT 1)", false],
    ["INSERT INTO t VALUES ('returning')", false],
  ])("%j gives rows: %s", (text, rows) => {
    expect(returnsRows(text)).toBe(rows);
  });
});

describe("combinators given nothing to combine", () => {
  it("or, set and values throw instead of rendering half a clause", () => {
    expect(() => Fragment.or([])).toThrow(/at least one/);
    expect(() => Fragment.or([Fragment.empty])).toThrow(/at least one/);
    expect(() => orTyped()).toThrow(/at least one/);
    expect(() => Fragment.set({})).toThrow(/at least one/);
    expect(() => Fragment.set({ a: undefined })).toThrow(/at least one/);
    expect(() => Fragment.values([])).toThrow(/at least one/);
    const write = Write.make<{ a?: number }>(["a"], [(v) => v.a], ["a"]);
    expect(() => valuesManyTyped(write, [])).toThrow(/at least one/);
    expect(() => setTyped(write, {})).toThrow(/at least one/);
  });

  it("and gives the empty fragment", () => {
    expect(Fragment.and([Fragment.empty]).text).toBe("");
    expect(andTyped().query.text).toBe("");
  });

  it("set takes [name, value] pairs, for a name that needs quoting", () => {
    const set = Fragment.set([
      [Fragment.ident("order"), 1],
      ["b", undefined],
      ["c", "x"],
    ]);
    expect(set.render("mysql")).toEqual({ text: "SET `order` = ?, c = ?", params: [1, "x"] });
    expect(() => Fragment.set([['"order"', 1]])).toThrow(/Unsafe SQL column name/);
  });

  it("set skips undefined and keeps null", () => {
    expect(Fragment.set({ a: undefined, b: null }).query).toEqual({
      text: "SET b = $1",
      params: [null],
    });
  });
});

describe("a trailing -- comment", () => {
  const commented = sql`a = ${1} -- why`;
  const typed = new TypedFragment<[number], void>(commented.segments, commented.params);

  it("is closed before anything that follows it", () => {
    expect(commented.append(sql`AND b`).text).toBe("a = $1 -- why\nAND b");
    expect(commented.parens().text).toBe("(a = $1 -- why\n)");
    expect(andTyped(typed, typed).query.text).toBe("(a = $1 -- why\n) AND (a = $2 -- why\n)");
    expect(new Fragment(["", " AND b"], [commented as never]).text).toBe("a = $1 -- why\n AND b");
  });

  it("is closed when the next thing is another fragment or a parameter", () => {
    const c = Fragment.raw("a = 1 -- note");
    const next = Fragment.raw("AND b");
    expect(sql`${c}${next}`.text).toBe("a = 1 -- note\nAND b");
    expect(sql`${c}${Fragment.empty}${next}`.text).toBe("a = 1 -- note\nAND b");
    expect(sql`${c}${5}`.text).toBe("a = 1 -- note\n$1");
    expect(sql`${c}${sql`${5}`}`.text).toBe("a = 1 -- note\n$1");
    expect(new Fragment(["", "", ""], [c as never, next as never]).text).toBe(
      "a = 1 -- note\nAND b"
    );
    expect(new Fragment(["", "", ""], [c as never, 5]).text).toBe("a = 1 -- note\n$1");
  });

  it("is found however deep it is nested", () => {
    const nest = (f: Fragment) => new Fragment(["", ""], [f as never]);
    const deep = nest(nest(Fragment.raw("a = 1 -- note")));
    expect(deep.append(Fragment.raw("AND b")).text).toBe("a = 1 -- note\nAND b");
    expect(deep.parens().text).toBe("(a = 1 -- note\n)");
  });

  it("a MySQL # comment is closed too", () => {
    expect(Fragment.raw("a # note").append(Fragment.raw("AND b")).render("mysql").text).toBe(
      "a # note\nAND b"
    );
  });

  it("changes nothing when -- is not a comment", () => {
    expect(sql`a = '--'`.append(sql`AND b`).text).toBe("a = '--' AND b");
  });
});

describe("Fragment.toString", () => {
  it("shows a bigint parameter", () => {
    expect(new Fragment(["a = ", ""], [5n as never]).toString()).toBe('Fragment(a = $1, ["5n"])');
  });
});

describe("macro output", () => {
  it("sql$ types the rows of a WITH ... SELECT", () => {
    const { code } = expand(`
      import { sql$ } from "@typesugar/sql";
      export const a = sql$\`WITH x AS (SELECT 1 AS n) SELECT n FROM x\`;
      export const b = sql$\`INSERT INTO notes (body) VALUES ('returning customer')\`;
    `);
    const out = code.replace(/\s+/g, "");
    expect(out).toContain("a=__typed_sql_build<[],Record<string,unknown>>");
    expect(out).toContain("b=__typed_sql_build<[],void>");
  });

  it("sql$ types the parameters of a whenTyped(...) interpolation", () => {
    const { code } = expand(
      `
      import { emptyTyped, sql$, whenTyped, type TypedFragment } from "@typesugar/sql";
      declare const on: boolean;
      declare const byName: TypedFragment<[string], void>;
      const cond = whenTyped(on, byName);
      // The checker reads sql$'s declared type, so a fragment made with it has unknown[] params.
      const inferred = whenTyped(on, sql$\`a = \${"x"}\`);
      export const r = sql$\`SELECT \${1} WHERE \${inferred}\`;
      export const none = sql$\`SELECT \${1} \${emptyTyped}\`;
      export const q = sql$\`SELECT \${1} WHERE \${cond}\`;
      export const mixed = sql$\`SELECT \${on ? sql$\`1\` : 2}\`;
    `,
      { strict: true }
    );
    const out = code.replace(/\s+/g, "");
    expect(out).toMatch(
      /q=__typed_sql_build<\[number,\.\.\.\(?(\[string\]\|readonly\[\]|readonly\[\]\|\[string\])\)?\]/
    );
    expect(out).toMatch(
      /r=__typed_sql_build<\[number,\.\.\.\(?(unknown\[\]\|readonly\[\]|readonly\[\]\|unknown\[\])\)?\]/
    );
    expect(out).toContain("none=__typed_sql_build<[number,...readonly[]]");
    expect(out).toContain("mixed=__typed_sql_build<[...unknown[]]");
  });

  it.each(["sql", "sql$"])("%s warns about unbalanced text, not about literals", (tag) => {
    const { warnings } = expand(`
      import { ${tag} } from "@typesugar/sql";
      export const bad = ${tag}\`SELECT (1\`;
    `);
    expect(warnings.join("\n")).toMatch(/SQL warning: Unbalanced parentheses/);
    const ok = expand(`
      import { ${tag} } from "@typesugar/sql";
      export const a = ${tag}\`SELECT ':(' || '--' || \${1}\`;
    `);
    expect(ok.warnings.join("\n")).not.toMatch(/SQL warning/);
  });
});
