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
import { transformCode, TransformationPipeline } from "@typesugar/transformer";
import {
  defineLabeledBlockMacro,
  globalRegistry,
  type LabeledBlockMacro,
  type MacroContext,
} from "@typesugar/core";
import { commentDirectives, parseAsWritten } from "@typesugar/core";
import { mayContainLabelExpression } from "../src/label-expression-gate.js";
import { preprocessLabelExpressions } from "../src/arrow-comprehension-preprocess.js";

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
      `import { seq as go } from "@typesugar/std/syntax/do";`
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
    [
      "arrow in a ternary's true-branch",
      "declare const c: boolean, sum: number;\nconst r = c ? () => sum : { a: 1 };",
    ],
    [
      "arrow in a nested ternary",
      "declare const c: boolean, sum: number;\nconst r = c ? c ? () => sum : { a: 1 } : 3;",
    ],
    [
      "arrow in a ternary argument",
      "declare const c: boolean, sum: number, a: number, f: Function;\nf(c ? () => sum : { a }, 3);",
    ],
    [
      "arrow in a case label",
      "declare const v: unknown, sum: number;\nswitch (v) { case () => sum: { v; } }",
    ],
    ["object key", "const r = { sum: { x: 1 } };"],
    [
      "arrow parameter",
      "const g = (sum: { a: number }): number => sum.a;\nconst h = (sum: { a: number }, b: number) => b;",
    ],
    ["method parameter", "class C {\n    m(sum: { a: number }) { return sum.a; }\n}"],
    [
      "ternary false-branch then object key",
      "declare const c: boolean, sum: number;\nconst r = { a: c ? 1 : sum, sum: { b: 1 } };",
    ],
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
    const code = ok("later(() => seq: { x << [1]; } yield: x + 1, 1000);", DO);
    expect(code.replace(/\s+/g, " ")).toMatch(/later\(\(\) => \[1\]\.map\(.*x \+ 1\), 1000\);/);
  });

  it("two arguments after it are both kept", () => {
    const code = ok("later(() => seq: { x << [1]; } yield: x, 1000, 2);", DO);
    expect(code).toMatch(/, 1000, 2\);/);
  });

  it("a comma in an initializer starts the next declarator", () => {
    const code = ok("const r = seq: { x << [1]; } yield: x, other = 2;\nother;", DO);
    expect(code.replace(/\s+/g, " ")).toMatch(/const r = \[1\]\.map\(.*\), other = 2;/);
  });

  it("a parenthesised comma expression is the value", () => {
    expect(ok("const f = () => seq: { x << [1]; } yield: (0, x);", DO)).toContain("(0, x)");
  });

  it("a later declarator keeps the order of evaluation", () => {
    const code = ok("export const a = Math.random(), r: number = sum: { a; 2; };");
    expect(code.replace(/\s+/g, " ")).toMatch(
      /export const a = Math\.random\(\); export const r: number = a \+ 2;/
    );
  });

  it("a real block in a ternary's true-branch is rewritten", () => {
    const code = ok("declare const c: boolean;\nconst r = c ? () => sum: { 1; 2; } : undefined;");
    expect(code).toMatch(/c \? \(?\(\) => 1 \+ 2\)? : undefined/);
  });

  it.each([
    ["called", "const r = c ? (() => sum: { 1; 2; })() : 3;"],
    ["with a continuation", "const r = c ? (() => sum: { 1; 2; } scaled: { 1 }) : 3;"],
    ["after &&", "const r = c ? c && (() => sum: { 1; 2; }) : 3;"],
    ["in a template", "const r = c ? `${(() => sum: { 1; 2; })()}` : 3;"],
    ["as a key", "const r = c ? [3][(() => sum: { 1; 2; })()] : 3;"],
    ["in a case", "switch (3) { case (() => sum: { 1; 2; })(): c; }"],
  ])("an arrow in brackets in a ternary or case is rewritten: %s", (_name, body) => {
    expect(ok(`declare const c: boolean;\n${body}`)).toMatch(/=> (\(?)1 \+ 2/);
  });

  it.each(["return sum: { 3; 4; };", "const r = sum: { 3; 4; };return r;"])(
    "right after the `;` of a `return` without braces: %s",
    (next) => {
      const { code, errors } = run(
        `export function f(c: boolean) { if (c) return sum: { 1; 2; };${next} }`
      );
      expect(errors).toEqual([]);
      expect(code.replace(/\s+/g, " ")).toMatch(
        /if \(c\) \{ const (\w+) = 1 \+ 2; return \1; \} ?(return|const r =) 3 \+ 4;/
      );
    }
  );

  it("the `;` after a nested block still ends the outer statement", () => {
    const code = ok(
      "const f = () => seq: { x << [1]; } yield: () => seq: { y << [x]; } yield: y;\n(later)(f);",
      DO
    );
    expect(code).toMatch(/;\s*\(?later\)?\(f\);\s*$/);
  });

  it("two blocks far apart in one large file, and one longer than the first parse", () => {
    const long = Array.from({ length: 800 }, (_, i) => `${i};`).join(" ");
    const code = ok(`const a = sum: { ${long} } scaled: { 2 }\nconst b = sum: { 1; 2; }`);
    expect(code).toMatch(/\+ 799\) \* 2;/);
    expect(code).toMatch(/const b = 1 \+ 2;/);
  });

  it.each([
    ["two blocks", "const a = sum: { 1; }, b = sum: { a; 2; };", "const a = 1; const b = a + 2;"],
    [
      "two after a plain one",
      "const a = f(), b = sum: { 1; }, c = sum: { 2; };",
      "const a = f(); const b = 1; const c = 2;",
    ],
    [
      "a plain one between",
      "const a = sum: { 1; }, d = f(), b = sum: { 2; };",
      "const a = 1, d = f(); const b = 2;",
    ],
    [
      "an arrow, then a block",
      "const a = () => sum: { 1; }, b = sum: { 2; };",
      "const a = () => 1; const b = 2;",
    ],
    [
      "a block, then an arrow",
      "const a = sum: { 1; }, b = () => sum: { 2; };",
      "const a = 1, b = () => 2;",
    ],
    ["a comma on the next line", "const a = sum: { 1; }\n  , d = 2;", "const a = 1, d = 2;"],
  ])("declarators: %s", (_name, body, expected) => {
    const code = ok(`declare const f: () => number;\n${body}`);
    expect(code.replace(/\s+/g, " ")).toContain(expected);
  });

  it("a block in the arrow a `yield:` returns", () => {
    const code = ok(
      "const f = () => seq: { x << [1]; } yield: () => seq: { y << [x]; } yield: y;",
      DO
    );
    expect(code.replace(/\s+/g, " ")).toMatch(/\[1\]\.map\(.*=> \(?\(\) => \[x\]\.map\(/);
  });

  it("a block in a call in `yield:`", () => {
    const code = ok(
      "later(() => seq: { x << [1]; } yield: later(() => sum: { x; 2; }, 5), 7);",
      `${DO}\nimport "${SUM}";`
    );
    expect(code.replace(/\s+/g, " ")).toMatch(/later\(\(\) => x \+ 2, 5\)\), 7\);/);
  });

  it.each(["() => { return x }", "x as { a: 1 }"])(
    "`yield: %s` without a semicolon leaves valid text",
    (value) => {
      const r = preprocessLabelExpressions(
        `const f = () => seq: { x << [1]; } yield: ${value}\n`,
        "a.ts",
        new Map([["seq", new Set(["yield"])]])
      );
      expect(r.source).toContain(`${value}; return __labelvalue_0; }`);
    }
  );
});

