/**
 * TS9232: each retired name is reported once per file, and its fix leaves a
 * file that has none of them and compiles to the same code.
 */
import { describe, expect, it } from "vitest";
import { applyEdits, editsConflict } from "../src/fix.js";
import { transformCode } from "../src/pipeline.js";
import type { DiagnosticFix } from "@typesugar/core";

let files = 0;
function transform(code: string) {
  // Inside a package, so that imports resolve from it.
  const fileName = new URL(`./retired-${files++}.virtual.ts`, import.meta.url).pathname;
  const result = transformCode(code, { fileName });
  return {
    code: result.code,
    retired: result.diagnostics.filter((d) => d.code === 9232),
    others: result.diagnostics.filter((d) => d.code !== 9232).map((d) => d.message),
  };
}

function apply(code: string, { edits }: DiagnosticFix) {
  // `typesugar fix` skips a fix whose own edits touch.
  const clashes = edits.filter((a, i) => edits.slice(i + 1).some((b) => editsConflict(a, b)));
  expect(clashes).toEqual([]);
  return applyEdits(code, edits);
}

/** The messages for `code`, and `code` after the fix of each in turn. */
function fixed(code: string) {
  const messages: string[] = [];
  let text = code;
  for (;;) {
    const { retired } = transform(text);
    const next = retired.find((d) => d.data?.fixes.some((f) => f.preferred && f.safe));
    messages.push(...(text === code ? retired.map((d) => d.data!.message) : []));
    if (!next || messages.length > 9) return { messages, text };
    text = apply(text, next.data!.fixes[0]);
  }
}

/** `code` reports `messages`, its fix gives `expected`, and both compile to the same code. */
function check(code: string, messages: string[], expected: string) {
  const result = fixed(code);
  expect(result).toEqual({ messages, text: expected });
  const [before, after] = [transform(code), transform(expected)];
  expect(after.retired).toEqual([]);
  expect(after.others).toEqual(before.others);
  expect(squeeze(after.code)).toBe(squeeze(before.code));
}
/** Without what stays of a retired form in the code: comments, the directive, and `void 0;` for a call. */
const squeeze = (code: string) =>
  code
    .replace(/\/\*\*.*?\*\/|^"use extension";|void 0;/gs, "")
    .replace(/\s+/g, " ")
    .trim();

const DO = `import "@typesugar/std/syntax/do";\n`;

describe("a label's older spelling", () => {
  const LET = "`let:` is a retired form: write `seq:`";
  const ALL = "`all:` is a retired form: write `par:`";

  it("is reported once, and every one is renamed", () => {
    const block = (label: string, value: number) =>
      `${label}: {\n  x << [${value}];\n}\nyield: { x }\n`;
    check(
      `${DO}export const a = ${block("let", 1)}export const f = () => ${block("let", 2)}export const b = ${block("seq", 3)}`,
      [LET],
      `${DO}export const a = ${block("seq", 1)}export const f = () => ${block("seq", 2)}export const b = ${block("seq", 3)}`
    );
  });

  it("each of a file's two is reported", () => {
    check(
      `${DO}export const a = let: { x << [1]; } yield: { x }\nexport const b = all: { x << [1]; y << [2]; } yield: { [x, y] }\n`,
      [LET, ALL],
      `${DO}export const a = seq: { x << [1]; } yield: { x }\nexport const b = par: { x << [1]; y << [2]; } yield: { [x, y] }\n`
    );
  });

  it("a name of the file's own keeps, and only the import changes", () => {
    check(
      `import { let as steps } from "@typesugar/std/syntax/do";\nexport const a = steps: { x << [1]; } yield: { x }\n`,
      ["`let`, imported as `steps` is a retired form: import `seq`"],
      `import { seq as steps } from "@typesugar/std/syntax/do";\nexport const a = steps: { x << [1]; } yield: { x }\n`
    );
  });

  it("an import by name changes with its labels", () => {
    const blocks = (label: string) =>
      `export const a = ${label}: { x << [1]; } yield: { x }\nexport const b = ${label}: { x << [2]; } yield: { x }\n`;
    check(
      `import { all } from "@typesugar/std/syntax/do";\n${blocks("all")}`,
      [ALL],
      `import { par } from "@typesugar/std/syntax/do";\n${blocks("par")}`
    );
    // Both imported: the older one goes.
    check(
      `import { all, par } from "@typesugar/std/syntax/do";\nexport const c = par: { x << [3]; } yield: { x }\n${blocks("all")}`,
      [ALL],
      `import { par } from "@typesugar/std/syntax/do";\nexport const c = par: { x << [3]; } yield: { x }\n${blocks("par")}`
    );
  });

  it("the file keeps the label where the new one means something else in it", () => {
    const rest = `const par = 1;\nexport const a = all: { x << [par]; } yield: { x }\n`;
    check(
      `import { all } from "@typesugar/std/syntax/do";\n${rest}`,
      [ALL],
      `import { par as all } from "@typesugar/std/syntax/do";\n${rest}`
    );
  });

  it("an ordinary label is left alone, and so is a file that opted out", () => {
    const loop = `all: for (const x of [1]) { if (x) break all; }\n`;
    expect(transform(`${DO}${loop}`).retired).toEqual([]);
    const optedOut = `"use no typesugar";\n${DO}let: { 1; }\n`;
    expect(transform(optedOut).retired).toEqual([]);
    const off = `export function f(x: number) {\n  "use no typesugar";\n  let: { x << 1; }\n}\n`;
    check(
      `${DO}${off}export const b = let: { x << [1]; } yield: { x }\n`,
      [LET],
      `${DO}${off}export const b = seq: { x << [1]; } yield: { x }\n`
    );
    check(
      `${DO}${loop}export const b = all: { x << [1]; } yield: { x }\n`,
      [ALL],
      `${DO}${loop}export const b = par: { x << [1]; } yield: { x }\n`
    );
  });
});

