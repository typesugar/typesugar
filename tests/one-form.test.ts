/**
 * The docs, READMEs, examples, templates and agent files use the kept form of
 * each feature (PEP-070). `node scripts/one-form.mjs` lists what doesn't.
 */

import { describe, it, expect } from "vitest";
import * as path from "node:path";
import { check, codeIn, filesToCheck, retiredForms } from "../scripts/one-form.mjs";

const ROOT = path.resolve(__dirname, "..");
const forms = (code: string) => retiredForms(code).map((f) => `${f.line} ${f.form}`);

describe("one form per feature", () => {
  it("nothing that people copy from has a retired form", () => {
    const files = filesToCheck(ROOT);
    for (const file of [
      "README.md",
      "docs/guides/pattern-matching.md",
      "docs/examples/std/do-notation.ts",
      "packages/std/README.md",
      "packages/transformer/ai/AGENTS.md",
      "packages/transformer/templates/app/src/main.ts",
      "examples/standalone/hello-world/src/main.ts",
    ]) {
      expect(files).toContain(file);
    }
    expect(check(ROOT, files).map((f) => `${f.file}:${f.line}: ${f.form}: write ${f.use}`)).toEqual(
      []
    );
  });

  it.each([
    ["match(x, { … })", `const n = match(s, { circle: ({ r }) => r, _: () => 0 });`],
    ["@derive as a decorator", `@derive(Eq)\ninterface P { x: number }`],
    ["@derive as a decorator", `@derive(Eq) class P { x = 1 }`],
    ["/** @compiled */ on a member", `class P {\n  /** @compiled */\n  f() {}\n}`],
    ["@fused as a decorator", `@fused class P {}`],
    ["@pure as a decorator", `class P { @pure f() {} }`],
    ["@cfgAttr as a decorator", `@cfgAttr("debug") class P {}`],
    ["@service as a decorator", `@service interface S { f(): void }`],
    ["@layer on VariableStatement", `@layer(Repo)\nconst live = impl;`],
    ["@laws on VariableStatement", `@laws(semigroupLaws) const sum = {};`],
    ["@testCases on FunctionDeclaration", `@testCases([{ a: 1 }]) function t(a: number) {}`],
    ["@logged on FunctionDeclaration", `@logged function f() {}`],
    ["@defaultValue with a literal as a decorator", `class P { @defaultValue("a") a = ""; }`],
    ["@deriving", `@deriving(Eq) class P {}`],
    ["/** @deriving */", `/** @deriving Eq */ interface P { x: number }`],
    ["@instance", `@instance("Eq<P>") const eq = {};`],
    ["/** @contract */", `/** @contract */ function f() {}`],
    ["@mock", `@mock interface S {}`],
    ["@config.when", `@config.when("debug") class P {}`],
    ["let:", `let: { a << f(); } yield: a;`],
    ["let:", `const r = let: { a << f(); } yield: a;`],
    ["let:", `const f = () => let: { a << f(); } yield: a;`],
    ["let:", "const s = `${a} and ${b}`;\nconst r =\nlet: { a << f(); } yield: a;"],
    ["let:", "const s = `${{ a }.a}}`, q = /[`'\"]/;\nconst r = let: { a << f(); } yield: a;"],
    ["all:", `all: { a << f(); b << g(); } yield: a;`],
    ["includeText", `import { includeText } from "typesugar";`],
    ["registerExtension", `registerExtension("number", double);`],
    ["registerExtensions", `registerExtensions("number", NumberOps);`],
    ['"use extension"', `"use extension";\nexport function f() {}`],
  ])("finds %s", (form, code) => {
    expect(forms(code)).toEqual([expect.stringMatching(/^\d+ /)]);
    expect(retiredForms(code)[0].form).toBe(form);
  });

  it.each([
    `const n = match(s).case({ kind: "circle", r }).then(r).else(0);`,
    `match: switch (s) { case { kind: "circle", r }: return r; }`,
    `/** @derive(Eq) */ class P { x = 1 }`,
    `const live = layer<Repo, [Db]>(impl);`,
    `laws(sum, semigroupLaws, { arbitrary });\ntestCases(t, [[1]]);`,
    `seq: { a << f(); } yield: a;\npar: { a << f(); } yield: a;`,
    `@invariant((p) => p.x > 0) class P { x = 1; @defaultValue(now()) at = 0; @logged m() {} @compiled f() {} }`,
    `let all = { let: { a: 1 }, all: { b: 2 } };`,
    `const s = "let: { }"; // let: { a << f(); }`,
  ])("finds nothing in %s", (code) => {
    expect(forms(code)).toEqual([]);
  });

  it("reads the TypeScript blocks of a page, and the line in the page", () => {
    const page = [
      "```ts",
      "const a = 1;",
      "```",
      "  ```typescript",
      "  @derive(Eq) class P {}",
      "  ```",
      "````md",
      "```ts",
      "@derive(Eq) class Q {}",
      "```",
      "````",
      "<!-- retired-form: how to move from it -->",
      "",
      "```ts",
      "@derive(Eq) class R {}",
      "```",
    ].join("\n");
    const found = [...codeIn("a.md", page)].flatMap(({ line, code }) =>
      retiredForms(code).map((f) => line + f.line)
    );
    expect(found).toEqual([5]);
  });
});
