/**
 * PEP-066 Wave 1: any labeled-block macro with `expandExpression` works in
 * expression position, under whatever name the file imports its label, with
 * no code in the macro about positions, slots or tags.
 *
 * `sum: { a; b; }` is a test-only third-party macro: the sum of the block's
 * expression statements, times an optional `scaled: { n }` continuation.
 */
import { describe, it, expect, beforeAll } from "vitest";
import * as ts from "typescript";
import "@typesugar/std/macros";
import { transformCode } from "@typesugar/transformer";
import {
  defineLabeledBlockMacro,
  globalRegistry,
  type LabeledBlockMacro,
  type MacroContext,
} from "@typesugar/core";
import { mayContainLabelExpression } from "../src/label-expression-gate.js";

const SUM = "@pep066-w1/sum/syntax";
const OTHER = "@pep066-w1/other/syntax";

const only = (s: ts.Statement) => (s as ts.ExpressionStatement).expression;

function sumOf(
  ctx: MacroContext,
  main: ts.LabeledStatement,
  continuation: ts.LabeledStatement | undefined
): ts.Expression | undefined {
  const { factory } = ctx;
  const statements = (main.statement as ts.Block).statements;
  if (statements.length === 0) {
    ctx.reportError(main, "sum: needs a term");
    return undefined;
  }
  if (statements.some((s) => ts.isDebuggerStatement(s))) return undefined; // silent: a macro bug
  if (statements.some((s) => ts.isThrowStatement(s))) throw new Error("sum exploded");
  const total = statements
    .map(only)
    .reduce((a, b) => factory.createBinaryExpression(a, ts.SyntaxKind.PlusToken, b));
  return continuation
    ? factory.createBinaryExpression(
        factory.createParenthesizedExpression(total),
        ts.SyntaxKind.AsteriskToken,
        only((continuation.statement as ts.Block).statements[0])
      )
    : total;
}

const define = (macro: Omit<LabeledBlockMacro, "kind">) =>
  globalRegistry.register(defineLabeledBlockMacro(macro));

beforeAll(() => {
  define({
    name: "pep066Sum",
    label: "sum",
    continuationLabels: ["scaled"],
    syntaxModule: SUM,
    expandExpression: sumOf,
  });
  // Another package's `sum:`.
  define({
    name: "pep066OtherSum",
    label: "sum",
    syntaxModule: OTHER,
    expandExpression: (ctx) => ctx.factory.createIdentifier("otherSum"),
  });
  define({
    name: "pep066Both",
    label: "both",
    syntaxModule: "@pep066-w1/both/syntax",
    expand: (ctx) => ctx.factory.createExpressionStatement(ctx.factory.createIdentifier("asStmt")),
    expandExpression: (ctx) => ctx.factory.createIdentifier("asValue"),
  });
  define({
    name: "pep066Plain",
    label: "plain",
    syntaxModule: "@pep066-w1/plain/syntax",
    expand: (_ctx, main) => main.statement,
  });
});

let n = 0;
function run(body: string, imports = `import "${SUM}";`) {
  const source = `${imports}\n${body}\n`;
  const r = transformCode(source, { fileName: `pep066-w1-${n++}.ts` });
  return { ...r, source, errors: r.diagnostics.filter((d) => d.severity === "error") };
}
function ok(body: string, imports?: string): string {
  const r = run(body, imports);
  expect(r.errors).toEqual([]);
  expect(r.code).not.toContain("__labelvalue_");
  return r.code;
}