describe("a macro's older name", () => {
  const TEXT = "`includeText` is a retired form: write `includeStr`";
  const file = JSON.stringify("./fixtures/retired.txt");

  it("changes at each use and in the import", () => {
    check(
      `import { comptime, includeText } from "typesugar";\nexport const a = includeText(${file});\nexport const b = [includeText(${file}), comptime(() => 1)];\n`,
      [TEXT],
      `import { comptime, includeStr } from "typesugar";\nexport const a = includeStr(${file});\nexport const b = [includeStr(${file}), comptime(() => 1)];\n`
    );
  });

  it("is not needed when the new one is imported too", () => {
    check(
      `import { includeStr, includeText } from "typesugar";\nexport const a = includeText(${file}) + includeStr(${file});\n`,
      [TEXT],
      `import { includeStr } from "typesugar";\nexport const a = includeStr(${file}) + includeStr(${file});\n`
    );
  });

  it("a name of the file's own stays, whoever chose it", () => {
    check(
      `import { includeText as read } from "typesugar";\nexport const a = read(${file});\n`,
      [TEXT],
      `import { includeStr as read } from "typesugar";\nexport const a = read(${file});\n`
    );
    const shadowed = `export const a = (includeStr: string) => includeStr + includeText(${file});\n`;
    check(
      `import { includeText } from "typesugar";\n${shadowed}`,
      [TEXT],
      `import { includeStr as includeText } from "typesugar";\n${shadowed}`
    );
  });

  it("changes behind a namespace", () => {
    check(
      `import * as t from "typesugar";\nexport const a = t.includeText(${file});\n`,
      [TEXT],
      `import * as t from "typesugar";\nexport const a = t.includeStr(${file});\n`
    );
  });

  it("stays where the file's module doesn't export the new one", () => {
    const { retired } = transform(
      `import { includeText } from "./fixtures/retired-barrel.js";\nexport const a = includeText(${file});\n`
    );
    expect(retired.map((d) => [d.data!.message, d.data!.fixes])).toEqual([[TEXT, []]]);
  });

  it("another function of that name is not it", () => {
    const code = `function includeText(s: string) { return s; }\nexport const a = includeText("x");\n`;
    expect(transform(code).retired).toEqual([]);
  });
});

