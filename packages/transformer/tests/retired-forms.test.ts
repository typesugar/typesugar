/**
 * TS9232: each removed name is an error once per file, and its fix leaves a
 * file that has none of them and compiles to the same code.
 */
import { describe, expect, it } from "vitest";
import { transformCode } from "../src/pipeline.js";
import { check, fixed, transform, unfixed } from "./retired-form-harness.js";

const DO = `import "@typesugar/std/syntax/do";\n`;

describe("a label's older spelling", () => {
  const LET = "`let:` was removed: write `seq:`";
  const ALL = "`all:` was removed: write `par:`";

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
      ["`let`, imported as `steps` was removed: import `seq`"],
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
    const every = "`all`, imported as `every` was removed: import `par`";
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
    "`all:` was removed: write `par:`"
  );
  // Elsewhere in the file, the loop doesn't matter.
  const loop = `par: for (const _ of [1]) break par;\n`;
  const rest = (label: string) => `${DO}${loop}export const b = ${block.replace("all", label)}\n`;
  check(rest("all"), ["`all:` was removed: write `par:`"], rest("par"));
});

describe("a macro's older name", () => {
  const TEXT = "`includeText` was removed: write `includeStr`";
  const file = JSON.stringify("./fixtures/retired.txt");

  // The function is gone, so only the fixed file expands.
  const rewritten = (code: string, messages: string[], expected: string) => {
    expect(fixed(code)).toEqual({ messages, text: expected });
    expect(transform(expected)).toMatchObject({ retired: [], others: [] });
  };

  it("changes at each use and in the import", () => {
    rewritten(
      `import { comptime, includeText } from "typesugar";\nexport const a = includeText(${file});\nexport const b = [includeText(${file}), comptime(() => 1)];\n`,
      [TEXT],
      `import { comptime, includeStr } from "typesugar";\nexport const a = includeStr(${file});\nexport const b = [includeStr(${file}), comptime(() => 1)];\n`
    );
  });

  it("is not needed when the new one is imported too", () => {
    rewritten(
      `import { includeStr, includeText } from "typesugar";\nexport const a = includeText(${file}) + includeStr(${file});\n`,
      [TEXT],
      `import { includeStr } from "typesugar";\nexport const a = includeStr(${file}) + includeStr(${file});\n`
    );
  });

  it("a name of the file's own stays, whoever chose it", () => {
    rewritten(
      `import { includeText as read } from "typesugar";\nexport const a = read(${file});\n`,
      [TEXT],
      `import { includeStr as read } from "typesugar";\nexport const a = read(${file});\n`
    );
    const shadowed = `export const a = (includeStr: string) => includeStr + includeText(${file});\n`;
    rewritten(
      `import { includeText } from "typesugar";\n${shadowed}`,
      [TEXT],
      `import { includeStr as includeText } from "typesugar";\n${shadowed}`
    );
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
      ["`@instance` was removed: write `@impl`"],
      `import { impl, typeclass } from "typesugar";\n${instances("@impl")}`
    );
  });

  it("@deriving is @derive, as a tag and as a decorator", () => {
    const OLD = "`@deriving` was removed: write `@derive`";
    const P = "export interface P { x: number }\n";
    const Q = "export class Q { constructor(public x: number) {} }\n";
    const EQ = `import { Eq } from "@typesugar/std";\n`;
    // The decorator goes next.
    check(
      `import { deriving } from "typesugar";\n${EQ}/** @deriving(Eq) */\n${P}@deriving(Eq)\n${Q}`,
      [OLD],
      `import { derive } from "typesugar";\n${EQ}/** @derive(Eq) */\n${P}/** @derive(Eq) */\n${Q}`
    );
    // With `derive` under another name, TypeScript drops the imports that only a tag uses.
    const RENAMED = /import \{ [^}]*\} from "(typesugar|@typesugar\/std)";/g;
    const own = `${EQ}export const derive = 1;\n`;
    check(
      `import { deriving } from "typesugar";\n${own}@deriving(Eq)\n${Q}`,
      [OLD],
      `import { derive as deriving } from "typesugar";\n${own}/** @derive(Eq) */\n${Q}`,
      RENAMED
    );
    check(
      `import { deriving as d } from "typesugar";\n${EQ}@d(Eq)\n${Q}`,
      [OLD],
      `import { derive as d } from "typesugar";\n${EQ}/** @derive(Eq) */\n${Q}`,
      RENAMED
    );
  });
});

describe('"use extension"', () => {
  it("goes, with its line", () => {
    check(
      `"use extension";\n\nexport const a = 1;\n`,
      ['`"use extension"` was removed: delete it, it had no effect'],
      `export const a = 1;\n`
    );
  });
});
