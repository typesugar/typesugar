/** The lightweight processor, through ESLint with typescript-eslint's parser. */

import { describe, it, expect } from "vitest";
import type { Linter } from "eslint";
import { createProcessor } from "../src/processor.js";
import { fix, lint, suggestions } from "./lint.js";

const UNUSED = "@typescript-eslint/no-unused-vars";
const REMOVE_UNUSED_IMPORTS: Linter.RulesRecord = {
  [UNUSED]: ["error", { enableAutofixRemoval: { imports: true } }],
};

/** Source whose names only a macro uses, so ESLint alone reports or rejects it. */
const USED_BY_A_MACRO: Record<string, string> = {
  "the user's own typeclass, on a class": `
import { derive } from "typesugar";
import { Pretty } from "./pretty";

@derive(Pretty)
export class Point {}
`,
  "the user's own typeclass, on an interface": `
import { derive } from "typesugar";
import { Pretty } from "./pretty";

@derive(Pretty)
export interface Point { x: number }
`,
  "the user's own typeclass, in a JSDoc @derive": `
import { Pretty } from "./pretty";

/** @derive(Pretty) */
export interface Point { x: number }
`,
  "the user's own typeclass, in a JSDoc @impl": `
import { Pretty } from "./pretty";
import { Point } from "./point";

/** @impl Pretty<Point> */
export const prettyPoint = { pretty: () => "point" };
`,
  "a helper, a parameter and a constant used only in contracts": `
import "@typesugar/contracts/syntax";
import { isOpen } from "./account";

const MAX = 100;
export function withdraw(id: number, amount: number, limit: number) {
  requires: {
    isOpen(id);
    amount <= limit;
    amount < MAX;
  }
  ensures: (result: number) => result >= 0;
  return id;
}
`,
  "a multi-line typesugar import": `
import {
  derive,
  Eq,
} from "typesugar";

@derive(Eq)
export interface Point { x: number }
`,
  "an extension function": `
import { clamp } from "./numbers";

export const x = (12).clamp(0, 10);
`,
  "an extension object": `
/** @extension */
import { log } from "./logger";

export const x = user.info();
`,
  "extensions declared in the file": `
/* eslint-disable @typescript-eslint/no-namespace */
/** @extension */
const NumberOps = { double: (n: number) => n * 2 };
/** @extension */
function triple(n: number) { return n * 3; }

/** @extension */
const Frozen = Object.freeze({ half: (n: number) => n / 2 });
/** @extension */
namespace Names {
  export function shout(s: string) { return s + "!"; }
}

const /** @extension */ Tagged = { quarter: (n: number) => n / 4 };
@extension
function fifth(n: number) { return n / 5; }

export const x = (5).double() + (5).triple() + (4).half() + "a".shout();
export const y = (4).quarter() + (5).fifth();
`,
  "a postcondition block": `
import "@typesugar/contracts/syntax";

export function half(n: number) {
  ensures: (result) => {
    result < n;
  };
  return n / 2;
}
`,
  "assert: blocks anywhere in a body": `
import "@typesugar/contracts/syntax";

const LIMIT = 10;
export function countDown(n: number) {
  if (n > 9) assert: { n < LIMIT; }
  while (n > 5) {
    assert: { n > 5; }
    n--;
  }
  return n;
}
`,
  "a do-notation block with a guard": `
import "@typesugar/std/syntax/do";

export function pairs() {
  let: {
    x << [1, 2];
    if (x > 1) {}
    y << [x];
  }
  yield: x + y;
}
`,
  "a guarded match: label": `
import "@typesugar/std/syntax/match";

export function area(s: unknown) {
  match: switch (s) {
    case { kind: "rect", w } && w > 0:
      return w;
    default:
      return 0;
  }
}
`,
};

describe.each(Object.entries(USED_BY_A_MACRO))("%s", (_name, source) => {
  it("is clean, and --fix leaves it alone", () => {
    expect(lint(source)).toEqual([]);
    expect(fix(source, { rules: REMOVE_UNUSED_IMPORTS })).toEqual({ output: source, messages: [] });
  });

  it("is clean with the processor alone, without the preset's rules", () => {
    expect(fix(source, { setup: "processor only", rules: REMOVE_UNUSED_IMPORTS })).toEqual({
      output: source,
      messages: [],
    });
  });
});

