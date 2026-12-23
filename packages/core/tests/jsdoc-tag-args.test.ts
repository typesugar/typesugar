/**
 * The literal arguments of a JSDoc tag: what each written list reads as, and
 * where in the file a list that can't be passed is reported.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { printNode, readJSDocTagArguments } from "../src/index.js";

function read(comment: string) {
  const text = `${comment}\nfunction f() {}\n`;
  const file = ts.createSourceFile("t.ts", text, ts.ScriptTarget.Latest, true);
  const [tag] = ts.getJSDocTags(file.statements[0]!);
  const { args, written, problem, end } = readJSDocTagArguments(tag!);
  return {
    args: args.map((a) => printNode(a, file).replace(/\s+/g, " ")),
    written,
    after: end && text.slice(end, end + 5),
    problem: problem?.message,
    at: problem && text.slice(problem.at.pos, problem.at.end),
  };
}

describe("literal arguments of a JSDoc tag", () => {
  it.each([
    ['@m("a")', ['"a"']],
    ["@m('a')", ['"a"']],
    ["@m(`a`)", ['"a"']],
    ['@m("a", 2, true, false)', ['"a"', "2", "true", "false"]],
    ["@m(-1.5, 0x10, 1_000)", ["-1.5", "16", "1000"]],
    ['@m({ a: 1, "b-c": [true, -2], default: { d: "x" }, 3: 4 })', null],
    ["@m([], {})", ["[]", "{}"]],
    ['@m("a",)', ['"a"']],
    ["@m()", []],
    // The comment's own text rules don't reach into a string.
    ['@m("a @b {@link c} ) */ d")'.replace("*/ ", ""), ['"a @b {@link c} ) d"']],
    ['@m("\\"q\\" \\u0041")', ['"\\"q\\" A"']],
    ['@m("a") and (more, text)', ['"a"']],
    ['@m ("a")', ['"a"']],
  ])("reads %s", (tag, expected) => {
    const found = read(`/** ${tag} */`);
    expect(found.problem).toBeUndefined();
    expect(found.written).toBe(true);
    expect(found.args).toEqual(
      expected ?? ['{ a: 1, "b-c": [true, -2], default: { d: "x" }, 3: 4 }']
    );
  });

  it("says where the list ends", () => {
    expect(read('/** @m("a", [1], { b: ")" }) then text */').after).toBe(" then");
  });

  it("reads a list over several lines, with and without the leading star", () => {
    const list = ["@m(", "", '  "a",', "  { b: 1,", "    c: -2 }", ") text"];
    for (const prefix of [" * ", " *", "   "]) {
      const found = read(`/**\n${list.map((l) => prefix + l).join("\n")}\n */`);
      expect(found.args, prefix).toEqual(['"a"', "{ b: 1, c: -2 }"]);
    }
  });

  it.each([
    "@m of the change",
    "@m",
    "@m, unless (x)",
    "@m (see below)",
    "@m (no input) or output",
    "@m - (a, b)",
    "@m function",
    '@m "a"',
  ])("takes %s as description", (tag) => {
    expect(read(`/** ${tag} */`)).toEqual({ args: [], written: false });
  });

  it.each([
    ["@m(debug)", "debug", /quote it: "debug"/],
    ["@m(a.b)", "a.b", /isn't one/],
    ["@m(f(1, 2), 3)", "f(1, 2)", /isn't one/],
    ["@m((a, b) => a + b)", "(a, b) => a + b", /isn't one/],
    ["@m(`a${b}c`, 1)", "`a${b}c`", /isn't one/],
    ["@m(`a${{ b: `}${c})` }}, d`, 1)", "`a${{ b: `}${c})` }}, d`", /isn't one/],
    ['@m("a" + "b")', '"a" + "b"', /isn't one/],
    ["@m(1, undefined)", "undefined", /isn't one\. For any/],
    ["@m(null)", "null", /isn't one\. For any/],
    ["@m(10n)", "10n", /isn't one/],
    ["@m(+1)", "+1", /isn't one/],
    ["@m(-x)", "-x", /isn't one/],
    ["@m(1a)", "1a", /isn't one/],
    ["@m({ a: 1, b: c })", "c", /isn't one/],
    ["@m({ a })", "a", /isn't one/],
    ["@m({ ...a })", "...a", /isn't one/],
    ["@m({ [a]: 1 })", "[a]: 1", /isn't one/],
    ["@m([1, g()])", "g()", /isn't one/],
    ["@m(1,, 2)", ",", /argument is missing/],
    ['@m("a"', "@m", /doesn't end/],
    ['@m("a)', "@m", /doesn't end/],
    ["@m([1, 2)", null, /./],
  ])("reports %s", (tag, at, message) => {
    const found = read(`/** Text.\n * ${tag} */`);
    expect(found.args).toEqual([]);
    expect(found.problem).toMatch(message);
    if (at !== null) expect(found.at).toBe(at);
  });

  it("reports a string over several lines, which would hold the comment's stars", () => {
    expect(read("/**\n * @m(`a\n * b`)\n */").problem).toMatch(/isn't one/);
  });
});
