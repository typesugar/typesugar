/**
 * A labeled block is expanded wherever a statement can stand, not only
 * directly in a block or a file (PEP-070 Wave 0). After `if (c)`, in a loop
 * with no braces, in a `case` clause and under another label, `match: switch`
 * ran as a plain switch and `seq:` stayed in the output, with no error.
 * Every assertion about a result runs the output.
 */
import { describe, it, expect } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { transformCode } from "@typesugar/transformer";
import * as contracts from "@typesugar/contracts";
import "@typesugar/contracts/macros";
import { transformAndRun } from "./match-exec-helpers.js";

const HEADER = `import "@typesugar/std/syntax/match";
import "@typesugar/std/syntax/do";
type S = { k: "a"; r: number } | { k: "b" };
`;
const A = { k: "a", r: 7 };
const B = { k: "b" };

type Fn = (...args: unknown[]) => unknown;

/** `f(on, x, log)` with `body`, run from the output. */
function f(body: string): Fn {
  const r = transformAndRun(
    `${HEADER}export function f(on: boolean, x: S, log: unknown[]): unknown {\n${body}\n}\n`
  );
  expect(r.errors).toEqual([]);
  expect(r.runError).toBeUndefined();
  return r.exports.f as Fn;
}

const fileName = path.join(path.dirname(fileURLToPath(import.meta.url)), "__label_positions.ts");
const transform = (code: string) => transformCode(code, { fileName });

const MATCH = `match: switch (x) { case { k: "a", r }: return r; case { k: "b" }: return "b"; }`;