it.each([
  ["interface", "@tailrec\nexport interface A {\n  a: 1;\n}\n"],
  ["function", '@cfgAttr("debug")\nexport function a() {}\n'],
  ["variable", "@instance\nexport const a = 1;\n"],
  ["type alias", "@reflect()\nexport type A = 1;\n"],
  ["short name", "@adt\nexport type A = 1;\n"],
  ["several lines", "@service({\n  a: 1,\n}\n)\nexport interface A {\n  a: 1;\n}\n"],
  ["comment inside", "@derive(Eq /* why */, Ord)\nexport interface A {\n  a: 1;\n}\n"],
])("accepts any decorator the parser rejects: %s", (_name, source) => {
  expect(lint(source, { setup: "none" })).toEqual([
    expect.stringContaining("Decorators are not valid here"),
  ]);
  expect(lint(source)).toEqual([]);
  // A report after the decorator keeps its position.
  expect(lint(`${source}debugger;\n`, { rules: { "no-debugger": "error" } })).toEqual([
    `${source.split("\n").length}:1 no-debugger`,
  ]);
});

it.each(["file.mts", "file.cts", "file.tsx"])("processes %s", (filename) => {
  expect(lint("@derive(Eq)\nexport interface A {\n  a: 1;\n}\n", { filename })).toEqual([]);
});

it("hides an unused typesugar import written with require", () => {
  const rules: Linter.RulesRecord = { "@typescript-eslint/no-require-imports": "off" };
  const source = 'import std = require("@typesugar/std");\nexport {};\n';
  expect(lint(source, { setup: "none", rules })).toEqual([`1:8 ${UNUSED}`]);
  expect(lint(source, { rules })).toEqual([]);
});

describe("edits that could change what a macro does", () => {
  it("reports an import only the type checker can see is used, without removing it", () => {
    const source = `import * as points from "./points";
import { showPoint } from "./instances";

export const text = p.show() + p.dist(q);
`;
    const messages = [`1:13 ${UNUSED}`, `2:10 ${UNUSED}`];
    expect(fix(source, { rules: REMOVE_UNUSED_IMPORTS })).toEqual({ output: source, messages });
    expect(suggestions(source)).toEqual([]);
  });

  it("matches rules whatever prefix the config gives their plugin", () => {
    const rules: Linter.RulesRecord = {
      [UNUSED]: "off",
      "ts/no-unused-vars": ["error", { enableAutofixRemoval: { imports: true } }],
      "ts/consistent-type-imports": "error",
      "ts/no-unused-expressions": "error",
    };
    const source = `import * as P from "./points";
import { showPoint } from "./instances";

export function f(a: P.Point) {
  requires: {
    a.x > 0;
  }
  return a.dist(a) + a.show();
}
`;
    const { output, messages } = fix(source, { rules });
    expect(output).toBe(source);
    expect(messages).toEqual(["1:1 ts/consistent-type-imports", "2:10 ts/no-unused-vars"]);
  });

  it("reports an import used only as a type, without making it type-only", () => {
    const rule = "@typescript-eslint/consistent-type-imports";
    const source = `import * as P from "./points";
/** @extension */
import { PointOps } from "./ops";

export type Ops = typeof PointOps;
export const f = (a: P.Point) => a.dist(a);
`;
    const alone = fix(source, { setup: "none", rules: { [rule]: "error" } });
    expect(alone.output).toContain("import type * as P");
    expect(fix(source, { rules: { [rule]: "error" } })).toEqual({
      output: source,
      messages: [`1:1 ${rule}`, `3:1 ${rule}`],
    });
  });

  it.each(["@tailrec", "/** @tailrec */"])("offers no removal that leaves %s behind", (tag) => {
    const rules: Linter.RulesRecord = { [UNUSED]: "off", "no-unused-vars": "error" };
    const source = `${tag}\nfunction a() {}\n/** @returns 1 */\nfunction b() {}\nexport {};\n`;
    expect(lint(source, { rules })).toEqual(["2:10 no-unused-vars", "4:10 no-unused-vars"]);
    expect(suggestions(source, rules)).toEqual(["4:10 no-unused-vars"]);
  });
});

it.each([
  ["a statement", "@todo\nfoo();\n"],
  ["an interface member", "export interface A {\n  @dec x: 1;\n}\n"],
  ["the end of the file", "export {};\n@dec\n"],
])("a stray decorator on %s is still a syntax error", (_name, source) => {
  expect(lint(source)).toEqual(lint(source, { setup: "none" }));
  expect(lint(source)).toHaveLength(1);
});