describe("inside an expression", () => {
  const D = "declare const f: any, a: any, b: any, c: boolean, is: number[];\n";
  const flat = (body: string, imports?: string) => ok(D + body, imports).replace(/\s+/g, " ");

  it.each([
    ["argument", "f(a, sum: { 1; 2; }, b);", "f(a, 1 + 2, b);"],
    ["several arguments", "f(sum: { 1; }, sum: { 2; } scaled: { 3 }, 4);", "f(1, (2) * 3, 4);"],
    ["new", "new f(sum: { 1; 2; });", "new f(1 + 2);"],
    ["array and spread", "f([sum: { 1; }, ...sum: { a; }]);", "f([1, ...a]);"],
    ["property value", "f({ k: sum: { 1; 2; }, sum: { x: 1 } });", "{ k: 1 + 2, sum: { x: 1 } }"],
    ["right operand", "f(a * sum: { 1; 2; });", "f(a * (1 + 2));"],
    ["left operand", "const r = sum: { 1; 2; } * a;", "const r = (1 + 2) * a;"],
    ["operator on the next line", "const r = sum: { 1; 2; }\n  + a;", "const r = (1 + 2) + a;"],
    ["both operands", "const r = sum: { a; } ?? sum: { b; };", "const r = a ?? b;"],
    ["member of it", "const r = sum: { 1; 2; }.x;", "const r = (1 + 2).x;"],
    ["type assertion", "const r = sum: { 1; 2; } as number;", "const r = (1 + 2) as number;"],
    ["unary", "f(!sum: { 1; 2; });", "f(!(1 + 2));"],
    ["assignment", "let r; r = sum: { 1; 2; };", "r = 1 + 2;"],
    ["element access", "f(a[sum: { 1; 2; }]);", "f(a[1 + 2]);"],
    ["template", "f(`<${sum: { 1; 2; }}>`);", "f(`<${1 + 2}>`);"],
    ["parentheses", "f((sum: { 1; 2; }));", "f((1 + 2));"],
    ["parentheses in a conditional", "f(c ? (sum: { 1; }) : (sum: { 2; }));", "f(c ? (1) : (2));"],
    ["throw", "function g() { throw sum: { 1; }; }", "throw 1;"],
    ["for...of", "for (const x of sum: { is; }) f(x);", "for (const x of is) f(x);"],
    ["if", "if (sum: { a; }) f();", "if (a) f();"],
    ["for initializer", "for (let i = sum: { 1; 2; }; i < 5; i++) f(i);", "let i = (1 + 2); i < 5"],
    ["body of an unbraced if", "if (c) var r = sum: { 1; 2; };", "if (c) var r = 1 + 2;"],
    ["directly in a case", "switch (a) { case 1: const r = sum: { 1; }; f(r); }", "const r = 1;"],
    ["nested in another block", "f(sum: { f(sum: { 1; }); 2; });", "f(f(1) + 2);"],
    [
      "for initializer with `in`",
      'for (let i = sum: { "x" in a; }; i;) f();',
      'let i = ("x" in a); i;',
    ],
    ["computed key", "f({ [sum: { a; }]: 1 });", "f({ [a]: 1 });"],
    ["extends", "class A extends f(sum: { 1; }) {}", "class A extends f(1) { }"],
    [
      "parentheses, then an arrow as the other branch",
      "f(c ? (sum: { 1; }) : (x: number) => x);",
      "f(c ? (1) : (x: number) => x);",
    ],
    [
      "parentheses in both branches, then an arrow",
      "f(c ? (sum: { 1; }) : c ? (sum: { 2; }) : (x: number) => x);",
      "f(c ? (1) : c ? (2) : (x: number) => x);",
    ],
    [
      "parentheses around an arrow with a return type",
      "f((sum: { f((x: number): number => x); }));",
      "f((f((x: number): number => x)));",
    ],
    [
      "a pattern with a block of its own",
      "const { x = () => sum: { 1; } } = sum: { a; };",
      "const { x = () => 1 } = a;",
    ],
  ])("%s", (_name, body, expected) => {
    expect(flat(body)).toContain(expected);
  });

  it("keeps the order of evaluation, and `this`", () => {
    const code = ok(
      `const log: string[] = [];
const t = (s: string) => (log.push(s), s);
const o = {
  v: "this",
  run(...args: unknown[]) {
    return [t("a"), sum: { t("b"); this.v; }, t("c")].concat(sum: { t("d"); }).join();
  },
};
const out = o.run();`
    );
    const js = ts.transpile(code.replace(/^import.*$/gm, ""));
    const [out, log] = new Function(`${js}; return [out, log];`)();
    expect(out).toBe("a,bthis,c,d");
    expect(log).toEqual(["a", "b", "c", "d"]);
  });

  it("a comma expression and an optional chain are parenthesised", () => {
    expect(flat("f(sum: { (a, b); });")).toContain("f((a, b));");
    expect(flat("f(sum: { a?.b; }.c);")).toContain("f((a?.b).c);");
  });

  it("do-notation as an argument, awaited, and with an `await` inside", () => {
    const DO = `import "@typesugar/std/syntax/do";`;
    expect(flat("f(seq: { x << [1]; } yield: { x + 1 }, 2);", DO)).toMatch(
      /f\(\[1\]\.map\(.*x \+ 1\), 2\);/
    );
    const awaited = flat(
      "async function g() { return f(await seq: { x << Promise.resolve(1); } yield: x); }",
      DO
    );
    expect(awaited).toMatch(/f\(await Promise\.resolve\(1\)\.then\(/);
    const inside = flat("async function g() { f(sum: { await a; 2; }); }");
    expect(inside).toContain("f(await a + 2);");
    expect(inside).not.toContain("=>");
  });

  it("leaves an arrow the user calls as it is", () => {
    expect(flat("f((() => sum: { 1; 2; })());")).toContain("f((() => 1 + 2)());");
  });

  it.each([
    ["continue", "for (const i of is) f(sum: { if (i) { continue; } 1; });"],
    ["return", "function g() { f(sum: { if (a) { return; } 1; }); }"],
    ["break to an outer label", "out: for (;;) { f(sum: { for (;;) { break out; } }); }"],
    ["yield", "function* g() { f(sum: { yield 1; }); }"],
  ])("a %s that leaves the block is TS9229 at the label", (_name, body) => {
    const r = run(D + body);
    const found = r.diagnostics.filter((d) => d.code === 9229);
    expect(found.map((d) => d.start)).toEqual([r.source.indexOf("sum: {")]);
  });

  it("jumps that stay in the block, or in a function in it, are fine", () => {
    const text = "f(sum: { for (;;) { break; } a.map(() => { return 1; }); });";
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.diagnostics).toEqual([]);
    expect(r.source).toContain("__labelvalue_w0");
  });

  it.each(["(foo)();", "[1].map(f);", "`x`;"])(
    "without semicolons, `%s` on the next line is a new statement",
    (next) => {
      const text = `const r = sum: { 1; }\n${next}`;
      const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
      expect(r.source).toBe(`sum: { 1; } const r = __labelvalue_0;\n${next}`);
    }
  );

  it.each([
    ["const r = /* a */ sum: { 1; }", "sum: { 1; } const r = /* a */ __labelvalue_0;"],
    [
      "const r = // @ts-ignore\n  sum: { 1; }",
      " // @ts-ignore\n  sum: { 1; } const r = __labelvalue_0;",
    ],
    ["const /* a */ r: T = sum: { 1; }", "sum: { 1; } const /* a */ r: T = __labelvalue_0;"],
    [
      "export default // @ts-expect-error\n  sum: { 1; }",
      " // @ts-expect-error\n  sum: { 1; } export default __labelvalue_0;",
    ],
    [
      "() => { return /* a */ sum: { 1; } }",
      "() => { { /* a */ sum: { 1; } return __labelvalue_0; } }",
    ],
    [
      "() => {\n  return // a\n    sum: { 1; }\n}",
      "() => {\n  { // a\n    sum: { 1; } return __labelvalue_0; }\n}",
    ],
    [
      "/* a */ const /* b */ q = 1 /* c */, /* d */ r = /* e */ sum: { 1; }, s = 2;",
      "/* a */ const /* b */ q = 1 /* c */; /* d */ sum: { 1; } const r = /* e */ __labelvalue_0, s = 2;",
    ],
    [
      "export const q = sum: { 1; },\n  // a\n  r = sum: { 2; };",
      "sum: { 1; } export const q = __labelvalue_0;\n  // a\n  sum: { 2; } export const r = __labelvalue_1;",
    ],
  ])("a comment before the block is kept once, a directive on its line: %j", (text, expected) => {
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.source).toBe(expected);
  });

  it("directives are found where they were written, when one's text begins another", () => {
    const text = [
      "const r: {",
      "  // @ts-ignore: a reason",
      "  n: Missing;",
      "} = sum: {",
      "  // @ts-ignore",
      "  1;",
      "};",
      "// @ts-ignore",
    ].join("\n");
    const { source } = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    const file = ts.createSourceFile("a.ts", source, ts.ScriptTarget.Latest);
    const found = commentDirectives(parseAsWritten(file, text)).map((d) => d.range.pos);
    expect(found.sort((a, b) => a - b)).toEqual(
      [...text.matchAll(/\/\/ @ts-ignore/g)].map((m) => m.index)
    );
  });

  it.each([
    ["r = sum: { 1; }\n(foo)();", "})();\n(foo)();"],
    ["const r = 2 * sum: { 1; }\n[1].map(f);", "})();\n[1].map(f);"],
    ["r = sum: { 1; }\n/x/.test(s);", "})();\n/x/.test(s);"],
    ["f(\n  sum: { 1; }\n  [0]\n);", "})()\n  [0]\n);"],
  ])("the same where the block is not moved: %j", (text, expected) => {
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.source).toContain(expected);
  });

  it.each(["return", "throw", "const z = yield"])(
    "a comment at the start of the block doesn't end `%s`",
    (keyword) => {
      expect(flat(`function* g() { ${keyword} sum: {\n// why\na; }; }`)).toMatch(
        new RegExp(`${keyword} \\( ?// why a\\);`)
      );
    }
  );

  it("object keys, other blocks and a returned block mixed in one file", () => {
    const text = [
      "const o = { sum: { a: 1 }, k: sum: { 1; }, sum: { b: 2 } };",
      "function g() {\n  return\n  sum: { 2; }\n}",
      "type T = { sum: { a: 1 } };",
      "sum: { 3; }",
      "f(c ? sum : { a: 1 }, sum: { 4; });",
    ].join("\n");
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.source.split("\n")).toEqual([
      "const o = { sum: { a: 1 }, k: (() => { sum: { 1; } return __labelvalue_w0; })(), sum: { b: 2 } };",
      "function g() {",
      "  {",
      "  sum: { 2; } return __labelvalue_1; }",
      "}",
      "type T = { sum: { a: 1 } };",
      "sum: { 3; }",
      "f(c ? sum : { a: 1 }, (() => { sum: { 4; } return __labelvalue_w2; })());",
    ]);
  });

  it("a long block with a parenthesised one in it", () => {
    const many = Array.from({ length: 400 }, (_, i) => `g(${i});`).join(" ");
    const text = `f(sum: { g((sum: { if (a) { b(); } ${many} })); 1; });`;
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.source).toBe(
      `f((() => { sum: { g(((() => { sum: { if (a) { b(); } ${many} } return __labelvalue_w1; })())); 1; } return __labelvalue_w0; })());`
    );
  });

  it.each([
    ["a sibling key", "f({ k: sum: { 1; }, scaled: { x: 1 } });", "f({ k: 1, scaled: { x: 1 } });"],
    ["a statement after the call", "f(sum: { 1; })\nscaled: { f(); }", "f(1); scaled: {"],
  ])("does not take %s for the block's continuation", (_name, body, expected) => {
    expect(flat(body)).toContain(expected);
  });

  it("a conditional in a `case`, before a labeled statement, is left alone", () => {
    const text = "switch (v) { case c ? -sum : { a: 1 }: foo: for (;;) {} }";
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.changed).toBe(false);
  });

  it("a block that is an error has only that error", () => {
    const r = run(
      `${D}f(sum: { switch (a) { case 1: { const t = sum: { if (a) { continue; } 1; }; } } 1; });`
    );
    expect(r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual([9229]);
  });

  it("labels in comments don't hide the blocks after them", () => {
    const text = `// see sum: { ...\nconst u = "http://x", r = sum: { 1; };\n/**\n * sum: {\n */\nf(sum: { 2; });`;
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.sites?.map((site) => site.start)).toEqual([
      text.indexOf("sum: { 1"),
      text.indexOf("sum: { 2"),
    ]);
  });

  it("a block after `return;` is not returned", () => {
    const r = preprocessLabelExpressions(
      "function g() { return;\n sum: { f(); } }",
      "a.ts",
      new Map([["sum", new Set()]])
    );
    expect(r.changed).toBe(false);
  });

  it("a jump out of an inner block that stays in the outer one is fine", () => {
    const text =
      "f(sum: { for (const i of is) { const t = sum: { if (!i) continue; i; }; f(t); } 1; });";
    const r = preprocessLabelExpressions(text, "a.ts", new Map([["sum", new Set()]]));
    expect(r.diagnostics).toEqual([]);
  });

  it("many blocks in one class cost about their number, not its square", () => {
    const text = (n: number) =>
      `class C {\n${Array.from({ length: n }, (_, i) => `  m${i}() { return f(${i}, sum: { ${i}; this.a; }); }`).join("\n")}\n}`;
    const r = preprocessLabelExpressions(text(400), "a.ts", new Map([["sum", new Set()]]));
    expect(r.source.match(/return __labelvalue_w\d+/g)).toHaveLength(400);
    // Square cost took 5 s here; the limit leaves room for a loaded machine.
    const start = process.cpuUsage().user;
    preprocessLabelExpressions(text(400), "a.ts", new Map([["sum", new Set()]]));
    expect((process.cpuUsage().user - start) / 1000).toBeLessThan(2_500);
  });

  it("an error inside the block is reported on the user's line", () => {
    const r = run(`${D}f(a,\n  sum: { },\n  b);`);
    expect(r.errors).toHaveLength(1);
    expect(r.source.slice(r.errors[0].start)).toMatch(/^sum: \{ \}/);
  });
});