describe("a third-party label in expression position", () => {
  it.each([
    ["const initializer", "const r = sum: { 1; 2; }", /const r = 1 \+ 2;/],
    ["const with a type", "const r: number = sum: { 1; 2; }", /const r: number = 1 \+ 2;/],
    ["exported const", "export const r = sum: { 1; 2; }", /export const r = 1 \+ 2;/],
    ["let initializer", "let r = sum: { 1; 2; }", /let r = 1 \+ 2;/],
    ["arrow body", "const f = (x: number) => sum: { x; 2; }", /=> x \+ 2/],
    ["arrow body on the next line", "const f = (x: number) =>\n  sum: { x; 2; }", /=> x \+ 2/],
    ["return", "function f(x: number) { return sum: { x; 2; } }", /return x \+ 2;/],
    [
      "return, next line",
      "function f(x: number) {\n  return\n  sum: { x; 2; }\n}",
      /return x \+ 2;/,
    ],
    ["export default", "export default sum: { 1; 2; }", /export default 1 \+ 2;/],
    ["comments around the label", "const r = /* a */ sum /* b */ : { 1; 2; }", /1 \+ 2;/],
  ])("%s", (_name, body, expected) => {
    expect(ok(body)).toMatch(expected);
  });

  it("passes the macro its continuation", () => {
    expect(ok("const r = sum: { 1; 2; } scaled: { 3 }")).toMatch(/const r = \(1 \+ 2\) \* 3;/);
  });

  it("a continuation of another macro is not taken", () => {
    // `yield:` is do-notation's; here it is an ordinary label after the sum.
    const code = ok("const r = sum: { 1; 2; }\nscaledNot: { r; }");
    expect(code).toMatch(/const r = 1 \+ 2;\s*scaledNot: \{/);
  });

  it("works more than once in one scope, and nested through a function", () => {
    const code = ok(
      "const a = sum: { 1; 2; }\nconst b = sum: { a; 3; }\nconst c = sum: { a; ((x: number) => sum: { x; 4; })(b); }"
    );
    expect(code).toMatch(/const a = 1 \+ 2;/);
    expect(code).toMatch(/const b = a \+ 3;/);
    expect(code).toMatch(/const c = a \+ \(\(x: number\) => x \+ 4\)\(b\);/);
  });

  it("at statement position emits the value with TS9222", () => {
    const r = run("sum: { 1; 2; }");
    expect(r.code).toMatch(/^1 \+ 2;/m);
    const warning = r.diagnostics.find((d) => d.code === 9222);
    expect(warning?.message).toContain("sum: { ... } scaled: { ... }");
  });

  it("with both, `expand` serves statements and `expandExpression` values", () => {
    const code = ok("both: { }\nconst r = both: { }", `import "@pep066-w1/both/syntax";`);
    expect(code).toContain("asStmt;");
    expect(code).toContain("const r = asValue;");
  });
});

describe("labels are the ones the file imports", () => {
  it("a renamed label works in expression position", () => {
    expect(ok("const r = total: { 1; 2; }", `import { sum as total } from "${SUM}";`)).toMatch(
      /const r = 1 \+ 2;/
    );
  });

  it("do-notation works under another name, continuation included", () => {
    const code = ok(
      "const r = go: { x << [1, 2]; } yield: { x + 1 }\nconst f = () => go: { x << [1]; } yield: x",
      `import { let as go } from "@typesugar/std/syntax/do";`
    );
    expect(code).toMatch(/const r = \[1, 2\]\.map\(/);
    expect(code).toMatch(/const f = \(\) => \[1\]\.map\(/);
  });

  it("two packages' labels of one name, renamed apart in one file", () => {
    const code = ok(
      "const r = mine: { 1; 2; }\nconst s = theirs: { }",
      `import { sum as mine } from "${SUM}";\nimport { sum as theirs } from "${OTHER}";`
    );
    expect(code).toContain("const r = 1 + 2;");
    expect(code).toContain("const s = otherSum;");
  });

  it("two side-effect imports of one name conflict (TS9227)", () => {
    const r = run("sum: { 1; }", `import "${SUM}";\nimport "${OTHER}";`);
    expect(r.diagnostics.some((d) => d.code === 9227)).toBe(true);
  });

  it("an unimported label is left alone, with TS9224 at the label", () => {
    const r = run("const r = sum: { 1; 2; }", "");
    const hint = r.diagnostics.find((d) => d.code === 9224);
    expect(hint?.message).toContain("'sum:'");
    expect(r.source.slice(hint!.start, hint!.start + hint!.length)).toBe("sum");
  });

  it("a label the file leaves out of a named import gets the hint too", () => {
    const r = run(
      "const r = sum: { 1; }\nconst s = par: { a << [1]; } yield: { a }",
      `import "${SUM}";`
    );
    expect(r.diagnostics.filter((d) => d.code === 9224).map((d) => d.message)).toEqual([
      expect.stringContaining("'par:'"),
    ]);
    expect(r.code).toContain("const r = 1;");
  });

  it("a macro without expandExpression is not rewritten", () => {
    const r = run("const r = plain: { 1; }", `import "@pep066-w1/plain/syntax";`);
    expect(r.code).not.toContain("__labelvalue_");
  });
});

describe("ordinary JavaScript that looks like a label is left alone", () => {
  it.each([
    [
      "ternary true-branch",
      "declare const c: boolean, sum: number;\nconst r = c ? sum : { x: 1 };",
    ],
    ["object key", "const r = { sum: { x: 1 } };"],
    ["case label", "declare const v: number, sum: number;\nswitch (v) { case sum: { break; } }"],
    ["parameter type", "const f = (sum: { x: number }) => sum.x;"],
    ["variable type", "let sum: { x: number } = { x: 1 };"],
    ["property type", "class C { sum: { x: number } = { x: 1 }; }"],
    ["a value named like the label", "const sum = 1;\nconst r = sum;"],
    ["loop label", "sum: for (const x of [1]) { continue sum; }"],
  ])("%s", (_name, body) => {
    const r = run(body);
    expect(r.errors).toEqual([]);
    expect(r.code.replace(/\s+/g, " ")).toContain(body.replace(/\s+/g, " "));
  });
});

describe("failures", () => {
  it("a macro that declines reports only its own error, at the user's label", () => {
    const r = run("const r = sum: { }");
    expect(r.errors.map((d) => d.message)).toEqual([expect.stringContaining("sum: needs a term")]);
    expect(r.source.slice(r.errors[0].start)).toMatch(/^sum: \{/);
  });

  it("a macro that declines without a reason is reported", () => {
    const r = run("const r = sum: { debugger; }");
    expect(r.errors.map((d) => d.message)).toEqual([
      expect.stringContaining("pep066Sum macro produced no value for 'sum:'"),
    ]);
  });

  it("a macro that throws is reported once", () => {
    const r = run("const r = sum: { throw 1; }");
    expect(r.errors.map((d) => d.message)).toEqual([expect.stringContaining("sum exploded")]);
  });

  it("a value whose block sits in a scope with macros off is an error, not a missing name", () => {
    const r = run(
      `function f() {\n  "use no typesugar";\n  const r = sum: { 1; } scaled: { 2 }\n  return r;\n}`
    );
    expect(r.errors.map((d) => d.message)).toEqual([
      expect.stringContaining("'sum:' is used as a value but was not expanded"),
    ]);
  });

  it("a macro must define expand or expandExpression", () => {
    expect(() => define({ name: "pep066Neither", label: "neither", syntaxModule: SUM })).toThrow(
      /neither `expand` nor `expandExpression`/
    );
  });

  it("expandExpression is rejected for a switch label", () => {
    expect(() =>
      define({
        name: "pep066Switch",
        label: "sw",
        statement: "switch",
        syntaxModule: SUM,
        expandExpression: sumOf,
      })
    ).toThrow(/only for labels on a block/);
  });
});

describe("where the value ends", () => {
  const DO = `import "@typesugar/std/syntax/do";\ndeclare function later(f: () => unknown, ms?: number, n?: number): void;`;

  it("a comma after `yield: <expr>` belongs to the call around the arrow", () => {
    const code = ok("later(() => let: { x << [1]; } yield: x + 1, 1000);", DO);
    expect(code.replace(/\s+/g, " ")).toMatch(/later\(\(\) => \[1\]\.map\(.*x \+ 1\), 1000\);/);
  });

  it("two arguments after it are both kept", () => {
    const code = ok("later(() => let: { x << [1]; } yield: x, 1000, 2);", DO);
    expect(code).toMatch(/, 1000, 2\);/);
  });

  it("a comma in an initializer starts the next declarator", () => {
    const code = ok("const r = let: { x << [1]; } yield: x, other = 2;\nother;", DO);
    expect(code.replace(/\s+/g, " ")).toMatch(/const r = \[1\]\.map\(.*\), other = 2;/);
  });

  it("a parenthesised comma expression is the value", () => {
    expect(ok("const f = () => let: { x << [1]; } yield: (0, x);", DO)).toContain("(0, x)");
  });

  it("a later declarator keeps the order of evaluation", () => {
    const code = ok("export const a = Math.random(), r: number = sum: { a; 2; };");
    expect(code.replace(/\s+/g, " ")).toMatch(
      /export const a = Math\.random\(\); export const r: number = a \+ 2;/
    );
  });

  it("directly in a `case`, says how to write it", () => {
    const r = run("switch (1 as number) { case 1: const r = sum: { 1; }; r; }");
    expect(r.errors.map((d) => d.message)).toEqual([expect.stringContaining("put braces around")]);
  });
});

describe("generators", () => {
  const GEN = "function* g() { let: { x << [1]; } yield: { x } }";
  const code9223 = (r: { diagnostics: { code?: number }[] }) =>
    r.diagnostics.filter((d) => d.code === 9223).length;

  it("`yield:` is TS9223 only where an imported macro takes it", () => {
    expect(code9223(run(GEN, `import "@typesugar/std/syntax/do";`))).toBe(1);
    expect(code9223(run(GEN))).toBe(0);
  });

  it("suggests only continuations that parse", () => {
    const r = run(GEN, `import "@typesugar/std/syntax/do";`);
    const message = r.diagnostics.find((d) => d.code === 9223)!.message;
    expect(message).toContain("Use `pure:` instead.");
  });

  it.each([
    ["a comment", "// }; yield: { x }"],
    ["a string", 'const s = "; yield: { x }";'],
    ["a template", "const s = `; yield: { ${1} }`;"],
    ["a property", "const o = { a: 1, yield: { x: 1 } };"],
    ["a nested function", "const f = () => { let: { x << [1]; } yield: { x } };"],
  ])("%s is not a `yield:` label", (_name, body) => {
    const r = run(`function* g() {\n  ${body}\n}`, `import "@typesugar/std/syntax/do";`);
    expect(code9223(r)).toBe(0);
  });
});

describe("the text pre-filter", () => {
  it.each([
    "const r = a: {",
    "x => a: {",
    "=>\n  // why\n  a: {",
    "return a /* b */ :\n{",
    "export default été: {",
    "yield: {",
  ])("accepts %j", (text) => expect(mayContainLabelExpression(text)).toBe(true));

  it.each(["a: {}", "{ a: { b: 1 } }", "c ? a : { b }", "const r = a;", "f(a: {"])(
    "rejects %j",
    (text) => expect(mayContainLabelExpression(text)).toBe(false)
  );

  it("stays fast on long comment runs", () => {
    const text = "= " + "/* * */ ".repeat(20_000) + "x";
    const start = performance.now();
    mayContainLabelExpression(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