describe("still reports real problems", () => {
  it("a class decorator keeps its own names used, and others unused", () => {
    const source = `import { contract } from "ponder";
import { Unused } from "./other";
@contract("erc20")
export class Token {}
`;
    expect(lint(source)).toEqual([`2:10 ${UNUSED}`]);
  });

  it.each([
    ["another package", `import { foo } from "lodash";\nexport {};\n`, "1:10"],
    ["a similar package name", `import { x } from "typesugar-extras";\nexport {};\n`, "1:10"],
    ["a module named in a comment", `const x = 1; // from "typesugar"\nexport {};\n`, "1:7"],
    [
      "an @extension object nothing calls",
      `/** @extension */\nconst Ops = { triple: (n: number) => n * 3 };\nexport const x = (1).other();\n`,
      "2:7",
    ],
    [
      "a plain value beside an @extension object",
      `/** @extension */\nconst A = { aa: (n: number) => n }, k = 1;\nexport const x = (1).aa();\n`,
      "2:37",
    ],
    [
      "a tagged object that isn't a const",
      `/* eslint-disable prefer-const */\n/** @extension */\nlet Ops = { aa: (n: number) => n };\nexport const x = (1).aa();\n`,
      "3:5",
    ],
    [
      "a variable beside a tagged one",
      `const /** @extension */ A = { aa: (n: number) => n }, B = { aa: 1 };\nexport const x = (1).aa();\n`,
      "1:55",
    ],
    [
      "an @extension function nothing calls",
      `/** @extension */\nfunction dead(n: number) { return n; }\nexport {};\n`,
      "2:10",
    ],
    [
      "a local named like an @extension function",
      `/** @extension */\nexport function dead(n: number) { return n; }\nexport function f() {\n  const dead = 1;\n}\nexport const x = (1).dead();\n`,
      "4:9",
    ],
    ["a local named like a method", `const clamp = 1;\nexport const x = n.clamp(1);\n`, "1:7"],
  ])("unused name: %s", (_name, source, at) => {
    expect(lint(source)).toEqual([`${at} ${UNUSED}`]);
  });

  it("an unused expression inside a macro's callback or a match: arm", () => {
    const source = `export function f(s: number) {
  requires: {
    check(() => {
      s;
    });
  }
  match: switch (s) {
    case 1:
      s;
  }
  yield: () => {
    s;
  };
}
`;
    const rule = "@typescript-eslint/no-unused-expressions";
    expect(lint(source)).toEqual([`4:7 ${rule}`, `9:7 ${rule}`, `12:5 ${rule}`]);
  });

  it("an ordinary unused label, with the processor alone", () => {
    expect(
      lint("export function f() {\n  outer: {\n    f();\n  }\n}\n", { setup: "processor only" })
    ).toEqual(["2:3 no-unused-labels"]);
  });

  it("a constant condition outside a match: label", () => {
    const source = `export function f(s: unknown, ok: boolean) {
  switch (s) {
    case { kind: "rect" } && ok:
      return 1;
  }
  return { a: 1 } && ok;
}
`;
    const rule = "no-constant-binary-expression";
    expect(lint(source)).toEqual([`3:10 ${rule}`, `6:10 ${rule}`]);
  });
});

describe("text handed to ESLint", () => {
  const preprocess = (text: string, filename = "file.ts") =>
    createProcessor().preprocess!(text, filename)[0];

  it("is the source itself when there is nothing to change", () => {
    const source = `const x = "@derive(Eq)"; // @derive(Eq)\n@derive(Eq)\nclass A {}\n`;
    expect(preprocess(source)).toBe(source);
  });

  it("leaves other file types alone", () => {
    const source = "@derive(Eq) interface A {}";
    expect(preprocess(source, "file.js")).toBe(source);
  });

  it("comments a decorator out without moving anything", () => {
    expect(preprocess("@derive(Eq, Ord) interface A {}")).toBe("/* rive(Eq, O */ interface A {}");
  });

  it("rewrites HKT type references", () => {
    expect(preprocess("interface Functor<F> { of<A>(a: A): F<A>; }")).toContain("Kind<F, A>");
  });
});

it("drops a file's state once postprocess has run, and keeps files apart", () => {
  const processor = createProcessor();
  const unused = (column: number): Linter.LintMessage => ({
    ruleId: UNUSED,
    message: "unused",
    severity: 2,
    line: 1,
    column,
  });
  processor.preprocess!('import { Eq } from "typesugar";\n', "a.ts");
  processor.preprocess!('import { foo } from "lodash";\n', "b.ts");
  expect(processor.postprocess!([[unused(10)]], "a.ts")).toEqual([]);
  expect(processor.postprocess!([[unused(10)]], "b.ts")).toEqual([unused(10)]);
  expect(processor.postprocess!([[unused(10)]], "a.ts")).toEqual([unused(10)]);
});
