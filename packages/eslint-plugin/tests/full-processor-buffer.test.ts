/**
 * The full processor must lint the text ESLint hands it (an unsaved editor
 * buffer, stdin), not the file on disk (deep review tooling #5).
 *
 * Runs in its own file: the full processor's pipeline is a module singleton
 * created from the tsconfig in process.cwd(), so this test points cwd at a
 * tiny temporary project before the first lint.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ESLint, Linter } from "eslint";
import tseslint from "typescript-eslint";
import { fullConfig, clearTransformCache } from "../src/index.js";
import { createFullProcessor } from "../src/full-processor.js";

let dir: string;
let previousCwd: string;

beforeAll(() => {
  previousCwd = process.cwd();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ts-eslint-full-")));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext" }, include: ["*.ts"] })
  );
  writeFileSync(join(dir, "a.ts"), "export const x = 1;\n");
  process.chdir(dir);
  clearTransformCache();
});

afterAll(() => {
  process.chdir(previousCwd);
  rmSync(dir, { recursive: true, force: true });
});

function lint(text: string) {
  const linter = new Linter({ configType: "flat", cwd: dir });
  return linter.verify(
    text,
    [{ files: ["**/*.ts"], ...fullConfig, rules: { "no-var": "error" } }] as Linter.Config[],
    { filename: join(dir, "a.ts") }
  );
}

describe("full processor lints the buffer, not the disk (tooling #5)", () => {
  it("reports problems that exist only in the unsaved buffer", () => {
    // Disk has `export const x = 1;` — no `var` anywhere.
    const msgs = lint("var x = 1;\nexport { x };\n");
    expect(msgs.map((m) => `${m.line}:${m.column} ${m.ruleId}`)).toEqual(["1:1 no-var"]);
  });

  it("follows further edits to the buffer, and back to the disk content", () => {
    expect(lint("export const x = 1;\nvar y = 2;\nexport { y };\n").map((m) => m.line)).toEqual([
      2,
    ]);
    expect(lint("export const x = 1;\n")).toEqual([]);
  });

  it("--fix with real macro expansion never corrupts the buffer", () => {
    const text = [
      `import { comptime, invariant } from "typesugar";`,
      `var a = () => invariant(1 > 0);`,
      // written the way the TS printer prints it, so this line survives the
      // transform verbatim (a line the printer reformats can't be proven
      // safe to fix, and its fix is dropped)
      `var b = 1;`,
      // what a macro computed: ESLint sees the call
      `var c = comptime(() => 1 + 2);`,
      `export { a, b, c };`,
      ``,
    ].join("\n");
    const linter = new Linter({ configType: "flat", cwd: dir });
    const r = linter.verifyAndFix(
      text,
      [{ files: ["**/*.ts"], ...fullConfig, rules: { "no-var": "error" } }] as Linter.Config[],
      { filename: join(dir, "a.ts") }
    );
    const lines = r.output.split("\n");
    // Lines the transformer left verbatim are fixed exactly as ESLint would...
    expect(lines[2]).toBe("let b = 1;");
    expect(lines[3]).toBe(`let c = comptime(() => 1 + 2);`);
    // ...a line that a macro changed differs from the original, so its fix is
    // dropped rather than applied at a wrong offset.
    expect(lines[1]).toBe(`var a = () => invariant(1 > 0);`);
    expect(r.messages.map((m) => `${m.line} ${m.ruleId} ${m.fix ? "fix" : "nofix"}`)).toEqual([
      "2 no-var nofix",
    ]);
    expect(lines[0]).toBe(`import { comptime, invariant } from "typesugar";`);
    expect(lines[4]).toBe(`export { a, b, c };`);
  });
});

