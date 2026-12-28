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
  mainOf,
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
    const eqOf = (code: string) => /\bequals\(a: Names[^]*?\bnotEquals\(/.exec(code)?.[0];
    expect(transformErrors(plain)).toEqual({});
    expect(transformErrors(untagged)).toEqual({});
    expect(untagged.code["main.ts"]).toContain(`a.name === b.name`);
    expect(untagged.code["main.ts"]).toContain(`!(__e0 === b.names[__i0])`);
    expect(eqOf(plain.code["main.ts"])).toContain("a.name === b.name");
    expect(eqOf(untagged.code["main.ts"])).toBe(eqOf(plain.code["main.ts"]));
  });

  it("uses the instance in scope for the elements of an array of objects", () => {
    const { exports } = runs(
      main(`import type { Eq } from "@typesugar/std";
interface Coin { cents: number }
/** @impl */ const about: Eq<Coin> = {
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

describe("the other derives use an instance of the file as Eq does", () => {
  const CENTS = "type Cents = number & { readonly __brand: 'Cents' };";

  it("Ord, for a field, the elements of an array, a brand, and a union's member", () => {
    const { exports } = runs(
      main(`import type { Ord } from "@typesugar/std";
type Sku = string & { readonly __brand: "Sku" };
const byLengthOnly = { compare: (a: string, b: string) => (a.length < b.length ? -1 : a.length > b.length ? 1 : 0) };
/** @impl */ const byLength: Ord<string> = byLengthOnly as Ord<string>;
/** @derive(Ord) */ interface T { name: string; tags: string[]; sku: Sku; note?: string | null }
const order = summon<Ord<T>>();
const t: T = { name: "b", tags: ["b"], sku: "b" as Sku, note: "b" };
const than = (other: Partial<T>) => order.compare(t, { ...t, ...other });
export const answers = [
  than({ name: "a" }), than({ name: "aa" }), than({ tags: ["a"] }), than({ tags: ["aa"] }), than({ sku: "a" as Sku }),
  than({ sku: "" as Sku }), than({ note: "a" }), than({ note: undefined }), than({ note: null }), than({ note: "aa" }),
];
/** @derive(Ord) */ type Shape = { kind: "named"; name: string } | { kind: "marked"; sku: Sku | null };
export const shapes = [
  summon<Ord<Shape>>().compare({ kind: "named", name: "b" }, { kind: "named", name: "a" }),
  summon<Ord<Shape>>().compare({ kind: "marked", sku: "bb" as Sku }, { kind: "marked", sku: "a" as Sku }),
  summon<Ord<Shape>>().compare({ kind: "marked", sku: null }, { kind: "marked", sku: "a" as Sku }),
];`)
    );
    expect(exports.answers).toEqual([0, -1, 0, -1, 0, 1, 0, 1, 1, -1]);
    expect(exports.shapes).toEqual([0, 1, -1]);
  });

  it("Hash and Show, also for an array or a tuple that they refuse without one", () => {
    const { exports } = runs(
      main(`import type { Hash, Show } from "@typesugar/std";
${CENTS}
/** @impl */ const hashText: Hash<string> = { hash: (a) => a.length };
/** @impl */ const hashList: Hash<number[]> = { hash: (a) => a.length * 100 };
/** @impl */ const showCents: Show<Cents> = { show: (a) => "$" + a / 100 };
/** @derive(Hash) */ interface H { name: string; list: number[]; note?: string }
/** @derive(Hash) */ type U = { kind: "a"; name: string } | { kind: "b"; n: number };
/** @derive(Show) */ interface S { price: Cents; all: Cents[]; more?: Cents; pair: [Cents, string]; n: number }
const h = (v: H) => summon<Hash<H>>().hash(v);
export const same = [
  h({ name: "ab", list: [1] }) === h({ name: "ba", list: [2] }),
  h({ name: "ab", list: [1] }) === h({ name: "abc", list: [1] }),
  summon<Hash<U>>().hash({ kind: "a", name: "x" }) === summon<Hash<U>>().hash({ kind: "a", name: "y" }),
];
export const shown = summon<Show<S>>().show({ price: 150 as Cents, all: [1 as Cents], pair: [2 as Cents, "s"], n: 3 });`)
    );
    expect(exports.same).toEqual([true, false, true]);
    expect(exports.shown).toBe(
      `S(price = $1.5, all = [$0.01], more = undefined, pair = [$0.02, "s"], n = 3)`
    );
  });

  it("Ord, Hash and Show use std's for a literal, a brand or an enum, which they refused", () => {
    const { exports } = runs(
      main(`import type { Hash, Ord, Show } from "@typesugar/std";
type Sku = string & { readonly __brand: "Sku" };
type Names = string[];
enum Color { Red, Green }
/** @derive(Ord) */ interface O { size: "l" | "s" | null; sku: Sku; color: Color; sizes: (1 | 2)[] }
/** @derive(Hash) */ interface H { size: "l" | "s"; sku?: Sku; color: Color }
/** @derive(Show) */ interface S { size: "l" | "s"; sku: Sku | null; color: Color; sizes: ("l" | "s")[]; names: Names }
/** @derive(Hash) */ type U = { kind: "a"; size: "l" | "s" } | { kind: "b"; color: Color };
const o: O = { size: "s", sku: "x" as Sku, color: Color.Red, sizes: [1] };
const cmp = (other: Partial<O>) => summon<Ord<O>>().compare(o, { ...o, ...other });
export const order = [cmp({}), cmp({ size: "l" }), cmp({ size: null }), cmp({ sku: "y" as Sku }), cmp({ color: Color.Green }), cmp({ sizes: [2] })];
const h = (v: H) => summon<Hash<H>>().hash(v);
const hu = (v: U) => summon<Hash<U>>().hash(v);
export const same = [
  h({ size: "l", color: 0 }) === h({ size: "l", color: 0 }), h({ size: "l", color: 0 }) === h({ size: "s", color: 0 }),
  h({ size: "l", color: 0 }) === h({ size: "l", color: 1 }), hu({ kind: "a", size: "l" }) === hu({ kind: "a", size: "s" }),
];
export const shown = summon<Show<S>>().show({ size: "s", sku: null, color: Color.Green, sizes: ["l"], names: ["n"] });`)
    );
    expect(exports.order).toEqual([0, 1, 1, -1, -1, -1]);
    expect(exports.same).toEqual([true, false, false, false]);
    expect(exports.shown).toBe(
      `S(size = "s", sku = null, color = 1, sizes = ["l"], names = ["n"])`
    );
  });

  it("Clone, only one for the type itself: a copy of a string gives a string, not a brand", () => {
    const { exports, code } = runs(
      main(`import type { Clone } from "@typesugar/std";
type Sku = string & { readonly __brand: "Sku" };
/** @impl */ const cloneText: Clone<string> = { clone: (a) => a + "!" };
/** @impl */ const cloneBits: Clone<boolean[]> = { clone: (a) => [...a, true] };
interface Address { street: string; lines: string[] }
/** @derive(Clone) */ interface T {
  name: string; tags: string[]; sku: Sku; bits: boolean[]; address: Address; more?: string; pair: [string, number];
  rest: [number, ...string[]]; one: string | number;
}
const t: T = {
  name: "a", tags: ["b"], sku: "c" as Sku, bits: [], address: { street: "d", lines: ["e"] }, pair: ["f", 1],
  rest: [1, "g"], one: "h",
};
export const copy = summon<Clone<T>>().clone(t);`)
    );
    expect(code).not.toContain("cloneText.clone(a.sku)");
    expect(exports.copy).toEqual({
      name: "a!",
      tags: ["b!"],
      sku: "c",
      bits: [true],
      address: { street: "d!", lines: ["e!"] },
      pair: ["f!", 1],
      rest: [1, "g!"],
      one: "h!",
    });
  });

  it("Debug, in the text that it prints for the other fields", () => {
    const { exports } = runs(
      main(`import type { Debug } from "@typesugar/std";
${CENTS}
/** @impl */ const debugCents: Debug<Cents> = { debug: (a) => a + "c" };
/** @derive(Debug) */ interface T { price: Cents; all: Cents[]; more?: Cents; mixed: [Cents, string, Set<number>]; s: Set<string> }
/** @derive(Debug) */ interface Gaps { all: Cents[] }
/** @derive(Debug) */ type U = { kind: "priced"; price: Cents; note?: string; more?: Cents } | { kind: "free"; reason: string };
export const texts = [
  summon<Debug<T>>().debug({ price: 1 as Cents, all: [2 as Cents], mixed: [3 as Cents, "x", new Set([4])], s: new Set(["y"]) }),
  summon<Debug<U>>().debug({ kind: "priced", price: 5 as Cents }),
  summon<Debug<U>>().debug({ kind: "free", reason: "z" }),
  summon<Debug<Gaps>>().debug({ all: [, 1] as Cents[] }),
];`)
    );
    expect(exports.texts).toEqual([
      `T { price: 1c, all: [2c], more: undefined, mixed: [3c,"x",[4]], s: ["y"] }`,
      `U_priced({"kind":"priced","price":5c})`,
      `U_free({"kind":"free","reason":"z"})`,
      // A hole is `null` in the text of an array without an instance too.
      `Gaps { all: [null,1c] }`,
    ]);
  });

  it("Json, both ways, with the check for a missing field", () => {
    const { exports } = runs(
      main(`import type { Json } from "@typesugar/std";
${CENTS}
/** @impl */ const jsonCents: Json<Cents> = {
  toJson: (a) => "$" + a,
  fromJson: (json) => {
    if (typeof json !== "string") throw new Error("not cents: " + json);
    return Number(json.slice(1)) as Cents;
  },
};
/** @derive(Json) */ interface T { price: Cents; all: Cents[]; more?: Cents; none: Cents | null; gaps: (Cents | undefined)[]; n: number }
/** @derive(Json) */ type U = { kind: "priced"; price: Cents; more?: Cents } | { kind: "free"; days: Set<string> };
const t: T = { price: 1 as Cents, all: [2 as Cents], none: null, gaps: [3 as Cents, undefined], n: 4 };
const us: U[] = [{ kind: "priced", price: 5 as Cents }, { kind: "free", days: new Set(["z"]) }];
const json = summon<Json<T>>();
const sent = (value: unknown) => JSON.parse(JSON.stringify(value));
export const written = sent(json.toJson(t));
export const read = json.fromJson(written);
export const wantRead = t;
export const writtenUs = us.map((u) => sent(summon<Json<U>>().toJson(u)));
export const readUs = writtenUs.map((u) => summon<Json<U>>().fromJson(u));
export const wantUs = us;
const errorOf = (value: unknown) => { try { json.fromJson(value); return "none"; } catch (e) { return (e as Error).message; } };
export const errors = [errorOf({ ...written, price: undefined }), errorOf({ ...written, price: 1 }), errorOf({ ...written, all: 1 })];`)
    );
    expect(exports.written).toEqual({
      price: "$1",
      all: ["$2"],
      none: null,
      gaps: ["$3", null],
      n: 4,
    });
    expect(exports.read).toEqual(exports.wantRead);
    expect(exports.writtenUs).toEqual([
      { kind: "priced", price: "$5" },
      { kind: "free", days: ["z"] },
    ]);
    expect(exports.readUs).toEqual(exports.wantUs);
    expect(exports.errors).toEqual([
      "Missing required field price",
      "not cents: 1",
      "Field all must be an array",
    ]);
  });

  // Wave 2 of PEP-073 looks up both. Until then `all` and `m` are in one format.
  it("Json and Debug not yet for a type of the project, nor for the elements of an array of it", () => {
    const { exports } = runs(
      main(`import type { Debug, Json } from "@typesugar/std";
interface Money { cents: number }
/** @impl */ const jsonMoney: Json<Money> = { toJson: (a) => "$" + a.cents, fromJson: () => ({ cents: 0 }) };
/** @impl */ const debugMoney: Debug<Money> = { debug: (a) => "$" + a.cents };
/** @derive(Json, Debug) */ interface T { all: Money[]; m: Money }
const t: T = { all: [{ cents: 1 }], m: { cents: 2 } };
export const json = summon<Json<T>>().toJson(t);
export const read = summon<Json<T>>().fromJson({ all: [{ cents: 1 }], m: { cents: 2 } });
export const text = summon<Debug<T>>().debug(t);`)
    );
    expect(exports.json).toEqual({ all: [{ cents: 1 }], m: { cents: 2 } });
    expect(exports.read).toEqual({ all: [{ cents: 1 }], m: { cents: 2 } });
    expect(exports.text).toBe(`T { all: [{"cents":1}], m: {"cents":2} }`);
  });

  it("Json and Debug for an array of such a type, as the field is an array", () => {
    const { exports } = runs(
      main(`import type { Debug, Json } from "@typesugar/std";
interface Money { cents: number }
/** @impl */ const jsonAll: Json<Money[]> = {
  toJson: (a) => a.map((m) => m.cents),
  fromJson: (json) => (json as number[]).map((cents) => ({ cents })),
};
/** @impl */ const debugAll: Debug<Money[]> = { debug: (a) => a.length + " coins" };
/** @derive(Json, Debug) */ interface T { all: Money[]; m: Money }
export const t: T = { all: [{ cents: 1 }], m: { cents: 2 } };
export const json = summon<Json<T>>().toJson(t);
export const read = summon<Json<T>>().fromJson(json);
export const text = summon<Debug<T>>().debug(t);`)
    );
    expect(exports.json).toEqual({ all: [1], m: { cents: 2 } });
    expect(exports.read).toEqual(exports.t);
    expect(exports.text).toBe(`T { all: 1 coins, m: {"cents":2} }`);
  });

  it("Default, Semigroup, Monoid and TypeGuard", () => {
    const { exports } = runs(
      main(`import type { Default, Monoid, Semigroup, TypeGuard } from "@typesugar/std";
/** @impl */ const one: Default<number> = { default: () => 1 };
/** @impl */ const times: Semigroup<number> = { combine: (a, b) => a * b };
/** @impl */ const product: Monoid<number> = { empty: () => 1, combine: (a, b) => a * b };
/** @impl */ const firstOnly: Semigroup<string[]> = { combine: (a) => a };
/** @impl */ const isShort: TypeGuard<string> = { is: (v): v is string => typeof v === "string" && v.length < 3 };
/** @derive(Default) */ interface D { n: number; list: number[]; more?: number }
/** @derive(Semigroup) */ interface S { n: number; tags: string[]; more?: number }
/** @derive(Monoid) */ interface M { n: number; s: string }
/** @derive(TypeGuard) */ interface G { name: string; tags: string[]; more?: string; pair: [string, number] }
const is = (value: unknown) => summon<TypeGuard<G>>().is(value);
const g = { name: "ab", tags: ["cd"], pair: ["ef", 1] };
export const answers = [
  summon<Default<D>>().default(),
  summon<Semigroup<S>>().combine({ n: 2, tags: ["a"], more: 3 }, { n: 4, tags: ["b"] }),
  summon<Semigroup<S>>().combine({ n: 2, tags: ["a"], more: 3 }, { n: 4, tags: ["b"], more: 5 }),
  summon<Monoid<M>>().combine(summon<Monoid<M>>().empty(), { n: 3, s: "x" }),
];
export const guards = [
  is(g), is({ ...g, name: "abc" }), is({ ...g, tags: ["abc"] }), is({ ...g, tags: "cd" }), is({ ...g, more: "abc" }),
  is({ ...g, pair: ["abc", 1] }), is({ ...g, pair: ["ab", "1"] }), is({ ...g, tags: [, "cd"] }), is({ ...g, tags: [undefined] }),
];`)
    );
    expect(exports.answers).toEqual([
      { n: 1, list: [], more: undefined },
      { n: 8, tags: ["a"], more: 3 },
      { n: 8, tags: ["a"], more: 15 },
      { n: 3, s: "x" },
    ]);
    expect(exports.guards).toEqual([true, ...Array(8).fill(false)]);
  });

  // `a.equals(a.name, b.name)`, where `a` is the value, threw when it ran.
  it("an instance with a name that the derived code uses is an error", () => {
    const own = (name: string, type: string) =>
      `/** @impl */ const ${name}: Eq<${type}> = { equals: () => true, notEquals: () => false };\n`;
    const errors = (field: string, code: string) =>
      JSON.stringify(
        transformErrors(
          transformAll(
            main(`import type { Eq } from "@typesugar/std";
interface Coin { cents: number }
${code}/** @derive(Eq) */ export interface T { field: ${field} }`)
          )
        )
      );
    const says = (name: string) =>
      `derived code can't use the instance '${name}': it uses the name '${name}' itself. Rename the constant.`;
    expect(errors("string", own("a", "string"))).toContain(says("a"));
    expect(errors("Coin", own("b", "Coin"))).toContain(says("b"));
    expect(errors("string[]", own("c", "string"))).toBe("{}");
  });

  it("the names that Debug's own code uses begin with two underscores", () => {
    const t = transformAll(
      main(`import type { Debug } from "@typesugar/std";
/** @impl */ const s: Debug<string> = { debug: () => "it" };
/** @derive(Debug) */ export interface T { list: (string | null)[] }`)
    );
    expect(transformErrors(t)).toEqual({});
  });

  it("the message for an imported one gives an import under another name", () => {
    const error = (imports: string, taken = "") =>
      JSON.stringify(
        transformErrors(
          transformAll({
            "own.ts": `import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl */ export const a: Eq<string> = { equals: () => true, notEquals: () => false };
/** @impl */ const b: Eq<number> = { equals: () => true, notEquals: () => false };
export default b;`,
            ...main(`import type { Eq } from "@typesugar/std";
${imports}
${taken}/** @derive(Eq) */ export interface T { field: ${imports.includes("b") ? "number" : "string"} }`),
          })
        )
      ).replaceAll('\\"', '"');
    expect(error(`import { a } from "./own.js";`)).toContain(
      `Import it under another name: import { a as eqString } from "./own.js"`
    );
    expect(error(`import { helper } from "./own.js";`)).toContain(
      `import { a as eqString } from "./own.js"`
    );
    expect(error(`import { a } from "./own.js";`, "const eqString = 1;\n")).toContain(
      `import { a as myEqString } from "./own.js"`
    );
    expect(error(`import b from "./own.js";`)).toContain(`import eqNumber from "./own.js"`);
  });
});

