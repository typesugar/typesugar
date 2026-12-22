/**
 * A GenericDerivation whose output reads a member of the typeclass's value
 * (`Ord.number`, a third-party strategy's style) is hoisted out of the
 * companion namespace, whose `Ord` member would otherwise shadow that value.
 *
 * Which module provides the value is the file's to say (CLAUDE.md "What a
 * name means in a file: imports"): the file must bind it as a value. Nothing
 * is imported on the strategy's behalf. Until PEP-060 item 13 wave 3 a
 * missing binding was filled by an import from @typesugar/macros, chosen from
 * a table of typeclass names.
 *
 * The builtin strategies inline primitive operations and never reference
 * `TC.number`, so this test installs a third-party-style strategy for std's
 * Ord (restored afterwards).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer-core";
import {
  getGenericDerivation,
  registerGenericDerivation,
  stdTypeclass,
  type GenericDerivation,
} from "@typesugar/macros";

let original: GenericDerivation | undefined;

beforeAll(() => {
  original = getGenericDerivation(stdTypeclass("Ord"));
  registerGenericDerivation(stdTypeclass("Ord"), {
    typeclassName: "Ord",
    fieldTypeclass: stdTypeclass("Ord"),
    hasFieldInstance: (t) => t === "number",
    deriveProduct: (_ctx, typeName, meta) =>
      `({ compare: (a: ${typeName}, b: ${typeName}): number => ${meta
        .fieldNames!.map((n) => `Ord.number.compare(a.${n}, b.${n})`)
        .join(" || ")} })`,
  });
});

afterAll(() => {
  if (original) registerGenericDerivation(stdTypeclass("Ord"), original);
});

describe("@derive with a strategy referencing TC.<primitive>", () => {
  it("two @derive(Ord) types in one file: hoisted, no import injected, and the output runs", () => {
    const r = transformCode(
      `import { Ord } from "typesugar";
/** @derive(Ord) */
export interface A { x: number }
/** @derive(Ord) */
export interface B { y: number }`,
      { fileName: "derive-two-ord.ts" }
    );
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.code).not.toContain("@typesugar/macros");
    expect(r.code.match(/import\s*\{[^}]*\bOrd\b[^}]*\}/g) ?? []).toHaveLength(1);

    const js = ts.transpileModule(r.code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const mod = { exports: {} as Record<string, any> };
    const stub = {
      Ord: { number: { compare: (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0) } },
    };
    new Function("module", "exports", "require", js)(mod, mod.exports, (s: string) =>
      s === "typesugar" ? stub : {}
    );
    expect(mod.exports.A.Ord.compare({ x: 1 }, { x: 2 })).toBe(-1);
    expect(mod.exports.B.Ord.compare({ y: 3 }, { y: 2 })).toBe(1);
  });

  it("a type-only import of the typeclass is an error, not a silent import from another module", () => {
    const r = transformCode(
      `import type { Ord } from "typesugar";
/** @derive(Ord) */
export interface A { x: number }`,
      { fileName: "derive-type-only-ord.ts" }
    );
    const errors = r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
    expect(errors.join("\n")).toMatch(/binds 'Ord' only as a type/);
    expect(r.code).not.toContain("@typesugar/macros");
  });
});
