/**
 * `@derive(Eq)` on a type with a `Set`, `Map` or `Record` in it, at any depth: std's instances
 * for them are found and filled in, with nothing to declare or import (PEP-073). Each program
 * is compiled, and the first one is run.
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, transformErrors, typecheck } from "./external-types-harness.js";

const field = (type: string) => `/** @derive(Eq) */\nexport interface S { a: ${type} }\n`;

const MODEL = {
  "model.ts": `import { Eq } from "typesugar";
export enum Color { Red = "red", Blue = "blue" }
/** @derive(Eq) */
export interface Size { width: number }
export interface Tagged { colors: Set<Color> }
`,
};

describe("a derived Eq of a type that holds containers", () => {
  it("compares what they hold", () => {
    const t = transformAll({
      "main.ts": `import { Eq } from "typesugar";
/** @derive(Eq) */
export interface Size { width: number }
/** @derive(Eq) */
export interface Product {
  id: string;
  stock: Record<string, number>;
  related: Set<string>;
  sizes: Map<string, Size>;
}
const product = (width: number, ...related: string[]): Product => ({
  id: "a",
  stock: { syd: 1 },
  related: new Set(related),
  sizes: new Map([["s", { width }]]),
});
const one = product(1, "b", "c");
export const same = [product(1, "c", "b"), product(2, "b", "c"), product(1, "b")].map((p) =>
  Product.Eq.equals(one, p)
);
`,
    });
    expect(t.diagnostics["main.ts"]).toEqual([]);
    expect(typecheck(t.code)).toEqual([]);
    expect(run(t.code, "main.ts", { "@typesugar/std": std }).same).toEqual([true, false, false]);
  });

  // The elements of a tuple of different types are read as `any`, so nothing types a callback there.
  it("type-checks an array in a tuple in an array", () => {
    const t = transformAll({
      "main.ts": `import { Eq } from "typesugar";
/** @derive(Eq) */
export interface S { a: [string[], Date]; b: [string, number[][]][]; c: Set<[string[], Date][]> }
const s = (n: number, at = 0): S => ({ a: [["a"], new Date(at)], b: [["b", [[1], [n]]]], c: new Set([[[["c"], new Date(0)] as [string[], Date]]]) });
export const same = [S.Eq.equals(s(1), s(1)), S.Eq.equals(s(1), s(2)), S.Eq.equals(s(1), s(1, 1))];
`,
    });
    expect(t.diagnostics["main.ts"]).toEqual([]);
    expect(typecheck(t.code)).toEqual([]);
    expect(run(t.code, "main.ts", { "@typesugar/std": std }).same).toEqual([true, false, false]);
  });

  it.each<[name: string, source: string, instance: string]>([
    [
      "a named union of literals, which the instance for string serves",
      `type Role = "read" | "write";\n${field("Set<Role>")}`,
      "(eqSet_eqString ??= eqSet(eqString))",
    ],
    [
      "an enum",
      `import { Color as Hue } from "./model";\n${field("Map<Hue, 1 | 2>")}`,
      "(eqMap_eqString_eqNumber ??= eqMap(eqString, eqNumber))",
    ],
    [
      "containers and arrays inside a container",
      field("Map<string, Set<string[]>>"),
      "eqMap(eqString, eqSet(eqArray(eqString)))",
    ],
    [
      "a derived type of another file",
      `import { Size } from "./model";\n${field("Set<Size>")}`,
      "(eqSet_Size ??= eqSet(Size.Eq))",
    ],
    [
      "a derived type of another file, imported as a type",
      `import type { Size } from "./model";\n${field("Set<Size>")}`,
      "Size_ts0__.Eq))",
    ],
    [
      "a type that the file doesn't import",
      `import type { Tagged } from "./model";\n/** @derive(Eq) */\nexport interface S extends Tagged { n: number }`,
      "(eqSet_eqString ??= eqSet(eqString))",
    ],
    [
      "the type itself",
      `/** @derive(Eq) */\nexport interface Tree { kids: Map<string, Tree> }`,
      "(eqMap_eqString_Tree ??= eqMap(eqString, Tree.Eq))",
    ],
    [
      "two fields of one type, which share the instance",
      `type Ids = Set<string>;\n/** @derive(Eq) */\nexport interface S { a: Ids; b?: Set<string> | null }`,
      "(eqSet_eqString ??= eqSet(eqString)).equals(a.a, b.a)",
    ],
    [
      "a variable of the file with the name of the instance",
      `const eqSet_eqString = 1;\n${field("Set<string>")}export const n = eqSet_eqString;`,
      "(eqSet_eqString_2 ??= eqSet(eqString))",
    ],
    [
      "a variable of the file with the name of the function",
      `const eqSet = 1;\n${field("Set<string>")}\nexport { eqSet };`,
      "(eqString))",
    ],
    [
      "the function imported as a type",
      `import type { eqSet } from "@typesugar/std";\n${field("Set<string>")}\nexport type F = typeof eqSet;`,
      "(eqString))",
    ],
    [
      "an instance of the file for the contents",
      `/** @impl */ export const anyCase: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};\n${field("Set<string>")}`,
      "(eqSet_anyCase ??= eqSet(anyCase))",
    ],
    [
      "contents that can be null",
      field("Map<string, number | null>"),
      "(eqMap_eqString_eq_number_or_null ??= eqMap(eqString, eq_number_or_null()))",
    ],
    ["tuples", field("Set<[string, number]>"), "eqSet(eqTuple(eqString, eqNumber))"],
    ["a Date", field("(Date | null)[]"), "eqDate.equals(__e0, b.a[__i0])"],
  ])("compiles with %s", (_name, source, instance) => {
    const t = transformAll({ ...MODEL, "main.ts": `import { Eq } from "typesugar";\n${source}` });
    expect(t.diagnostics["main.ts"]).toEqual([]);
    expect(typecheck(t.code)).toEqual([]);
    expect(t.code["main.ts"]).toContain(instance);
  });

  it.each<[name: string, source: string, note: string]>([
    [
      "a type that no package has an instance for",
      field("WeakMap<object, string>"),
      "field `a`: Eq<WeakMap<object, string>> — no instance in scope",
    ],
    [
      "contents of an unknown type",
      field("Map<string, unknown>"),
      `field \`a\`: Eq<Map<string, unknown>> uses eqMap, which needs Eq<unknown>`,
    ],
    [
      "contents without an instance",
      `interface Plain { at: Date }\n${field("Set<Plain>")}`,
      "= help: Add `/** @derive(Eq) */` to Plain (main.ts:2)",
    ],
  ])("says what is missing for %s", (_name, source, note) => {
    const t = transformAll({ "main.ts": `import { Eq } from "typesugar";\n${source}` });
    const [error, ...more] = transformErrors(t)["main.ts"] ?? [];
    expect(more).toEqual([]);
    expect(error).toContain("TS9106");
    expect(error).toContain(note);
  });
});
