/**
 * How a fluent `match()` types the value it reads, and which tests its
 * discriminant switch keeps.
 *
 * The expansion reads the scrutinee from a const (`const _s = s;`) and
 * switches on its discriminant. When TypeScript has narrowed `s` (by
 * assignment, `const circle: Shape = { kind: "circle", ... }`, or by control
 * flow), the const had the narrowed type, so TypeScript called `case
 * "square":` unreachable (TS2678) and `"side" in _circle` narrowed `side` to
 * `unknown` (TS18046): errors in valid code, as soon as the expansion is
 * type-checked (`typesugar check` does that for a match chain's arms). The
 * const is now asserted to the scrutinee's declared type (`const _circle =
 * circle as Shape;`); the assertion is erased from the JavaScript.
 *
 * Inside `case "circle":` the discriminant already says which variant the
 * value is, so `"radius" in _s` tested nothing the type doesn't guarantee.
 * It is emitted only when the field is optional in that variant, or the
 * discriminant doesn't determine one variant.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { transformAndRun } from "./match-exec-helpers.js";
import { plainProgram } from "./shared-pipeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The TypeScript errors in the expanded code, type-checked as a file of its own. */
function expandedTypeErrors(code: string, more: ts.CompilerOptions = {}): string[] {
  const fileName = path.resolve(here, "__match_expanded_check.ts");
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    lib: ["lib.es2023.d.ts"],
    ...more,
  };
  const program = plainProgram(new Map([[fileName, code]]), options);
  return ts
    .getPreEmitDiagnostics(program, program.getSourceFile(fileName))
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

const SHAPE = `import { match } from "@typesugar/std";
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };
`;