describe("a union whose kinds nothing tells apart at run time", () => {
  const eqOf = (type: string, name: string): string =>
    `/** @impl */ const ${name}: Eq<${type}> = { equals: () => true, notEquals: () => false };\n`;
  const errors = (field: string, instances: string): string[] =>
    transformErrors(
      transformAll(
        main(`import type { Eq } from "@typesugar/std";
type Sku = string & { readonly __brand: "Sku" };
type Id = string & { readonly __brand: "Id" };
${instances}/** @derive(Eq) */ export interface T { field: ${field} }`)
      )
    )["main.ts"] ?? [];

  it.each([
    ["Sku | Id", "Sku or Id", "Id"],
    ['Sku | "none"', 'Sku or "none"', '"none"'],
  ])("is refused with an instance for only one part: %s", (field, parts, other) => {
    const found = errors(field, eqOf("Sku", "eqSku"));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(
      `\`field\` can be ${parts}, and nothing tells these values apart at run time: ` +
        `eqSku is for Sku, and no instance of your own is for ${other}. Declare an instance`
    );
  });

  it("and not with one for the whole type, or for every part", () => {
    expect(errors("Sku | Id", eqOf("Sku", "eqSku") + eqOf("Sku | Id", "eqBoth"))).toEqual([]);
    expect(errors("Sku | Id", eqOf("string", "caseless"))).toEqual([]);
    // `typeof` tells these apart.
    expect(errors("Sku | number", eqOf("Sku", "eqSku"))).toEqual([]);
  });
});

