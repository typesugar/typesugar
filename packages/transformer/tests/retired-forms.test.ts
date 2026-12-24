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

/** `code` reports `message` without a fix; returns the help. */
function unfixed(code: string, message: string) {
  const { retired } = transform(code);
  expect(retired.map((d) => [d.data!.message, d.data!.fixes])).toEqual([[message, []]]);
  return retired[0].data!.help;
}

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

  it("an import from a file of the project changes where that file has the new one", () => {
    const block = (label: string) => `export const a = ${label}: { x << [1]; } yield: { x }\n`;
    const from = (names: string, file: string) =>
      `import { ${names} } from "./fixtures/retired-${file}.js";\n`;
    check(from("all", "labels") + block("all"), [ALL], from("par", "labels") + block("par"));
    check(from("all", "renamed") + block("all"), [ALL], from("par", "renamed") + block("par"));
  });

  it("an import from a file without the new one is left", () => {
    const block = (label: string) => `export const a = ${label}: { x << [1]; } yield: { x }\n`;
    const help = (file: string) =>
      `\`par:\` does the same. "./fixtures/${file}.js" doesn't export \`par\`: ` +
      "export it there, or import it from where `all` comes from.";
    const from = (names: string, file: string) =>
      `import { ${names} } from "./fixtures/${file}.js";\n`;
    const every = "`all`, imported as `every` is a retired form: import `par`";
    expect(unfixed(from("all", "retired-label") + block("all"), ALL)).toBe(help("retired-label"));
    expect(unfixed(from("all as every", "retired-label") + block("every"), every)).toBe(
      help("retired-label")
    );
    // Its `par` is another export.
    expect(unfixed(from("all", "retired-label-beside") + block("all"), ALL)).toBe(
      help("retired-label-beside")
    );
  });

  it("isn't what an error suggests", () => {
    const { others } = transform(
      `${DO}export const a = all: { x << [1]; y << [x]; } yield: { y }\n`
    );
    expect(others.join()).toContain("Use seq: for sequential/dependent bindings");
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

it("a label's older spelling stays inside a loop that has the new one", () => {
  const block = `all: { x << [1]; y << [2]; } yield: { [x, y] }`;
  unfixed(
    `${DO}export const a = [] as number[][];\npar: for (const _ of [1]) { a.push(...(${block})); break par; }\n`,
    "`all:` is a retired form: write `par:`"
  );
  // Elsewhere in the file, the loop doesn't matter.
  const loop = `par: for (const _ of [1]) break par;\n`;
  const rest = (label: string) => `${DO}${loop}export const b = ${block.replace("all", label)}\n`;
  check(rest("all"), ["`all:` is a retired form: write `par:`"], rest("par"));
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
      `import { instance, typeclass } from "typesugar";\n${instances("@instance")}`,
      ["`@instance` is a retired form: write `@impl`"],
      `import { impl, typeclass } from "typesugar";\n${instances("@impl")}`
    );
  });

  it("has no fix where the package of its import isn't found", () => {
    const code = `import { instance } from "@typesugar/typeclass";\n${SHOW}/** @instance Show<number> */\nexport const showNumber: Show<number> = { show: String };\n`;
    const { diagnostics } = transformCode(code, { fileName: "/nowhere/a.ts" });
    const retired = diagnostics.filter((d) => d.code === 9232);
    expect(retired.map((d) => d.data!.fixes)).toEqual([[]]);
  });

  it("@deriving is @derive, as a tag and as a decorator", () => {
    const types = (name: string) =>
      `/** @${name}(Eq) */\nexport interface P { x: number }\n@${name}(Eq)\nexport class Q { constructor(public x: number) {} }\n`;
    check(
      `import { deriving } from "typesugar";\nimport { Eq } from "@typesugar/std";\n${types("deriving")}`,
      ["`@deriving` is a retired form: write `@derive`"],
      `import { derive } from "typesugar";\nimport { Eq } from "@typesugar/std";\n${types("derive")}`
    );
    const own = `import { Eq } from "@typesugar/std";\nexport const derive = 1;\n${types("deriving").replace("/** @deriving(Eq) */\n", "")}`;
    expect(fixed(`import { deriving } from "typesugar";\n${own}`).text).toBe(
      `import { derive as deriving } from "typesugar";\n${own}`
    );
    const as = (name: string) =>
      `import { ${name} as d } from "typesugar";\nimport { Eq } from "@typesugar/std";\n@d(Eq)\nexport class P { constructor(public x: number) {} }\n`;
    expect(fixed(as("deriving")).text).toBe(as("derive"));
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
      `/** @extension */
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

  const IMPORTS = `import { registerExtension, registerExtensions } from "typesugar";\n`;
  const HALF = `function half(n: number): number { return n / 2; }\n`;

  it.each([
    [
      "taken from an object",
      `const { double } = { double: (n: number) => n * 2 };\nregisterExtension("number", double);`,
    ],
    [
      "that comes after something on its line",
      `const two = 2; function double(n: number) { return n * two; }\nregisterExtension("number", double);`,
    ],
    [
      "merged with a namespace",
      `function double(n: number) { return n * 2; }\nnamespace double { export const by = 2; }\nregisterExtension("number", double);`,
    ],
  ])("a function %s is left, with what to do", (_, code) => {
    expect(unfixed(IMPORTS + code, ONE)).toMatch(
      /^Put `\/\*\* @extension \*\/` before the declaration .* delete the call/
    );
  });

  it.each([
    ["in a `let`", `let Ops = { double: (n: number) => n * 2 };`],
    [
      "that is a namespace of more than functions",
      `namespace Ops { export const double = (n: number) => n * 2; }`,
    ],
    [
      "in two namespaces",
      `namespace Ops { export function double(n: number) { return n * 2; } }\nnamespace Ops { export function half(n: number) { return n / 2; } }`,
    ],
  ])("an object %s is left", (_, declaration) => {
    unfixed(`${IMPORTS}${declaration}\nregisterExtensions("number", Ops);`, MANY);
  });

  it("the call for the other kind of value is left", () => {
    unfixed(`${IMPORTS}const Ops = { half };\nregisterExtension("number", Ops);\n${HALF}`, ONE);
    unfixed(`${IMPORTS}${HALF}registerExtensions("number", half);\n`, MANY);
  });

  it("both functions' calls go in one fix, with what is left worked out from both", () => {
    const FIX = "Replace the registrations with /** @extension */ tags";
    // A name between the two, or two imports: separate edits, that both apply.
    const ONE_IMPORT = `import { registerExtension, extend, registerExtensions } from "typesugar";\n`;
    const Ops = `const Ops = { double: (n: number): number => n * 2 };\n`;
    const calls = `registerExtension("number", half);\nregisterExtensions("number", Ops);\n`;
    const rest = `export const four = extend(4).double()\n`;
    const { retired } = transform(`${ONE_IMPORT}${HALF}${Ops}${rest}${calls}`);
    expect(retired.map((d) => d.data!.message)).toEqual([ONE, MANY]);
    expect(retired.map((d) => d.data!.fixes.map((f) => f.description))).toEqual([[FIX], [FIX]]);
    expect(retired[1].data!.fixes).toEqual(retired[0].data!.fixes);

    const tagged = `/** @extension */\n${HALF}/** @extension */\n${Ops}`;
    // The next line doesn't join the one before them.
    const next = `(() => console.log((4).half()))();\n`;
    expect(fixed(`${ONE_IMPORT}${HALF}${Ops}${rest}${calls}${next}`)).toEqual({
      messages: [ONE, MANY],
      text: `import { extend } from "typesugar";\n${tagged}${rest};${next}`,
    });
    // The file stays a module.
    const TWO_IMPORTS = `import { registerExtension } from "typesugar";\nimport { registerExtensions } from "typesugar";\n`;
    const use = `console.log((4).half());\n`;
    expect(fixed(`${TWO_IMPORTS}${HALF}${Ops}${calls}${use}`).text).toBe(
      `export {};\n${tagged}${use}`
    );
    // An import between other statements goes with the calls after it.
    const middle = `export const n = 4\nimport { extend, registerExtension, registerExtensions } from "typesugar";\n`;
    expect(fixed(`${HALF}${Ops}${middle}${calls}${next}`).text).toBe(
      `${tagged}export const n = 4\nimport { extend } from "typesugar";\n${next}`
    );
    expect(fixed(`${HALF}${Ops}${middle.replace("extend, ", "")}${calls}${next}`).text).toBe(
      `${tagged}export const n = 4\n;${next}`
    );
    // A function's method and an object's, of one name: the first call wins, not the first declaration.
    const Money = `const Money = { half: (n: number): string => "$" + n / 2 };\n`;
    const both = `registerExtension("number", half);\nregisterExtensions("number", Money);\n`;
    const texts = transform(
      `${ONE_IMPORT}${Money}${HALF}${both}export const a = [(4).half(), extend];\n`
    );
    expect(texts.retired.map((d) => d.data!.fixes)).toEqual([[], []]);
  });

  it.each(["Record<string, (n: number) => number>", "any", "object"])(
    "an object of type %s, which hides its names, is left",
    (type) => {
      const Ops = `const Ops: ${type} = { half: (n: number) => n / 2 };\n`;
      unfixed(`${IMPORTS}${Ops}registerExtensions("number", Ops);\n`, MANY);
    }
  );

  it("an object whose type names some of what it holds is tagged", () => {
    const Ops = `interface Named { half(n: number): number; [other: string]: (n: number) => number }
const Ops: Named = { half: (n) => n / 2 };\n`.split("\nconst");
    const use = "export const four = (8).half();\n";
    check(
      `import { registerExtensions } from "typesugar";\n${Ops.join("\nconst")}registerExtensions("number", Ops);\n${use}`,
      [MANY],
      `${Ops.join("\n/** @extension */\nconst")}${use}`
    );
  });

  it("a function without a parameter, which the tag refuses, is left", () => {
    unfixed(`${IMPORTS}const two = () => 2;\nregisterExtension("number", two);\n`, ONE);
    unfixed(`${IMPORTS}function two() { return 2; }\nregisterExtension("number", two);\n`, ONE);
  });

  it("a call for an import doesn't decide which declaration wins", () => {
    const Ops = `const Ops = { basename: (s: string): string => s + "!" };\n`;
    const use = `export const a = "a/b".basename();\n`;
    const { retired } = transform(
      `import { basename } from "node:path";\n${IMPORTS}${Ops}registerExtension("string", basename);\nregisterExtensions("string", Ops);\n${use}`
    );
    const FIX = ["Replace the registrations with /** @extension */ tags"];
    expect(retired.map((d) => d.data!.fixes.map((f) => f.description))).toEqual([FIX, FIX]);
  });

  it("the calls stay when another declaration would win", () => {
    const Plain = `const Plain = { show: (n: number): string => String(n) };\n`;
    const Money = `const Money = { show: (n: number): string => "$" + n.toFixed(2) };\n`;
    const calls = `registerExtensions("number", Money);\nregisterExtensions("number", Plain);\n`;
    const use = `export const a = (4).show();\n`;
    const source = (declarations: string) =>
      `import { registerExtensions } from "typesugar";\n${declarations}${calls}${use}`;
    unfixed(source(Plain + Money), MANY);
    check(
      source(Money + Plain),
      [MANY],
      `/** @extension */\n${Money}/** @extension */\n${Plain}${use}`
    );
    // The tagged one is after the call that registers the other.
    unfixed(source(`${Plain}`).replace(use, `/** @extension */\n${Money}${use}`), MANY);
  });

  it("the next line doesn't join the one before", () => {
    const rows = `const table = [[1, 2], [3, 4]]
function first(n: number[]): number { return n[0] }
export const rows = table
`;
    const { text } = fixed(`import { registerExtension } from "typesugar"
${rows}registerExtension("Array", first)

;[1].forEach((x) => rows.push([x]))
`);
    expect(text).toBe(
      `${rows.replace("function", "/** @extension */\nfunction")};[1].forEach((x) => rows.push([x]))\n`
    );
    // With a semicolon of its own, it needs no other.
    const n = `const n = 4;\n`;
    const own = (tag: string, call: string) =>
      `import { registerExtension } from "typesugar";\n${tag}${HALF}${n}${call}(n).half();\nexport {};\n`;
    expect(fixed(own("", `registerExtension("number", half);\n`)).text).toBe(
      own("/** @extension */\n", "").replace(/^import .*\n/, "")
    );
  });

  it("a call or an import with a comment of its own stays", () => {
    const half = `function half(n: number): number { return n / 2; }\n`;
    const start = `${IMPORTS}${half}`;
    unfixed(`${start}registerExtension("number", /* why */ half);`, ONE);
    unfixed(`${start}// @ts-ignore\nregisterExtension("number", half);`, ONE);
    const named = `import { /* for tests */ registerExtension } from "typesugar";\n`;
    expect(fixed(`${named}${half}registerExtension("number", half);\n`).text).toBe(
      `${named}/** @extension */\n${half}`
    );
  });

  it("a file stays a module", () => {
    const double = `function double(n: number): number { return n * 2; }\nconsole.log((4).double());\n`;
    const { text } = fixed(
      `import { registerExtension } from "typesugar";\n${double}registerExtension("number", double);\n`
    );
    expect(text).toBe(`export {};\n/** @extension */\n${double}`);
  });

  it("one for an import does nothing, and says how an import gives methods", () => {
    const text = `import * as p from "node:path";\nimport { registerExtensions } from "typesugar";\nexport const a = p.sep;\n`;
    const { retired } = transform(`${text}registerExtensions("string", p);\n`);
    expect(retired[0].data).toMatchObject({
      message:
        "`registerExtensions` is a retired form: delete the call, it does nothing for an import",
      fixes: [{ description: "Delete the registrations, which do nothing here" }],
    });
    // The help of one without a fix.
    const { retired: own } = transform(`${text}// @ts-ignore\nregisterExtensions("string", p);\n`);
    expect(own[0].data).toMatchObject({
      help: expect.stringMatching(/^Delete the call\. A function that a file imports/),
      fixes: [],
    });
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