describe("match: switch where the grammar takes one statement", () => {
  it.each([
    ["after if", `if (on) ${MATCH}\nreturn "off";`],
    ["after else", `if (!on) return "off"; else ${MATCH}`],
    ["after else if", `if (!on) return "off"; else if (on) ${MATCH}\nreturn "end";`],
    ["in for", `for (let i = 0; on && i < 1; i++) ${MATCH}\nreturn "off";`],
    ["in for-of", `for (const _ of on ? [1] : []) ${MATCH}\nreturn "off";`],
    ["in for-in", `for (const _ in on ? { p: 1 } : {}) ${MATCH}\nreturn "off";`],
    ["in while", `while (on) ${MATCH}\nreturn "off";`],
    ["under another label", `if (!on) return "off";\nouter: ${MATCH}`],
    ["under both", `if (on) outer: ${MATCH}\nreturn "off";`],
    ["in a case", `switch (on) { case true: ${MATCH} }\nreturn "off";`],
    ["in default", `switch (on) { case false: return "off"; default: ${MATCH} }`],
    ["after if, in a case", `switch (1 as number) { case 1: if (on) ${MATCH} }\nreturn "off";`],
  ])("%s", (_, body) => {
    const run = f(body);
    expect([run(true, A), run(true, B), run(false, A)]).toEqual([7, "b", "off"]);
  });

  it("in do, whose body runs before the condition", () => {
    expect(f(`do ${MATCH} while (on);`)(false, A)).toBe(7);
  });

  it("directly in a case of another match: switch, and in its default", () => {
    const run = f(`
  const y: S = on ? { k: "a", r: 1 } : { k: "b" };
  match: switch (x) {
    case { k: "a", r }:
      match: switch (y) { case { k: "a", r: s }: return [r, s]; case { k: "b" }: return [r]; }
    default:
      match: switch (y) { case { k: "a", r }: return r; case { k: "b" }: return "both b"; }
  }`);
    expect([run(true, A), run(false, A), run(true, B), run(false, B)]).toEqual([
      [7, 1],
      [7],
      1,
      "both b",
    ]);
  });

  it("leaves break and continue to what they named", () => {
    const run = f(`
  outer: match: switch (x) {
    case { k: "a", r }: if (on) break outer; log.push(r); break;
    case { k: "b" }: break;
  }
  for (const n of [1, 2, 3]) match: switch (x) {
    case { k: "a", r }: if (n === 2) continue; log.push(n + r); break;
    case { k: "b" }: log.push(-n);
  }
  return log;`);
    expect(run(true, A, [])).toEqual([8, 10]);
    expect(run(false, A, [])).toEqual([7, 8, 10]);
    expect(run(true, B, [])).toEqual([-1, -2, -3]);
  });

  it("expands a switch once that `break match` leaves", () => {
    const LEAVE = `match: switch (x) {
      case { k: "a", r }: if (on) break match; log.push(r); break;
      case { k: "b" }: log.push("b");
    }`;
    const run = f(
      `
  if (log.length === 0) LEAVE
  switch (log.length) { case 0: LEAVE }
  outer: LEAVE
  return log;`.replaceAll("LEAVE", LEAVE)
    );
    expect(run(true, A, [])).toEqual([]);
    expect(run(false, A, [])).toEqual([7, 7]);
    expect(run(true, B, [])).toEqual(["b", "b"]);
  });

  it.each([
    ["with no braces", ""],
    ["in braces", "{}"],
  ])("in a function that another macro rebuilds first, %s", (_, braces) => {
    const [open = "", close = ""] = braces;
    const run = (code: string, ...args: unknown[]) => {
      const modules = { "@typesugar/contracts": contracts, "@typesugar/contracts/syntax": {} };
      const r = transformAndRun(code, { modules });
      expect(r.errors).toEqual([]);
      expect(r.runError).toBeUndefined();
      return (r.exports.f as Fn)(...args);
    };
    const checked = `import "@typesugar/contracts/syntax";
${HEADER}export function f(x: S): number {
  let n = 0;
  for (const i of [1, 2]) ${open} match: switch (x.k) {
    case "a": assert: { i > 0; } n += i; break;
    case "b": n -= i;
  } ${close}
  return n;
}`;
    expect([run(checked, A), run(checked, B)]).toEqual([3, -3]);

    const recursive = `import { tailrec } from "@typesugar/macros";
${HEADER}/** @tailrec */
export function f(x: S, n: number, sum: number): number {
  if (n > 0) ${open} match: switch (x.k) {
    case "a": return f(x, n - 1, sum + n);
    case "b": return f(x, n - 1, sum - n);
  } ${close}
  return sum;
}`;
    expect([run(recursive, A, 2, 0), run(recursive, B, 2, 0)]).toEqual([3, -3]);
  });

  it("reports a missing variant there, once", () => {
    const { errors } = transformAndRun(
      `${HEADER}export function f(on: boolean, x: S): void { if (on) match: switch (x) { case { k: "a" }: return; } }`
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9226");
  });
});

describe("a case clause with labels in it", () => {
  it("is no scope of its own: it falls through, and the next case sees its variables", () => {
    const run = f(`
  switch (on) {
    case true:
      let seen = "first";
      match: switch (x) { case { k: "a", r }: log.push(r); break; case { k: "b" }: log.push("b"); }
      log.push(seen);
    case false:
      if (on) log.push(seen + " again");
      log.push("second");
  }
  return log;`);
    expect(run(true, A, [])).toEqual([7, "first", "first again", "second"]);
    expect(run(false, A, [])).toEqual(["second"]);
  });

  it("still has the macros in its value expanded", () => {
    const r = transformAndRun(`import { match } from "@typesugar/std";
${HEADER}export function f(size: string, n: number, x: S): unknown {
  switch (size) {
    case match(n).case(0).then("none").else("some"): ${MATCH}
    default: return "default";
  }
}`);
    expect(r.errors).toEqual([]);
    const run = r.exports.f as Fn;
    expect([run("some", 3, A), run("none", 0, B), run("none", 3, A)]).toEqual([7, "b", "default"]);
  });

  it("runs a comprehension with its yield:, which discards the value", () => {
    const r = transformAndRun(`${HEADER}export function f(n: number, log: unknown[]): unknown {
  switch (n) {
    case 1:
      seq: { a << [1, 2]; b << [a, a * 10]; }
      yield: { log.push(b) }
    default:
      log.push("end");
  }
  return log;
}`);
    expect(r.errors).toEqual([]);
    expect(r.warnings.filter((w) => w.includes("TS9222"))).toHaveLength(1);
    expect((r.exports.f as Fn)(1, [])).toEqual([1, 10, 2, 20, "end"]);
    expect((r.exports.f as Fn)(2, [])).toEqual(["end"]);
  });
});

describe("a comprehension with no braces round it", () => {
  const loop = (statement: string) =>
    `${HEADER}export function f(on: boolean, log: unknown[]): unknown { ${statement} return log; }`;
  const SEQ = `seq: { a << [1, 2]; } yield: { log.push(a) }`;

  it.each([
    ["if", `if (on) ${SEQ}`],
    ["else", `if (!on) log.push(0); else ${SEQ}`],
    ["for", `for (const _ of [1]) ${SEQ}`],
    ["a label", `outer: ${SEQ}`],
    ["a label in an if", `if (on) outer: ${SEQ}`],
    ["an if in a case", `switch (on) { case true: if (on) ${SEQ} }`],
    ["two branches", `if (on) seq: { a << [1]; } else ${SEQ}`],
    ["an if, with no braces of its own", `if (on) seq: { a << [1]; } yield: log.push(a);`],
  ])("says that yield: is not in the %s", (_, statement) => {
    const { errors, warnings } = transformAndRun(loop(statement));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("'yield:' is not part of the 'seq:' block before it");
    expect(errors[0]).toContain("Put braces round both");
    expect(warnings).toEqual([]);
  });

  it("works with braces, and par: and a renamed label say the same", () => {
    const braced = transformAndRun(loop(`if (on) { ${SEQ} }`));
    expect(braced.errors).toEqual([]);
    expect((braced.exports.f as Fn)(true, [])).toEqual([1, 2]);

    const par = transformAndRun(loop(`if (on) ${SEQ.replace("seq", "par")}`));
    expect(par.errors).toEqual([expect.stringContaining("not part of the 'par:' block")]);
    const renamed = transformAndRun(
      loop(`if (on) ${SEQ.replace("seq", "chain")}`).replace(
        `import "@typesugar/std/syntax/do"`,
        `import { seq as chain } from "@typesugar/std/syntax/do"`
      )
    );
    expect(renamed.errors).toEqual([expect.stringContaining("not part of the 'chain:' block")]);
  });

  it("takes a loop with a continuation's label for a loop", () => {
    const { errors, exports } = transformAndRun(
      loop(
        `if (on) seq: { a << [log.push(0)]; } pure: for (const i of [1, 2]) { log.push(i); continue pure; }`
      )
    );
    expect(errors).toEqual([]);
    expect((exports.f as Fn)(true, [])).toEqual([0, 1, 2]);
  });

  it("reports what is wrong in the block once", () => {
    const errorsOf = (statement: string) => transformAndRun(loop(statement)).errors;
    const braced = errorsOf(`if (on) { seq: { a << [1]; [a] } }`);
    expect(braced.length).toBeGreaterThan(0);
    expect(errorsOf(`if (on) seq: { a << [1]; [a] }`)).toEqual(braced);
    expect(errorsOf(`switch (on) { case true: seq: { a << [1]; [a] } }`)).toEqual(braced);
  });
});

describe("labels that are not a macro's", () => {
  it("leaves a file with ordinary labels in these places as it was", () => {
    const code = `import "@typesugar/std/syntax/match";
import "@typesugar/std/syntax/do";
export function f(n: number): number {
  switch (n) {
    case 1:
      outer: for (;;) { for (;;) break outer; }
    default:
      if (n > 1) match: for (;;) break match;
      if (n > 2) all: for (;;) break all;
      a: b: for (const i of [1]) { if (i) continue a; }
  }
  return n;
}
`;
    const result = transform(code);
    expect(result.changed).toBe(false);
    expect(result.code).toBe(code);
    expect(result.diagnostics).toEqual([]);
  });

  it("leaves the label alone where macros are off", () => {
    const { code, diagnostics } = transform(`import "@typesugar/std/syntax/match";
import "@typesugar/std/syntax/do";
export function f(on: boolean, n: number): string {
  "use no typesugar";
  if (on) match: switch (n) { case 1: return "one"; }
  if (on) seq: { n; } yield: { n; }
  switch (n) { case 2: match: switch (n) { case 2: return "two"; } }
  return "";
}
`);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("if (on) match: switch (n)");
    expect(code).toContain("if (on) seq: { n; } yield: { n; }");
    expect(code).toContain("case 2: match: switch (n)");
  });

  it("hints once at a label that the file does not import", () => {
    const hints = (statement: string) =>
      transform(`export function f(on: boolean, n: number, a: number[]): void { ${statement} }`)
        .diagnostics.filter((d) => d.code === 9224)
        .map((d) => d.start);
    const label = (statement: string) => [
      `export function f(on: boolean, n: number, a: number[]): void { `.length +
        statement.indexOf("match"),
    ];
    for (const statement of [
      `if (on) match: switch (n) { case 1: }`,
      `while (on) match: switch (n) { case 1: }`,
      `switch (n) { case 1: match: switch (n) { case 1: } }`,
      `outer: match: switch (n) { case 1: }`,
    ]) {
      expect(hints(statement), statement).toEqual(label(statement));
    }
  });
});