// What is linted has `q.value = 5` as written, and the JavaScript `q = 5`.
describe("full processor on writes through an erased accessor", () => {
  const box = `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
`;
  const lintErased = (body: string) => {
    writeFileSync(join(dir, "box.ts"), box);
    const linter = new Linter({ configType: "flat", cwd: dir });
    const rules = { "prefer-const": "error", "no-self-assign": "error" };
    return linter
      .verify(
        `import "typesugar";\nimport { Box } from "./box.js";\n${body}\n`,
        [{ files: ["**/*.ts"], ...fullConfig, rules }] as Linter.Config[],
        { filename: join(dir, "a.ts") }
      )
      .map((m) => `${m.line}:${m.column} ${m.ruleId ?? m.message}`);
  };

  it("reports nothing that is only so in the checked text", () => {
    expect(
      lintErased(`const holder = { b: Box(1) };
const c = [Box(1)];
const fixed = Object.freeze({ b: Box(2) });
let q = Box(1);
holder.b.value = 1;
holder.b.value += 2;
c[0].value = 3;
fixed.b.value = 4;
q.value = 5;
export { q };`)
    ).toEqual([]);
  });

  it("still reports what the user wrote", () => {
    expect(
      lintErased(`const holder = { b: Box(1) };
let never = Box(1);
let q = Box(1);
q.value = 5;
holder.b = holder.b;
export { q, never };`)
    ).toEqual(["4:5 prefer-const", "7:12 no-self-assign"]);
  });

  it("tells variables of one name apart", () => {
    expect(
      lintErased(`export function a() { let q = Box(1); return q.value; }
export function b() { let q = Box(1); q.value = 5; return q.value; }
export function c() { let same = 3; return same; }
export function d() { let same = Box(2); same.value += 1; return same.value; }`)
    ).toEqual(["3:27 prefer-const", "5:27 prefer-const"]);
  });

  it("reads the code as the kind of file it is in", () => {
    // In a .tsx file `<T>` and `<any>` open an element. The processor is called
    // as ESLint does, since the parser of these tests reads no types.
    const processor = createFullProcessor();
    const file = join(dir, "a.ts");
    const [code] = processor.preprocess!(
      `import "typesugar";
import { Box } from "./box.js";
export const id = <T>(x: T) => x;
export const n = <any>1;
export function a() { let q = Box(1); q.value = 5; return q.value; }
export function b() { let never = Box(1); return never.value; }
`,
      file
    ) as string[];
    const preferConst = (name: string): Linter.LintMessage => {
      const before = code.slice(0, code.indexOf(`let ${name}`) + 4).split("\n");
      const position = { line: before.length, column: before.at(-1)!.length + 1 };
      return { ruleId: "prefer-const", message: name, severity: 2, ...position };
    };
    const kept = processor.postprocess!([[preferConst("q"), preferConst("never")]], file);
    expect(kept.map((m) => m.message)).toEqual(["never"]);
  });
});

it("--fix keeps a label the transformer left in place", () => {
  // Without `import "@typesugar/contracts/syntax"` the block isn't expanded, so
  // ESLint sees the label. Deleting it would delete the contract.
  const text = `export function half(n: number) {
  requires: {
    console.assert(n > 0);
  }
  return n / 2;
}
`;
  const result = new Linter({ configType: "flat", cwd: dir }).verifyAndFix(
    text,
    [
      { files: ["**/*.ts"], rules: { "no-unused-labels": "error" } },
      { languageOptions: { parser: tseslint.parser } },
      fullConfig,
    ] as Linter.Config[],
    { filename: join(dir, "a.ts") }
  );
  expect(result.output).toBe(text);
  expect(result.messages).toEqual([]);
});

it("hides an unused typesugar import and reports another package's", () => {
  const text = `import { Eq } from "@typesugar/std";\nimport { foo } from "lodash";\n`;
  const messages = new Linter({ configType: "flat", cwd: dir }).verify(
    text,
    [{ files: ["**/*.ts"], rules: { "no-unused-vars": "error" } }, fullConfig] as Linter.Config[],
    { filename: join(dir, "a.ts") }
  );
  expect(messages.map((m) => `${m.line}:${m.column} ${m.ruleId}`)).toEqual(["2:10 no-unused-vars"]);
});

it("the full preset alone lints .ts and .tsx files", async () => {
  const eslint = new ESLint({
    cwd: dir,
    overrideConfigFile: true,
    overrideConfig: [fullConfig, { rules: { "no-var": "error" } }],
  });
  for (const filePath of ["fixture.ts", "fixture.tsx"]) {
    const [result] = await eslint.lintText("var x = 1;\n", { filePath });
    expect(result.messages.map((m) => m.ruleId ?? m.message)).toEqual(["no-var"]);
  }
});
