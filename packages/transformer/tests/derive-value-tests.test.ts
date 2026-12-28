/**
 * What a derived `TypeGuard`, and `fromJson` of a derived `Json`, accept: they test a value for
 * the type the checker has for each field, however that type is written.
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

function runs(code: string, more: Files = {}): Record<string, any> {
  const t = transformAll({ ...more, "main.ts": `import { summon } from "typesugar";\n${code}` });
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  return run(t.code, "main.ts", { "@typesugar/std": std });
}

function errorsOf(code: string): string {
  return JSON.stringify(
    transformErrors(transformAll({ "main.ts": `import { summon } from "typesugar";\n${code}` }))
  );
}

/** What `is` of the derived guard for `T`, which `types` declare, says of each value. */
function guards(types: string, values: string): boolean[] {
  return runs(`import type { TypeGuard } from "@typesugar/std";
${types}
const guard = summon<TypeGuard<T>>();
export const answers = [${values}].map((v: unknown) => guard.is(v));`).answers;
}

/** What `fromJson` of the derived `Json` for `T` gives for each value, or the error's message. */
function reads(types: string, values: string): unknown[] {
  return runs(`import type { Json } from "@typesugar/std";
${types}
const json = summon<Json<T>>();
export const answers = [${values}].map((v: unknown) => {
  try { return json.fromJson(v); } catch (e) { return (e as Error).message; }
});`).answers;
}

describe("a derived TypeGuard", () => {
  it("tests what is in an array, a tuple, a Set, a Map and a nested object", () => {
    const good = `{ list: [1], pair: [1, "a"], in: { n: 1 }, set: new Set(["a"]), map: new Map([["a", 1]]) }`;
    expect(
      guards(
        `interface Inner { n: number }
/** @derive(TypeGuard) */
interface T { list: number[]; pair: [number, string]; in: Inner; set: Set<string>; map: Map<string, number> }
const good = ${good};`,
        `good, { ...good, list: {} }, { ...good, list: ["a"] }, { ...good, pair: [1] }, { ...good, pair: ["a", 1] },
  { ...good, in: {} }, { ...good, set: {} }, { ...good, set: new Set([1]) }, { ...good, map: new Map([[1, 1]]) }, null, 1`
      )
    ).toEqual([true, ...Array(10).fill(false)]);
  });

  it("tests a type behind an alias, an import or a type parameter", () => {
    const { answers } = runs(
      `import type { TypeGuard } from "@typesugar/std";
import type { Role as Rank } from "./roles.js";
type Id = string | number;
type Maybe<A> = A | null;
/** @derive(TypeGuard) */ interface T { id: Id; role: Rank; other: Maybe<Rank>; more?: Rank }
const good = { id: 1, role: "admin", other: null };
export const answers = [
  good, { ...good, id: "a", other: "user", more: "user" }, { ...good, id: true }, { ...good, role: "guest" },
  { ...good, other: "guest" }, { ...good, more: "guest" }, { id: 1, role: "admin" },
].map((v: unknown) => summon<TypeGuard<T>>().is(v));`,
      { "roles.ts": `export type Role = "admin" | "user";` }
    );
    expect(answers).toEqual([true, true, false, false, false, false, false]);
  });

  it("goes by the type, not by its name", () => {
    expect(
      guards(
        `interface Date { day: number }
export {};
/** @derive(TypeGuard) */ interface T { at: Date }`,
        `{ at: { day: 1 } }, { at: new globalThis.Date() }`
      )
    ).toEqual([true, false]);
  });

  it("tests a type that holds itself, and one that holds another that holds it", () => {
    expect(
      guards(
        `/** @derive(TypeGuard) */ interface T { n: number; kids: T[]; owner?: Owner }
interface Owner { name: string; tree: T | null }`,
        `{ n: 1, kids: [{ n: 2, kids: [] }] }, { n: 1, kids: [{ n: "2", kids: [] }] },
  { n: 1, kids: [], owner: { name: "a", tree: { n: 1, kids: [] } } },
  { n: 1, kids: [], owner: { name: "a", tree: { n: 1 } } }`
      )
    ).toEqual([true, false, true, false]);
  });

  it("tests the fields of a union's members, also of two with one tag", () => {
    expect(
      guards(
        `/** @derive(TypeGuard) */
type T = { kind: "a"; n: number } | { kind: "a"; s: string } | { kind: "b"; list: string[] };`,
        `{ kind: "a", n: 1 }, { kind: "a", s: "x" }, { kind: "a" }, { kind: "b", list: ["x"] }, { kind: "b", list: [1] }, { kind: "c" }`
      )
    ).toEqual([true, true, false, true, false, false]);
  });

  it("tests every field of a type with hundreds", () => {
    const fields = Array.from({ length: 250 }, (_, i) => `f${i}: number;`).join(" ");
    expect(
      guards(
        `/** @derive(TypeGuard) */ interface T { ${fields} }
const all = Object.fromEntries(Array.from({ length: 250 }, (_, i) => ["f" + i, i]));`,
        `all, { ...all, f0: "0" }, { ...all, f249: "249" }`
      )
    ).toEqual([true, false, false]);
  });

  it("tests a template literal type and a brand", () => {
    expect(
      guards(
        `type Sku = string & { readonly __brand: "Sku" };
type Tags = string[] & { readonly __brand: "Tags" };
/** @derive(TypeGuard) */ interface T { id: \`user-\${string}\`; sku: Sku; tags: Tags }`,
        `{ id: "user-1", sku: "a", tags: ["b"] }, { id: "1", sku: "a", tags: ["b"] },
  { id: "user-1", sku: 1, tags: ["b"] }, { id: "user-1", sku: "a", tags: [1] }`
      )
    ).toEqual([true, false, false, false]);
  });

  it("uses an instance of the file for a field's type, at any depth", () => {
    expect(
      guards(
        `/** @impl */ const isShort: TypeGuard<string> = {
  is: (v): v is string => typeof v === "string" && v.length < 3,
};
interface Even { n: number }
/** @impl */ const isEven: TypeGuard<Even> = {
  is: (v): v is Even => typeof (v as Even)?.n === "number" && (v as Even).n % 2 === 0,
};
/** @derive(TypeGuard) */ interface T { list: { name: string; even: Even }[]; more?: Even | null }`,
        `{ list: [{ name: "ab", even: { n: 2 } }] }, { list: [{ name: "abc", even: { n: 2 } }] },
  { list: [{ name: "ab", even: { n: 1 } }] }, { list: [], more: null }, { list: [], more: { n: 1 } }`
      )
    ).toEqual([true, false, false, true, false]);
  });

  it("narrows the value that it tests", () => {
    const { answer } = runs(`import type { TypeGuard } from "@typesugar/std";
/** @derive(TypeGuard) */ interface T { n: number }
const data: unknown = { n: 1 };
export const answer = summon<TypeGuard<T>>().is(data) && data.n;`);
    expect(answer).toBe(1);
  });

  it("refuses a type that no code can test for", () => {
    const refused = (field: string, more = "") =>
      errorsOf(`import type { TypeGuard } from "@typesugar/std";
${more}
/** @derive(TypeGuard) */ interface T { field: ${field} }
export const guard = summon<TypeGuard<T>>();`);
    expect(refused("Endless<number>", "interface Endless<A> { next?: Endless<A[]> }")).toMatch(
      /TS9106.*nested too deeply/
    );
    expect(refused("`${string}-${number}`")).toContain("TS9106");
  });
});

