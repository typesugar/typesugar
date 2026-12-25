/**
 * Which instances a derive uses for a type's fields (PEP-073 Wave 0).
 *
 * On 0.5.0 a derive compared a `string` field with `===` whatever was in scope,
 * and an array element by element, never with an `Eq` for the array. It looks
 * up both now, and only an instance with a tag counts there, because nothing
 * used one before. A field of any other type is looked up as before.
 */
import { describe, it, expect } from "vitest";
import * as std from "@typesugar/std";
import {
  run,
  transformAll,
  transformErrors,
  typecheck,
  type Files,
} from "./external-types-harness.js";

/** The names of `Eq` instances and what they do, for the tests to import or paste. */
const CASELESS = `const caseless: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};`;

/** Transforms `files`, checks the types of the output, and runs `main.ts`. */
function runs(files: Files): { exports: Record<string, any>; code: string } {
  const t = transformAll(files);
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  return { exports: run(t.code, "main.ts", { "@typesugar/std": std }), code: t.code["main.ts"] };
}

const main = (code: string): Files => ({
  "main.ts": `import { derive, summon } from "typesugar";\n${code}`,
});

describe("derived Eq uses an instance of the file for a primitive, an array or a tuple", () => {
  it("in a primitive field, a literal, a brand and an element of an array", () => {
    const { exports } = runs(
      main(`import type { Eq } from "@typesugar/std";
/** @impl */ ${CASELESS}
type Sku = string & { readonly __brand: "Sku" };
/** @derive(Eq) */ interface Item { name: string; tags: string[]; sku: Sku; skus: Sku[]; more?: string[]; note: string | null }
const item: Item = { name: "a", tags: ["b"], sku: "c" as Sku, skus: ["d" as Sku], more: ["e"], note: "f" };
const same = (other: Partial<Item>) => summon<Eq<Item>>().equals(item, { ...item, ...other });
export const answers = [
  same({ name: "A" }), same({ tags: ["B"] }), same({ sku: "C" as Sku }), same({ skus: ["D" as Sku] }),
  same({ more: ["E"] }), same({ note: "F" }),
];
export const others = [
  same({ name: "x" }), same({ tags: ["b", "b"] }), same({ skus: [] }), same({ more: undefined }), same({ note: null }),
];`)
    );
    expect(exports.answers).toEqual([true, true, true, true, true, true]);
    expect(exports.others).toEqual([false, false, false, false, false]);
  });

  it("for a tuple as a whole before its elements, and by element otherwise", () => {
    const { exports } = runs(
      main(`import type { Eq } from "@typesugar/std";
/** @impl */ ${CASELESS}
/** @impl */ const eitherWay: Eq<[string, string]> = {
  equals: ([a, b], [c, d]) => (a === c && b === d) || (a === d && b === c),
  notEquals: () => { throw new Error("not used"); },
};
/** @derive(Eq) */ interface T { pair: [string, string]; four: [string, number, boolean, string]; rest: [number, ...string[]] }
const t: T = { pair: ["a", "b"], four: ["c", 1, true, "d"], rest: [1, "e", "f"] };
const same = (other: Partial<T>) => summon<Eq<T>>().equals(t, { ...t, ...other });
export const answers = [
  same({ pair: ["b", "a"] }), same({ pair: ["A", "B"] }), same({ four: ["C", 1, true, "D"] }),
  same({ four: ["C", 2, true, "D"] }), same({ rest: [1, "E", "F"] }), same({ rest: [2, "e", "f"] }),
];`)
    );
    expect(exports.answers).toEqual([true, false, true, false, true, false]);
  });

  it("in the members of a union, and for each kind of value in a union of primitives", () => {
    const { exports } = runs(
      main(`import type { Eq } from "@typesugar/std";
/** @impl */ ${CASELESS}
/** @derive(Eq) */ type Shape = { kind: "named"; name: string } | { kind: "sized"; size: string | number };
const same = (a: Shape, b: Shape) => summon<Eq<Shape>>().equals(a, b);
export const answers = [
  same({ kind: "named", name: "a" }, { kind: "named", name: "A" }),
  same({ kind: "sized", size: "a" }, { kind: "sized", size: "A" }),
  same({ kind: "sized", size: 1 }, { kind: "sized", size: 1 }),
  same({ kind: "sized", size: 1 }, { kind: "sized", size: 2 }),
  same({ kind: "sized", size: 1 }, { kind: "sized", size: "1" }),
];`)
    );
    expect(exports.answers).toEqual([true, true, true, false, false]);
  });

  it("prefers the instance for the type itself: an enum's or a brand's own to string's", () => {
    const { code } = runs(
      main(`import type { Eq } from "@typesugar/std";
/** @impl */ ${CASELESS}
enum Size { S = "s", M = "m" }
type Sku = string & { readonly __brand: "Sku" };
const never = { equals: () => false, notEquals: () => true };
/** @impl */ const eqSize: Eq<Size> = never;
/** @impl */ const eqSku: Eq<Sku> = never;
/** @derive(Eq) */ interface T { name: string; size: Size; one: Size.S; sku: Sku }
export const eq = summon<Eq<T>>();`)
    );
    for (const use of [
      "caseless.equals(a.name, b.name)",
      "eqSize.equals(a.size, b.size)",
      "eqSize.equals(a.one, b.one)",
      "eqSku.equals(a.sku, b.sku)",
    ]) {
      expect(code).toContain(use);
    }
  });
});

