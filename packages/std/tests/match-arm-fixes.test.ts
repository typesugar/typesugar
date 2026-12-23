/**
 * The arms TS9226 offers to add, for tags and values that need care to write:
 * applied to the source, the match compiles.
 */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { TransformationPipeline } from "@typesugar/transformer";
import type { MacroDiagnostic } from "@typesugar/core";
import "@typesugar/macros";
import "../src/macros/index.js";

const file = new URL("./__match_arm_fixes.ts", import.meta.url).pathname;

function diagnose(code: string): MacroDiagnostic[] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    lib: ["lib.es2023.d.ts"],
  };
  const pipeline = new TransformationPipeline(options, [file], {
    readFile: (f) => (f === file ? code : ts.sys.readFile(f)),
    fileExists: (f) => f === file || ts.sys.fileExists(f),
  });
  return (pipeline.transform(file).diagnostics ?? []) as MacroDiagnostic[];
}

/** The text the one fix adds; the source with it has no diagnostics. */
function added(body: string): string {
  const code = `import { match } from "@typesugar/std";\nimport "@typesugar/std/syntax/match";\n${body}`;
  const fixes = diagnose(code).flatMap((d) => d.data?.fixes ?? []);
  expect(fixes).toHaveLength(1);
  expect(fixes[0].safe).toBe(false);
  const [edit] = fixes[0].edits;
  const fixed = code.slice(0, edit.start) + edit.newText + code.slice(edit.end);
  expect(diagnose(fixed).map((d) => d.message)).toEqual([]);
  return edit.newText;
}

describe("the arms offered for a match that isn't exhaustive", () => {
  it.each([
    [
      "a tag that isn't an identifier",
      `{ "x-k": "a" } | { "x-k": "b" }`,
      `{ "x-k": "a" }`,
      `{ "x-k": "b" }`,
    ],
    ["a numeric tag", `{ 0: "a" } | { 0: "b" }`, `{ "0": "a" }`, `{ "0": "b" }`],
    [
      "a reserved word as a tag",
      `{ default: "a" } | { default: "b" }`,
      `{ default: "a" }`,
      `{ default: "b" }`,
    ],
    [
      "a value with quotes in it",
      `{ k: "a" } | { k: "b\\"\\n'" }`,
      `{ k: "a" }`,
      `{ k: "b\\"\\n'" }`,
    ],
    ["a negative number", `{ k: 1 } | { k: -1 }`, `{ k: 1 }`, `{ k: -1 }`],
    ["null", `"a" | null`, `"a"`, `null`],
  ])("write %s, in both forms", (_what, type, has, missing) => {
    const chain = added(
      `type Q = ${type};\nexport const f = (q: Q) => match(q).case(${has}).then(1);`
    );
    expect(chain).toContain(`.case(${missing}).then(`);
    const clause = added(
      `type Q = ${type};\nexport function f(q: Q) { match: switch (q) { case ${has}: return 1; } }`
    );
    expect(clause).toContain(`case ${missing}:`);
  });

  it("are an .else() when the values can't be listed", () => {
    expect(added(`export const f = (s: string) => match(s).case("a").then(1);`)).toMatch(
      /^\.else\(/
    );
  });
});
