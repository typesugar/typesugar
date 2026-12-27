/**
 * A receiver's own member that can be called is never replaced by an extension, also when only an
 * index signature gives it: `ops.same(1)` of `ops: Record<string, (n: number) => number>` calls the
 * entry `same`.
 */
import { describe, expect, it } from "vitest";
import { errors, exportLine, transformOne } from "./audit/_harness.js";
import "@typesugar/macros";

const LIB = `
export function same<T>(value: T, other: unknown): string { return "the extension"; }
export const Ops = { same: <T>(value: T, other: unknown): string => "the object's" };
`;

const LOCAL = `/** @extension */ function same<T>(value: T, other: unknown): string { return ""; }`;

/** `ops.same(1)` for a receiver of the type, after the rewrite. */
function call(type: string, provider: string): string {
  const result = transformOne(
    `${provider}\ndeclare const ops: ${type};\nexport const r = ops.same(1);\n`,
    { "lib.ts": LIB },
    { strict: true }
  );
  expect(errors(result)).toEqual([]);
  return exportLine(result.code, "r")!.replace("export const r = ", "");
}

describe.each([
  ["an imported function", `import { same } from "./lib";`, "same(ops, 1);"],
  ["the file's own @extension", LOCAL, "same(ops, 1);"],
  ["a tagged object", `/** @extension */\nimport { Ops } from "./lib";`, "Ops.same(ops, 1);"],
  ["a namespace", `import * as Lib from "./lib";`, "Lib.same(ops, 1);"],
])("%s", (_, provider, rewritten) => {
  it.each([
    "Record<string, (n: number) => number>",
    "{ [name: string]: ((n: number) => number) | undefined }",
    "Record<string, ((n: number) => number) | ((n: 1) => string)>",
    "Record<`${string}me`, (n: number) => number>",
    "Record<string, Function>",
    "Record<string, any> & { same(n: number): number }",
    "Record<string, (n: number) => number> | { same(n: number): number }",
    "Readonly<Record<string, (n: number) => number>> & { tag: 1 }",
    "{ same: any }",
    "{ same: Function }",
    "{ same: Function & { tag: 1 } }",
  ])("stays out of the way of %s", (type) => {
    expect(call(type, provider)).toBe("ops.same(1);");
  });

  it.each([
    "Record<string, number>",
    "Record<string, unknown>",
    "Record<string, any>",
    "{ id: number; [more: string]: any }",
    "Record<`on${string}`, (n: number) => number>",
    "Record<number, (n: number) => number>",
    "((n: number) => number)[]",
    "Record<string, number | ((n: number) => number)>",
  ])("is called on %s, which has no such method", (type) => {
    expect(call(type, provider)).toBe(rewritten);
  });
});

it.each(["{ same: number }", "{ same: undefined }", "{ same: new () => object }"])(
  "a function is called instead of a field that can't be: %s",
  (type) => {
    expect(call(type, `import { same } from "./lib";`)).toBe("same(ops, 1);");
  }
);

it("a function is called instead of a field of type null without strictNullChecks", () => {
  const { code } = transformOne(
    `import { same } from "./lib";\ndeclare const ops: { same: null };\nexport const r = ops.same(1);\n`,
    { "lib.ts": LIB },
    { strict: false }
  );
  expect(exportLine(code, "r")).toContain("= same(ops, 1);");
});

it("a typeclass's method syntax stays out of the way of an entry too", () => {
  const code = (type: string) =>
    transformOne(`import type { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq";
type Ops = ${type};
/** @impl Eq<Ops> */
export const eqOps: Eq<Ops> = { equals: () => true, notEquals: () => false };
declare const ops: Ops;
export const r = ops.equals(ops);
`).code;
  expect(exportLine(code("{ [name: string]: (other: Ops) => boolean }"), "r")).toContain(
    "= ops.equals(ops)"
  );
  expect(exportLine(code("{ [name: string]: number }"), "r")).toContain("= eqOps.equals(ops, ops)");
});