it("a field that can be absent is copied by the instance for its type with null", () => {
  const { code, said } = mainOf({
    "main.ts": `import { derive } from "typesugar";
import type { Clone } from "@typesugar/std";
class Coin { constructor(readonly n: number) {} }
/** @impl */ const cloneCoin: Clone<Coin> = { clone: (c) => c };
/** @impl */ const cloneMaybe: Clone<Coin | null> = { clone: (c) => c };
/** @derive(Clone) */ export interface Purse { one: Coin | null; two?: Coin | null; three?: Coin }
`,
  });
  // 0.5 used cloneCoin for that.
  expect(said).toContain(
    "[TS9054] `two` is now copied by cloneMaybe. typesugar 0.5 used cloneCoin"
  );
  // Not `const cloneCoinNull: Clone<Coin | null> = cloneCoin`, which would throw for null.
  expect(said).toContain(
    "= help: To use cloneCoin, remove the @impl tag from cloneMaybe. Other uses of cloneMaybe change too"
  );
  expect(said).not.toContain("declare:");
  expect(code).toContain("one: cloneMaybe.clone(a.one)");
  expect(code).toContain("two: cloneMaybe.clone(");
  expect(code).toContain("three: cloneCoin.clone(");
});

describe("an optional field, whose type is the one written for it", () => {
  const maybe = (tc: string, type: string): string =>
    `/** @impl */ const maybe: ${tc}<${type} | undefined> = {} as any;`;
  const said = (tc: string, type: string, uses: string): string =>
    mainOf({
      "main.ts": `import { derive } from "typesugar";
import type { ${tc} } from "@typesugar/std";
export interface X { run: { n: number } }
${maybe(tc, type)}
/** @derive(${tc}) */ export ${uses}
`,
    }).said;

  // `undefined` isn't part of the field's type, so this is no instance for it: TS9106 names the one to have.
  it.each([
    ["Eq", "X", "interface W { a?: X }"],
    ["Eq", "X", `type W = { kind: "a"; a?: X } | { kind: "b" };`],
  ])("a derived %s has no use for an instance for %s | undefined: %s", (tc, type, uses) => {
    expect(said(tc, type, uses)).toContain(`: ${tc}<${type}> — no instance in scope`);
  });

  it.each([
    ["Semigroup", "X"],
    ["Monoid", "X"],
    ["Show", "[number, X]"],
    ["Hash", "[number, X]"],
  ])("nor has a derived %s for %s | undefined", (tc, type) => {
    const text = said(tc, type, `interface W { a?: ${type} }`);
    expect(text).toContain(`Cannot derive ${tc} for 'W'`);
    expect(text).not.toContain("strategy returned null");
  });

  it.each(["Semigroup", "Monoid"])("and two of them are no tie for a derived %s", (tc) => {
    const { said } = mainOf({
      "main.ts": `import { derive } from "typesugar";
import type { ${tc} } from "@typesugar/std";
type List = number[];
/** @impl */ export const one: ${tc}<number[] | undefined> = {} as any;
/** @impl */ export const two: ${tc}<number[] | undefined> = {} as any;
/** @derive(${tc}) */ export interface W { a?: List }
`,
    });
    expect(said).toBe("");
  });

  it("but one whose type is written with undefined does", () => {
    expect(said("Eq", "X", "interface W { a: X | undefined }")).toBe("");
  });

  it("names the type as written for a function too (TS9101)", () => {
    const text = said("Eq", "(() => void)", "interface W { a?: () => void }");
    expect(text).toContain("field `a` has type `() => void` which lacks Eq");
  });
});

