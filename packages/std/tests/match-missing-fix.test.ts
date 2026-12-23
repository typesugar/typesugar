/**
 * The arms TS9226 offers to add: applied to the source, the match compiles.
 */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { TransformationPipeline } from "@typesugar/transformer";
import type { MacroDiagnostic } from "@typesugar/core";
import "@typesugar/macros";
import "../src/macros/index.js";

const file = new URL("./__match_missing_fix.ts", import.meta.url).pathname;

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

/** The text the fix adds; the source with it has no diagnostics. */
function added(body: string): string {
  const code = `import { match } from "@typesugar/std";\nimport "@typesugar/std/syntax/match";\n${body}`;
  const fixes = diagnose(code).flatMap((d) => d.data?.fixes ?? []);
  expect(fixes.map((f) => f.id)).toEqual(["add-missing-arms"]);
  const [edit] = fixes[0].edits;
  const fixed = code.slice(0, edit.start) + edit.newText + code.slice(edit.end);
  expect(diagnose(fixed).map((d) => d.message)).toEqual([]);
  return edit.newText;
}

describe("the arms offered for a match that isn't exhaustive", () => {
  it("test the tag the variants share, in both forms", () => {
    const type = `type E = { type: "down" | "up" } | { type: "click" } | null;\n`;
    const chain = added(
      `${type}export const f = (e: E) => match(e).case({ type: "down" }).then(1).case({ type: "click" }).then(2);`
    );
    expect(chain).toContain(`.case({ type: "up" })`);
    expect(chain).toContain(`.case(null)`);
    const clauses = added(
      `${type}export function f(e: E) { match: switch (e) { case { type: "down" }: return 1; case null: return 2; } }`
    );
    expect(clauses).toContain(`case { type: "up" }:`);
    expect(clauses).toContain(`case { type: "click" }:`);
  });

  it("test the tag the other arms test, when the variants have two", () => {
    const text = added(
      `type R = { ok: true; k: "a" } | { ok: false; k: "b" };
export const f = (r: R) => match(r).case({ k: "a" }).then(1);`
    );
    expect(text).toContain(`.case({ k: "b" })`);
  });

  it("cover a variant whose arm tests a field another variant with its tag lacks", () => {
    const text = added(
      `type P = { k: "a"; note: string | undefined } | { k: "a"; other: 1 } | { k: "b" } | { k: "c" };
export const f = (v: P) => "other" in v || v.k === "c" ? 0
  : match(v).case({ k: "a", note }).then(note).case({ k: "b" }).then(1).case({ k: "c" }).then(2);`
    );
    expect(text).toContain(`.case({ k: "a" })`);
  });
});