describe("fromJson of a derived Json", () => {
  it("reads a field whose type is an alias of a union", () => {
    expect(
      reads(
        `type Color = "red" | "green";
/** @derive(Json) */ interface T { color: Color; more?: Color }`,
        `{ color: "red" }, { color: "red", more: "green" }, { color: "blue" }, { color: "red", more: 1 }`
      )
    ).toEqual([
      { color: "red" },
      { color: "red", more: "green" },
      "Field color must be Color",
      expect.stringContaining("Field more must be"),
    ]);
  });

  it("tests what is in a field", () => {
    expect(
      reads(
        `interface Wheel { size: number; name?: string }
/** @derive(Json) */ interface T { wheels: Wheel[]; pair: [number, string] }`,
        `{ wheels: [{ size: 1 }], pair: [1, "a"] }, { wheels: ["x"], pair: [1, "a"] },
  { wheels: [{ size: 1, name: 2 }], pair: [1, "a"] }, { wheels: [], pair: [1] }`
      )
    ).toEqual([
      { wheels: [{ size: 1 }], pair: [1, "a"] },
      "Field wheels must be Wheel[]",
      "Field wheels must be Wheel[]",
      "Field pair must be [number, string]",
    ]);
  });

  it("tests what is in a field that it converts", () => {
    const [good, ...bad] = reads(
      `/** @derive(Json) */ interface T { list: { at: Date; n: number }[]; tags: Set<string> }`,
      `{ list: [{ at: "2026-01-01T00:00:00.000Z", n: 1 }], tags: ["a"] },
  { list: [{ at: "2026-01-01T00:00:00.000Z", n: "1" }], tags: ["a"] }, { list: [], tags: [1] }`
    );
    expect(good).toEqual({
      list: [{ at: new Date("2026-01-01T00:00:00.000Z"), n: 1 }],
      tags: new Set(["a"]),
    });
    expect(bad).toEqual([
      expect.stringContaining("Field list must be"),
      "Field tags must be Set<string>",
    ]);
  });

  it("tests the fields of a union's members", () => {
    expect(
      reads(
        `/** @derive(Json) */
type T = { kind: "a"; n: number } | { kind: "b"; s: string } | { kind: "b"; list: number[] };`,
        `{ kind: "a", n: 1 }, { kind: "a" }, { kind: "a", n: "1" }, { kind: "b", s: "x" }, { kind: "b", list: [1] }, { kind: "b", list: ["1"] }`
      )
    ).toEqual([
      { kind: "a", n: 1 },
      "Missing required field n",
      "Field n must be number",
      { kind: "b", s: "x" },
      { kind: "b", list: [1] },
      expect.stringContaining("Value must be"),
    ]);
  });

  it("reads all that toJson writes", () => {
    const { value, back } = runs(`import type { Json } from "@typesugar/std";
class Point { constructor(public x: number, public label?: string) {} length() { return this.x; } }
/** @derive(Json) */ interface T {
  at: Date; point: Point; gaps: (number | undefined)[]; note: string | undefined; kids: T[]; money: { toJSON(): string };
}
const value: T = {
  at: new Date(0), point: new Point(1), gaps: [1, undefined], note: "a", kids: [], money: { toJSON: () => "1.00" },
};
const json = summon<Json<T>>();
export { value };
export const back = json.fromJson(JSON.parse(JSON.stringify(json.toJson(value))));`);
    expect(back).toEqual({
      at: value.at,
      point: { x: 1 },
      gaps: [1, null],
      note: "a",
      kids: [],
      money: "1.00",
    });
  });
});