describe("generators", () => {
  const GEN = "function* g() { seq: { x << [1]; } yield: { x } }";
  const code9223 = (r: { diagnostics: { code?: number }[] }) =>
    r.diagnostics.filter((d) => d.code === 9223).length;

  it("`yield:` is TS9223 only where an imported macro takes it", () => {
    expect(code9223(run(GEN, `import "@typesugar/std/syntax/do";`))).toBe(1);
    expect(code9223(run(GEN))).toBe(0);
  });

  it.each([
    ["a const", "function* g() { const r = seq: { x << [1]; } yield: { x + 1 }\n yield r; }"],
    ["a method", "class C { *g() { const r = seq: { x << [1]; } yield: { x + 1 }\n yield r; } }"],
    [
      "a value with an expression continuation",
      "function* g() { const r = seq: { x << [1]; } yield: x + 1; yield r; }",
    ],
    ["a return", "function* g() { return seq: { x << [1]; } yield: { x } }"],
    [
      "a later declarator",
      "function* g() { const a = 1, r = seq: { x << [1]; } yield: { x }\n yield r; }",
    ],
  ])("TS9223 for the value form in %s, once and at the label", (_name, body) => {
    const r = run(body, `import "@typesugar/std/syntax/do";`);
    const at = r.diagnostics.filter((d) => d.code === 9223).map((d) => d.start);
    expect(at).toEqual([r.source.indexOf("yield:")]);
    expect(r.errors).toHaveLength(1);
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
    ["a type's member", "type T = { a: {}\n yield: number };"],
    ["a property", "const o = { a: 1, yield: { x: 1 } };"],
    ["a nested arrow's value", "const f = () => seq: { x << [1]; } yield: { x };"],
    [
      "a value in a nested function",
      "const f = () => { const r = seq: { x << [1]; } yield: { x }; return r; };",
    ],
    ["a nested function", "const f = () => { seq: { x << [1]; } yield: { x } };"],
  ])("%s is not a `yield:` label", (_name, body) => {
    const r = run(`function* g() {\n  ${body}\n}`, `import "@typesugar/std/syntax/do";`);
    expect(code9223(r)).toBe(0);
  });
});

