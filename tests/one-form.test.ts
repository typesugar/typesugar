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
    ["match(x, { … })", `const n = match(s, { a: 1, b: 2 } as const);`],
    ["match(x, { … })", `const n = match(s, ({ a: 1 } satisfies H));`],
    ["match(x, { … })", `import { match } from "../src/index.js";\nmatch(s, { a: 1 });`],
    [
      "match(x, { … })",
      `import { match as other } from "ts-pattern";\nimport { match } from "typesugar";\nmatch(s, { a: 1 });`,
    ],
    ["@derive as a decorator", `@derive(Eq)\ninterface P { x: number }`],
    ["@derive as a decorator", `@derive(Eq) class P { x = 1 }`],
    ["@compiled as a decorator", `class P { @compiled f() {} }`],
    ["@pure as a decorator", `class P { @pure f() {} }`],
    ["@cfgAttr as a decorator", `@cfgAttr("debug") class P {}`],
    ["@service as a decorator", `@service interface S { f(): void }`],
    ["@layer on VariableStatement", `@layer(Repo)\nconst live = impl;`],
    ["@laws on VariableStatement", `@laws(semigroupLaws) const sum = {};`],
    ["@testCases on FunctionDeclaration", `@testCases([{ a: 1 }]) function t(a: number) {}`],
    ["@logged on FunctionDeclaration", `@logged function f() {}`],
    ["@defaultValue with a literal as a decorator", `class P { @defaultValue("a") a = ""; }`],
    ["@defaultValue with a literal as a decorator", `class P { @defaultValue([-1, {}]) a = []; }`],
    ["/** @layer */", `/** @layer(Repo) */ const live = impl;`],
    ["@deriving", `@deriving(Eq) class P {}`],
    ["/** @deriving */", `/** @deriving Eq */ interface P { x: number }`],
    ["@instance", `@instance("Eq<P>") const eq = {};`],
    ["/** @contract */", `/** @contract */ function f() {}`],
    ["@mock", `@mock interface S {}`],
    ["@config.when", `@config.when("debug") class P {}`],
    ["let:", `let: { a << f(); } yield: a;`],
    ["let:", `let: { ... } yield: { ... }`],
    ["let:", `let: { /* binds */ }`],
    ["let:", `const f = () => let: { ... } yield: { ... }`],
    ["let:", "let: { if (x) /`/.test(s); }"],
    ["let:", `let: { a = f(); }`],
    ["let:", `let: {\n  const y = c ? a : b\n  z << f(y)\n} yield: z`],
    ["let:", `const r = let: { a << f(); } yield: a;`],
    ["let:", `const f = () => let: { a << f(); } yield: a;`],
    ["let:", "const s = `${a} and ${b}`;\nconst r =\nlet: { a << f(); } yield: a;"],
    ["let:", "const s = `${{ a }.a}}`, q = /[`'\"]/;\nconst r = let: { a << f(); } yield: a;"],
    ["all:", `all: { a << f(); b << g(); } yield: a;`],
    ...["f(1, §)", "x ?? §", "[§]", "({ p: §)", "`${§}`", "export default §"].map((place) => [
      "all:",
      place.replace("§", "all: { a << f(); b << g(); } yield: a"),
    ]),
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
    `@invariant((p) => p.x > 0) class P { x = 1; @defaultValue(now()) at = 0; @logged m() {} }`,
    `let all = { let: { a: 1 }, all: { b: 1 << 2 } };`,
    `function f(all: { a: number }) {}`,
    `import { match } from "path-to-regexp";\nmatch("/x", { decode });`,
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
      "  @derive(Eq) class P {}", // 5
      "  ```",
      "````md",
      "```ts",
      "@derive(Eq) class Q {}", // 9
      "```",
      "````",
      "<!-- retired-form: how to move from it -->",
      "",
      "```ts",
      "@derive(Eq) class R {}",
      "```",
      "```diff",
      "-@derive(Eq) class S {}",
      "+@deriving(Eq) class S {}", // 19
      "```",
      "- ```mts",
      "  @derive(Eq) class T {}", // 22
      "  ```",
      "> ```TypeScript",
      "> @derive(Eq) class U {}", // 25
      "> ```",
      "```",
      "@derive is what a message says",
      "```",
      "```ts",
      "/**",
      " * ```ts",
      " * f();",
      " * ```",
      " */",
      "@derive(Eq) class V {}", // 36
      "```",
      "```diff",
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,2 +1,2 @@ class W {",
      " f();",
      "@derive(Eq) class W {}", // 44: written by hand, with no space before what stays
      "```",
      "  ```diff",
      "  -@derive(Eq) class X {}",
      "  +@derive(Eq) class X {}", // 48
      "  ```",
      "- ```diff",
      "  @@ -1 +1 @@",
      "  -@derive(Eq) class Y {}",
      "  +@derive(Eq) class Y {}", // 53
      "  ```",
    ].join("\n");
    const found = [...codeIn("a.md", page)].flatMap(({ line, code }) =>
      retiredForms(code).map((f) => line + f.line)
    );
    expect(found).toEqual([5, 9, 19, 22, 25, 36, 44, 48, 53]);
  });
});