describe("a narrowed scrutinee is read at its declared type", () => {
  it("narrowed by assignment: the const is asserted to the declared type, and the expansion type-checks", () => {
    const r = transformAndRun(`${SHAPE}
const circle: Shape = { kind: "circle", radius: 5 };
export const area = match(circle)
  .case({ kind: "circle", radius }).then(radius * 2)
  .case({ kind: "square", side }).then(side ** 2);
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("const _circle = circle as Shape;");
    expect(expandedTypeErrors(r.code)).toEqual([]);
    expect(r.runError).toBeUndefined();
    expect(r.exports.area).toBe(10);
    // The assertion is erased.
    expect(r.js).toContain("const _circle = circle;");
  });

  it("narrowed by control flow: the same", () => {
    const r = transformAndRun(`${SHAPE}
export function notSquare(s: Shape): number {
  if (s.kind === "square") return 0;
  return match(s)
    .case({ kind: "circle", radius }).then(radius)
    .case({ kind: "square", side }).then(side ** 2);
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("const _s = s as Shape;");
    expect(expandedTypeErrors(r.code)).toEqual([]);
    expect((r.exports.notSquare as (s: unknown) => number)({ kind: "circle", radius: 3 })).toBe(3);
  });

  it("a value that is not narrowed, or narrowed only out of null, is read as it is", () => {
    const r = transformAndRun(`${SHAPE}
export const plain = (s: Shape) =>
  match(s).case({ kind: "circle", radius }).then(radius).case({ kind: "square", side }).then(side);
export function maybe(t: Shape | null): number {
  if (!t) return 0;
  return match(t).case({ kind: "circle", radius }).then(radius).case({ kind: "square", side }).then(side);
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("const _s = s;");
    expect(r.code).toContain("const _t = t;");
    expect(r.code).not.toMatch(/ as /);
    expect(expandedTypeErrors(r.code)).toEqual([]);
  });

  it("narrowed out of null and to one variant: the assertion keeps null out", () => {
    const r = transformAndRun(`${SHAPE}
export function f(t: Shape | null): number {
  if (!t || t.kind === "square") return 0;
  return match(t).case({ kind: "circle", radius }).then(radius).case({ kind: "square", side }).then(side);
}
`);
    expect(r.errors).toEqual([]);
    expect(r.code).not.toContain("null);");
    expect(r.code).toMatch(/const _t = t as /);
    expect(expandedTypeErrors(r.code)).toEqual([]);
    expect((r.exports.f as (s: unknown) => number)({ kind: "circle", radius: 4 })).toBe(4);
  });
});

describe("an exhaustive discriminant switch has no throw after it, and types as its arms", () => {
  // With every variant covered the switch can't fall out, so the expansion
  // has no \`throw new MatchError\` after it. TypeScript must see that too:
  // if it thought the switch could fall out, the IIFE would return
  // \`number | undefined\` and \`: number\` below would be TS2322.
  it("plain and narrowed scrutinees", () => {
    const r = transformAndRun(`${SHAPE}
export const plain = (s: Shape): number =>
  match(s).case({ kind: "circle", radius }).then(radius * 2).case({ kind: "square", side }).then(side ** 2);
const circle: Shape = { kind: "circle", radius: 5 };
export const area: number = match(circle)
  .case({ kind: "circle", radius }).then(radius * 2)
  .case({ kind: "square", side }).then(side ** 2);
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("const _circle = circle as Shape;");
    expect(r.code).not.toContain("MatchError");
    expect(r.code).not.toMatch(/\bbreak\b/);
    expect(expandedTypeErrors(r.code)).toEqual([]);
    expect(r.exports.area).toBe(10);
  });
});

describe("the discriminant switch tests only what the discriminant leaves open", () => {
  it("a required field of the variant the tag selects is read without an `in` test", () => {
    const r = transformAndRun(`${SHAPE}
export const area = (s: Shape) =>
  match(s).case({ kind: "circle", radius }).then(radius * 2).case({ kind: "square", side }).then(side ** 2);
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("switch (_s.kind)");
    expect(r.code).not.toContain('"radius" in');
    expect(r.code).not.toContain('"side" in');
    const area = r.exports.area as (s: unknown) => number;
    expect(area({ kind: "circle", radius: 2 })).toBe(4);
    expect(area({ kind: "square", side: 3 })).toBe(9);
  });

  it("an optional field keeps its test: an arm whose field is absent falls through", () => {
    const r = transformAndRun(`import { match } from "@typesugar/std";
type Opt = { kind: "a"; x?: number } | { kind: "b"; y: number };
export const g = (o: Opt) =>
  match(o).case({ kind: "a", x }).then(x).case({ kind: "b", y }).then(y).else(-1);
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain('"x" in _o');
    expect(r.code).not.toContain('"y" in _o');
    const g = r.exports.g as (o: unknown) => unknown;
    expect(g({ kind: "a" })).toBe(-1);
    expect(g({ kind: "a", x: 1 })).toBe(1);
  });

  it("a tag that more than one variant carries keeps the test", () => {
    const r = transformAndRun(`import { match } from "@typesugar/std";
type W = { kind: "a"; x: number } | { kind: "a"; y: string } | { kind: "b"; z: number };
export const g = (w: W) =>
  match(w).case({ kind: "a", x }).then(x).case({ kind: "b", z }).then(z).else(-1);
`);
    expect(r.code).toContain('"x" in _w');
    expect(r.code).not.toContain('"z" in _w');
    const g = r.exports.g as (o: unknown) => unknown;
    expect(g({ kind: "a", y: "s" })).toBe(-1);
  });

  it("a scrutinee of unknown type keeps every test", () => {
    const r = transformAndRun(`import { match } from "@typesugar/std";
export const g = (v: unknown) =>
  match(v).case({ kind: "user", name }).then(name).case({ kind: "bot", id }).then(id).else("other");
`);
    expect(r.code).toContain('"name" in _v');
    expect(r.code).toContain('"id" in _v');
    const g = r.exports.g as (o: unknown) => unknown;
    expect(g({ kind: "user" })).toBe("other");
  });
});

describe("an element of an array pattern, under noUncheckedIndexedAccess", () => {
  const compilerOptions: ts.CompilerOptions = { noUncheckedIndexedAccess: true };
  const HEAD = `import { match } from "@typesugar/std";
type Row = { kind: "row"; cells: (string | null)[] } | { kind: "gap" };
`;
  it.each<[what: string, source: string, args: unknown[], result: unknown]>([
    [
      "the first",
      "(xs: number[]): number => match(xs).case([x, ..._r]).then(x).else(-1)",
      [[4]],
      4,
    ],
    [
      "an exact length",
      "(xs: number[]): number => match(xs).case([_, y]).then(y).else(-1)",
      [[1, 2]],
      2,
    ],
    [
      "the last",
      "(xs: number[]): number => match(xs).case([..._i, z]).then(z).else(-1)",
      [[1, 9]],
      9,
    ],
    [
      "one of a tuple",
      "(xs: [number, string]): string => match(xs).case([_, s]).then(s)",
      [[1, "a"]],
      "a",
    ],
    [
      "one of an open tuple",
      "(xs: [number, ...string[]]): string => match(xs).case([_, s, ..._r]).then(s).else('')",
      [[1, "a"]],
      "a",
    ],
    [
      "one that can be null",
      "(xs: (string | null)[]): string | null => match(xs).case([x, ..._r]).then(x).else('none')",
      [[null]],
      null,
    ],
    [
      "one that can be undefined",
      "(xs: (string | undefined)[]): string => match(xs).case([x, ..._r]).then(x === undefined ? 'u' : x).else('none')",
      [[undefined]],
      "u",
    ],
    [
      "one of any type",
      "<T>(xs: T[], d: T): T => match(xs).case([x, ..._r]).then(x).else(d)",
      [["a"], "b"],
      "a",
    ],
    [
      "in a field",
      "(r: { cells: (string | null)[] }): string | null => match(r).case({ cells: [x, ..._r] }).then(x).else('none')",
      [{ cells: ["c"] }],
      "c",
    ],
    [
      "in a field of one member of a union",
      "(r: Row): string | null => match(r).case({ kind: 'row', cells: [x, ..._r] }).then(x).else('none')",
      [{ kind: "row", cells: ["c"] }],
      "c",
    ],
    [
      "a field of an element",
      "(xs: { n: number }[]): number => match(xs).case([{ n }, ..._r]).then(n).else(-1)",
      [[{ n: 3 }]],
      3,
    ],
    [
      "in a field of an element",
      "(xs: Row[]): string | null => match(xs).case([{ kind: 'row', cells: [x, ..._r] }, ..._s]).then(x).else('none')",
      [[{ kind: "row", cells: [null] }]],
      null,
    ],
    [
      "an array in an array",
      "(xs: (string | null)[][]): string | null => match(xs).case([[x, ..._r], ..._s]).then(x).else('none')",
      [[["d"]]],
      "d",
    ],
    [
      "a literal beside a variable",
      "(xs: number[]): number => match(xs).case([1, x]).then(x).else(-1)",
      [[1, 7]],
      7,
    ],
  ])("%s has the array's own element type", (_, source, args, result) => {
    const r = transformAndRun(`${HEAD}export const f = ${source};\n`, { compilerOptions });
    expect(r.errors).toEqual([]);
    expect(expandedTypeErrors(r.code, compilerOptions), r.code).toEqual([]);
    expect(r.runError).toBeUndefined();
    expect((r.exports.f as (...a: unknown[]) => unknown)(...args)).toBe(result);
  });

  it.each<[pattern: string, bound: string, type: string, row: object, result: unknown]>([
    ["{ ns: [..._i, z] }", "z", "number", { cells: [], ns: [1, 9] }, 9],
    ["{ ns: [_, y, ...[]] }", "y", "number", { cells: [], ns: [1, 2] }, 2],
    ["{ cells: [x, ...[]] }", "x", "string | null", { cells: [null], ns: [] }, null],
    // Tests no length, so there may be no element.
    ["{ cells: [x, ..._r] }", "x", "string | null | undefined", { cells: [], ns: [] }, undefined],
  ])("match: switch, %s", (pattern, bound, type, row, result) => {
    const r = transformAndRun(
      `import "@typesugar/std/syntax/match";
interface Row { cells: (string | null)[]; ns: number[] }
export const f = (r: Row): ${type} | "none" => {
  match: switch (r) { case ${pattern}: return ${bound}; default: return "none"; }
};
`,
      { compilerOptions }
    );
    expect(r.errors).toEqual([]);
    expect(expandedTypeErrors(r.code, compilerOptions), r.code).toEqual([]);
    expect((r.exports.f as (row: object) => unknown)(row)).toBe(result);
  });

  it("reads the element as before without the option", () => {
    const r = transformAndRun(
      `${HEAD}export const f = (xs: number[]): number => match(xs).case([x, ..._r]).then(x).else(-1);\n`
    );
    expect(r.code).toMatch(/const x = \w+\[0\];/);
  });
});