describe("a tag's older name", () => {
  const SHOW = `interface Show<A> { show(a: A): string }\n`;

  it("@instance is @impl", () => {
    const instances = (tag: string) =>
      `/** @typeclass */\n${SHOW}/** ${tag} Show<number> */\nexport const showNumber: Show<number> = { show: String };\n/**\n * For text.\n * ${tag} Show<string>\n */\nexport const showString: Show<string> = { show: (s) => s };\n`;
    check(
      `import { instance, typeclass } from "@typesugar/typeclass";\n${instances("@instance")}`,
      ["`@instance` is a retired form: write `@impl`"],
      `import { impl, typeclass } from "@typesugar/typeclass";\n${instances("@impl")}`
    );
  });

  it("@deriving is @derive, as a tag and as a decorator", () => {
    const types = (name: string) =>
      `/** @${name}(Eq) */\nexport interface P { x: number }\n@${name}(Eq)\nexport class Q { constructor(public x: number) {} }\n`;
    check(
      `import { deriving } from "typesugar";\nimport { Eq } from "@typesugar/std";\n${types("deriving")}`,
      ["`@deriving` is a retired form: write `@derive`"],
      `import { derive } from "typesugar";\nimport { Eq } from "@typesugar/std";\n${types("derive")}`
    );
  });
});

describe("registerExtension and registerExtensions", () => {
  const ONE = "`registerExtension` is a retired form: write `/** @extension */` on the declaration";
  const MANY =
    "`registerExtensions` is a retired form: write `/** @extension */` on the declaration";

  it("the declaration gets the tag, and the call goes", () => {
    check(
      `import { registerExtension } from "typesugar";

function double(n: number): number { return n * 2; }
/** Half of it. */
const half = (n: number): number => n / 2;

registerExtension("number", double);
registerExtension("number", half);

export const a = (4).double() + (4).half();
`,
      [ONE],
      `
/** @extension */
function double(n: number): number { return n * 2; }
/** Half of it.
 * @extension
 */
const half = (n: number): number => n / 2;

export const a = (4).double() + (4).half();
`
    );
  });

  it("so does an object of functions", () => {
    check(
      `import { extend, registerExtensions } from "typesugar";
const Ops = { double: (n: number): number => n * 2 };
registerExtensions("number", Ops); // for tests
export const a = (4).double();
export const b = extend(4).double();
`,
      [MANY],
      `import { extend } from "typesugar";
/** @extension */
const Ops = { double: (n: number): number => n * 2 };
// for tests
export const a = (4).double();
export const b = extend(4).double();
`
    );
  });

  it("only the call goes when the declaration has the tag, or is another file's", () => {
    const rest = `/** @extension */
function double(n: number): number { return n * 2; }
`;
    const use = `export const a = [(4).double(), "a/b".basename()];\n`;
    check(
      `import { basename } from "node:path";
import { registerExtension } from "typesugar";
${rest}registerExtension("number", double);
registerExtension("string", basename);
${use}`,
      [ONE],
      `import { basename } from "node:path";\n${rest}${use}`
    );
  });

  it("a tag can go where an import or a call ends", () => {
    const use = `export const a = (4).double() + (4).half();\n`;
    const double = `function double(n: number): number { return n * 2; }\n`;
    const half = `function half(n: number): number { return n / 2; }\n`;
    check(
      `import { registerExtension } from "typesugar";\n${double}registerExtension("number", double);\nregisterExtension("number", half);\n${half}${use}`,
      [ONE],
      `/** @extension */\n${double}/** @extension */\n${half}${use}`
    );
  });

  it("the import stays for a call that stays", () => {
    const source = (tag: string, call: string) => `import { registerExtension } from "typesugar";
const { double } = { double: (n: number) => n * 2 };
${tag}function half(n: number): number { return n / 2; }
registerExtension("number", double);
${call}`;
    expect(fixed(source("", `registerExtension("number", half);\n`))).toEqual({
      messages: [ONE],
      text: source("/** @extension */\n", ""),
    });
  });

  it("one the tag can't go on is left, with what to do", () => {
    const { retired } = transform(
      `import { registerExtension } from "typesugar";\nconst { double } = { double: (n: number) => n * 2 };\nregisterExtension("number", double);\n`
    );
    expect(retired.map((d) => [d.data!.fixes, d.data!.help])).toEqual([
      [
        [],
        "Put `/** @extension */` before the declaration of what this call registers, and delete the call.",
      ],
    ]);
  });
});

describe('"use extension"', () => {
  it("goes, with its line", () => {
    check(
      `"use extension";\n\nexport const a = 1;\n`,
      ['`"use extension"` is a retired form: delete it, it has no effect'],
      `export const a = 1;\n`
    );
  });
});