describe("programs that already hold the rewritten text", () => {
  it("a dependency's edit doesn't lose the rewrite of the file using it", () => {
    const files = new Map([
      ["/w1/dep.ts", "export const d = 1;"],
      [
        "/w1/use.ts",
        `import "${SUM}";\nimport { d } from "./dep";\nexport const r = sum: { d; 2; };`,
      ],
    ]);
    const pipeline = new TransformationPipeline(
      { target: ts.ScriptTarget.ES2022 },
      [...files.keys()],
      {
        readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
        fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
      }
    );
    expect(pipeline.transform("/w1/use.ts").code).toContain("r = d + 2");
    files.set("/w1/dep.ts", "export const d = 2;");
    pipeline.invalidate("/w1/dep.ts");
    const again = pipeline.transform("/w1/use.ts");
    expect(again.code).toContain("r = d + 2");
    expect(again.diagnostics).toEqual([]);
  });

  it("an unimported label with a non-ASCII name gets its hint", () => {
    define({
      name: "pep066Summer",
      label: "été",
      syntaxModule: "@pep066-w1/ete/syntax",
      expandExpression: sumOf,
    });
    const r = run("const r = été: { 1; }", "");
    expect(r.diagnostics.find((d) => d.code === 9224)?.message).toContain("'été:'");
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
    "f(x, a: {",
  ])("accepts %j", (text) => expect(mayContainLabelExpression(text)).toBe(true));

  it.each(["a: 1", "{ a, b: [] }", "c ? 1 : { b }", "const r = a;", "f({ a })"])(
    "rejects %j",
    (text) => expect(mayContainLabelExpression(text)).toBe(false)
  );

  it("stays fast on a long run of letters", () => {
    const text = `const s = "${"a1".repeat(100_000)}";`;
    const start = performance.now();
    mayContainLabelExpression(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("stays fast on long comment runs", () => {
    const text = "= " + "/* * */ ".repeat(20_000) + "x";
    const start = performance.now();
    mayContainLabelExpression(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