describe("a derived Clone of a field that holds a function", () => {
  const FN = `type Fn = (x: number) => number;
/** @impl */ const own: Clone<TYPE> = { clone: () => (() => 7) as never };`;
  const cloneOf = (type: string, field: string) =>
    mainOf({
      "main.ts": `import { derive } from "typesugar";
import type { Clone } from "@typesugar/std";
${FN.replace("TYPE", type)}
/** @derive(Clone) */ export interface W { n: number; ${field} }
`,
    });

  it.each([
    ["Fn | undefined", "f: Fn | undefined"],
    ["Fn | null", "f: Fn | null"],
    ["Fn | null", "f?: Fn | null"],
    ["Fn[] | undefined", "f: Fn[] | undefined"],
    ["Fn", "f?: Fn"],
  ])("uses the instance for %s, for { %s }", (type, field) => {
    const { said, code } = cloneOf(type, field);
    // 0.5 used only those for the whole type of a field without `?`, and not one for an array.
    expect(said).not.toContain("error");
    expect(code).toContain("own.clone(a.f)");
  });

  it.each([
    ["Fn | undefined", "f?: Fn"],
    ["Fn | null", "f: Fn"],
  ])("but not one for %s, for { %s }", (type, field) => {
    expect(cloneOf(type, field).said).toContain("Clone<Fn> — no instance in scope");
  });
});

it("a derived Clone of an enum of numbers uses the file's Clone<number>, as Eq its Eq<number>", () => {
  const { code } = mainOf({
    "main.ts": `import { derive } from "typesugar";
import type { Clone } from "@typesugar/std";
export enum Color { Red, Green }
/** @impl */ export const cloneNumber: Clone<number> = { clone: (n) => n };
/** @derive(Clone) */ export interface Pen { color: Color }
`,
  });
  expect(code).toContain("cloneNumber.clone(");
});