describe("derived Eq as on 0.5.0", () => {
  const DERIVED = `/** @derive(Eq) */ interface Names { name: string; names: string[]; pair: [string, boolean]; more?: string }
export const eq = summon<Eq<Names>>();`;

  it("ignores an untagged instance for a primitive, and std's own", () => {
    const plain = transformAll(main(`import { Eq } from "@typesugar/std";\n${DERIVED}`));
    const untagged = transformAll(
      main(
        `import { Eq, eqString } from "@typesugar/std";\n${CASELESS}\nexport { eqString, caseless };\n${DERIVED}`
      )
    );
    const eqOf = (code: string) =>
      /^.*\bequals: .*$/m.exec(code.slice(code.indexOf("Names.Eq")))?.[0];
    expect(transformErrors(plain)).toEqual({});
    expect(transformErrors(untagged)).toEqual({});
    expect(untagged.code["main.ts"]).toContain(`a.name === b.name`);
    expect(untagged.code["main.ts"]).toContain(`!(__e0 === b.names[__i0])`);
    expect(eqOf(untagged.code["main.ts"])).toBe(eqOf(plain.code["main.ts"]));
  });

  it("still uses an untagged instance for the elements of an array of objects", () => {
    const { exports } = runs(
      main(`import type { Eq } from "@typesugar/std";
interface Coin { cents: number }
const about: Eq<Coin> = {
  equals: (a, b) => Math.abs(a.cents - b.cents) <= 1,
  notEquals: (a, b) => Math.abs(a.cents - b.cents) > 1,
};
/** @derive(Eq) */ interface Purse { coin: Coin; coins: Coin[]; more?: Coin[]; rolls: Coin[][] }
const purse = (cents: number): Purse => ({ coin: { cents }, coins: [{ cents }], more: [{ cents }], rolls: [[{ cents }]] });
export const answers = [1, 2, 3].map((cents) => summon<Eq<Purse>>().equals(purse(1), purse(cents)));`)
    );
    expect(exports.answers).toEqual([true, true, false]);
  });

  it("compares every element, a hole as well", () => {
    const { exports } = runs(
      main(`import type { Eq } from "@typesugar/std";
/** @derive(Eq) */ interface Row { cells: number[] }
export const answers = [
  summon<Eq<Row>>().equals({ cells: new Array(3) }, { cells: [1, 2, 3] }),
  summon<Eq<Row>>().equals({ cells: [1, 2, 3] }, { cells: [1, 2, 3] }),
];`)
    );
    expect(exports.answers).toEqual([false, true]);
  });
});
