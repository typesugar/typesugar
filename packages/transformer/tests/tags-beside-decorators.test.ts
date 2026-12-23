/**
 * A macro's JSDoc tag runs beside a decorator, and on a function with a
 * contract block: both rebuild the declaration, and a rebuilt one has no JSDoc.
 * Each case compiles to what it does with the tag written as a decorator too.
 */
import { afterEach, describe, expect, it } from "vitest";
import { setCfgConfig } from "@typesugar/macros";
import { transformCode } from "../src/pipeline.js";

afterEach(() => setCfgConfig({}));

let files = 0;
function compile(code: string) {
  // Inside a package, so that imports resolve from it.
  const fileName = new URL(`./beside-${files++}.virtual.ts`, import.meta.url).pathname;
  return transformCode(code, { fileName });
}

function transform(source: string) {
  const { code, diagnostics } = compile(source);
  return {
    // A decorator keeps the import of its macro, or a tag does: TypeScript removes both.
    code: code
      .replace(/beside-\d+\.virtual/g, "")
      .replace(/\/\*\*.*?\*\//gs, "")
      .replace(/^import .*$/gm, "")
      .replace(/\s+/g, " "),
    messages: diagnostics.map((d) => d.message),
  };
}

const IMPORTS = `import "@typesugar/contracts/syntax";
import { invariant, laws } from "@typesugar/contracts";
import { pure, effect } from "@typesugar/type-system";
import { cfgAttr, derive, reflect, tailrec, typeclass, impl } from "typesugar";
import { Eq } from "@typesugar/std";
`;
const P = "export class P { constructor(public x: number) {} }";
const CONTRACT = "requires: { n >= 0; }";

describe("a tag does what its decorator does", () => {
  it.each([
    ["derive", "@derive(Eq)", `@invariant((self) => self.x >= 0)\n${P}`, /P\.Eq|namespace P/],
    ["reflect", "@reflect", `@invariant((self) => self.x >= 0)\n${P}`, /__P_meta__/],
    ["derive, beside a tag's", "@reflect", `@derive(Eq)\n${P}`, /__P_meta__/],
    ["derive, beside another package's", "@derive(Eq)", `@log\n${P}`, /@log/],
    [
      "tailrec",
      "@tailrec",
      `export function sum(n: number, acc = 0): number { ${CONTRACT} return n === 0 ? acc : sum(n - 1, acc + n); }`,
      /while \(true\)/,
    ],
    [
      "pure",
      "@pure",
      `export function f(n: number): number { ${CONTRACT} count = n; return n; }`,
      /n >= 0/,
    ],
  ])("%s", (_, macro, rest, expected) => {
    const context = `${IMPORTS}declare const log: any;\nlet count = 0;\nvoid count;\n`;
    const tag = transform(`${context}/** ${macro} */\n${rest}\n`);
    expect(tag).toEqual(transform(`${context}${macro}\n${rest}\n`));
    expect(tag.code).toMatch(expected);
  });

  it("cfgAttr, which removes the declaration", () => {
    setCfgConfig({ debug: false });
    for (const rest of [
      `export function dump(n: number): number { ${CONTRACT} return n; }`,
      `@derive(Eq)\n${P}`,
    ]) {
      const removed = transform(`${IMPORTS}/** @cfgAttr("debug") */\n${rest}\n`);
      expect(removed).toEqual(transform(`${IMPORTS}@cfgAttr("debug")\n${rest}\n`));
      expect(removed.code).not.toMatch(/dump|class P/);
    }
  });

  it("impl, where the decorator that stays reads the instance", () => {
    const rest = `@laws(false)\nexport const showNumber: Show<number> = { show: String };\n`;
    const context = `${IMPORTS}/** @typeclass */\nexport interface Show<A> { show(a: A): string }\n`;
    const tag = transform(`${context}/** @impl Show<number> */\n${rest}`);
    expect(tag).toEqual(transform(`${context}@impl("Show<number>")\n${rest}`));
    expect(tag.code).toContain("get number()");
  });
});

it("the imports that only the tag uses go, as without the decorator", () => {
  const alone = `import { Eq } from "@typesugar/std";\ndeclare const log: any;\n/** @derive(Eq) */\n`;
  const importsOf = (rest: string) => compile(alone + rest).code.match(/^import .*$/gm);
  expect(importsOf(`@log\n${P}\n`)).toEqual(importsOf(`${P}\n`));
});

describe("the tag is read once", () => {
  it.each([
    ["beside a decorator", `@reflect\n${P}`],
    ["on a contract block", `export function f(n: number): number { ${CONTRACT} return n; }`],
  ])("%s", (_, rest) => {
    const { messages } = transform(`import "@typesugar/contracts/syntax";
import { reflect } from "typesugar";\n/** @derive(Missing) */\n${rest}\n`);
    expect(messages).toEqual([expect.stringContaining("Missing")]);
  });

  it("beside a decorator, where its macro doesn't apply", () => {
    const { messages } = transform(`import { reflect, tailrec } from "typesugar";
/** @reflect */\n@tailrec\nexport function f(n: number): number { return n ? f(n - 1) : n; }\n`);
    expect(messages).toEqual([expect.stringContaining("@reflect is not supported on a function")]);
  });
});
