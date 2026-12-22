import { describe, it, expect } from "vitest";
import { transformInto, transformArrayInto } from "../src/index.js";
import { source, run } from "./mapper-project.js";

/** The source type-checks, expands without errors, and running it satisfies `check`. */
function maps(
  name: string,
  body: string,
  check: (out: Record<string, any>) => unknown,
  options?: { strict: boolean }
): void {
  const expand = source(body, options);
  it(name, async () => {
    const e = expand();
    expect(e.errors).toEqual([]);
    expect(e.typeErrors).toEqual([]);
    expect(e.code).not.toMatch(/\btransform(Array)?Into\s*</);
    await check(run(e.code));
  });
}

/** The macro reports an error matching `pattern`. */
function rejects(name: string, body: string, pattern: RegExp): void {
  const expand = source(body);
  it(name, () => {
    expect(expand().errors.join("\n")).toMatch(pattern);
  });
}

/** TypeScript itself rejects the source with an error matching `pattern`. */
function typeRejects(name: string, body: string, pattern: RegExp): void {
  const expand = source(body);
  it(name, () => {
    expect(expand().typeErrors.join("\n")).toMatch(pattern);
  });
}

describe("without the transformer", () => {
  it("transformInto throws", () => {
    expect(() => transformInto({ x: 1 }, {})).toThrow("transformInto() was called at runtime");
  });

  it("transformArrayInto throws", () => {
    expect(() => transformArrayInto([{ x: 1 }], {})).toThrow(
      "transformArrayInto() was called at runtime"
    );
  });
});

describe("copying fields", () => {
  maps(
    "copies same-named fields and drops the others",
    `
interface S { id: number; name: string; extra: boolean } interface D { id: number; name: string }
const s: S = { id: 1, name: "a", extra: true };
export const d = transformInto<S, D>(s);`,
    (out) => expect(out.d).toStrictEqual({ id: 1, name: "a" })
  );

  maps(
    "accepts a narrower source type and a required source for an optional target",
    `
interface S { kind: "a"; n: number } interface D { kind: string; n?: number }
const s: S = { kind: "a", n: 1 };
export const d = transformInto<S, D>(s);`,
    (out) => expect(out.d).toEqual({ kind: "a", n: 1 })
  );

  maps(
    "keeps the reference of a nested object",
    `
interface S { meta: { tags: string[] } }
export const s: S = { meta: { tags: ["a"] } };
export const d = transformInto<S, S>(s);`,
    (out) => expect(out.d.meta).toBe(out.s.meta)
  );

  maps(
    "keeps the key of a field that is undefined",
    `
interface S { a: number | undefined; b: string | null }
const s: S = { a: undefined, b: null };
export const d = transformInto<S, S>(s);`,
    (out) => expect(out.d).toStrictEqual({ a: undefined, b: null })
  );

  maps(
    "copies names that are not identifiers, and reserved words",
    `
interface S { "0": string; "kebab-case": string; "with.dots": number; class: string; return: boolean }
const s: S = { "0": "zero", "kebab-case": "k", "with.dots": 1, class: "c", return: true };
export const d = transformInto<S, S>(s);`,
    (out) =>
      expect(out.d).toStrictEqual({
        "0": "zero",
        "kebab-case": "k",
        "with.dots": 1,
        class: "c",
        return: true,
      })
  );

  rejects(
    "reports a field of the wrong type",
    `
interface S { id: string } interface D { id: number }
declare const s: S;
export const d = transformInto<S, D>(s);`,
    /'id': type 'string' .* not assignable to target type 'number'/
  );

  rejects(
    "reports an optional field mapped to a required one",
    `
interface S { a?: number } interface D { a: number }
declare const s: S[];
export const d = transformArrayInto<S, D>(s);`,
    /source field 'a' is optional but the target field is required/
  );

  rejects(
    "reports a target field with no source",
    `
interface S { id: number } interface D { id: number; email: string }
declare const s: S;
export const d = transformInto<S, D>(s);`,
    /Cannot map field 'email'/
  );

  maps(
    "accepts an optional field for a target that allows undefined",
    `
interface S { a?: number } interface D { a: number | undefined }
const s: S = {};
export const d = transformInto<S, D>(s);`,
    (out) => expect(out.d).toStrictEqual({ a: undefined })
  );

  maps(
    "accepts an optional field for a target of type unknown",
    `
interface S { a?: number } interface D { a: unknown }
const s: S = {};
export const d = transformInto<S, D>(s);`,
    (out) => expect(out.d).toStrictEqual({ a: undefined })
  );
});

describe("the source expression", () => {
  maps(
    "may contain await",
    `
interface S { id: number; name: string } interface D { id: number }
async function get(): Promise<S> { return { id: 7, name: "x" }; }
export async function f() { return transformInto<S, D>(await get()); }`,
    (out) => expect(out.f()).resolves.toEqual({ id: 7 })
  );

  maps(
    "may contain yield",
    `
interface S { id: number; name: string } interface D { id: number }
export function* g(): Generator<number, D, S> { return transformInto<S, D>(yield 1); }`,
    (out) => {
      const g = out.g();
      g.next();
      expect(g.next({ id: 3, name: "y" }).value).toEqual({ id: 3 });
    }
  );

  maps(
    "is evaluated once",
    `
interface S { a: number; b: number }
let calls = 0;
function mk(): S { calls++; return { a: 1, b: 2 }; }
export const d = transformInto<S, S>(mk());
export const count = () => calls;`,
    (out) => {
      expect(out.d).toEqual({ a: 1, b: 2 });
      expect(out.count()).toBe(1);
    }
  );
});

describe("rename", () => {
  maps(
    "reads the named source field, even when a same-named one exists",
    `
interface S { field: string; other: string; "kebab-case": number }
interface D { field: string; camelCase: number }
const s: S = { field: "original", other: "other", "kebab-case": 1 };
export const d = transformInto<S, D>(s, { rename: { field: "other", camelCase: "kebab-case" } });`,
    (out) => expect(out.d).toEqual({ field: "other", camelCase: 1 })
  );

  maps(
    "leaves a target field alone when its name is another field's source",
    `
interface S { oldName: string; newName: string } interface D { newName: string; anotherName: string }
const s: S = { oldName: "old", newName: "new" };
export const d = transformInto<S, D>(s, { rename: { anotherName: "oldName" } });`,
    (out) => expect(out.d).toEqual({ newName: "new", anotherName: "old" })
  );

  rejects(
    "reports a renamed field of the wrong type",
    `
interface S { n: string } interface D { id: number }
declare const s: S;
export const d = transformInto<S, D>(s, { rename: { id: "n" } });`,
    /'id': type 'string' of source field 'n'/
  );

  typeRejects(
    "does not type-check with a source field that does not exist",
    `
interface S { n: number } interface D { id: number }
declare const s: S;
export const d = transformInto<S, D>(s, { rename: { id: "nope" } });`,
    /"nope"/
  );
});

describe("const, compute and ignore", () => {
  maps(
    "const adds a field, fills an optional one, and wins over rename",
    `
interface S { id: number; opt?: number; name: string }
interface D { id: number; opt: number; name: string; role: string | null }
const s: S = { id: 1, name: "from source" };
export const d = transformInto<S, D>(s, {
  const: { opt: 0, name: "constant", role: null }, rename: { name: "name" },
});`,
    (out) => expect(out.d).toEqual({ id: 1, opt: 0, name: "constant", role: null })
  );

  maps(
    "compute receives the source object and runs in target field order",
    `
interface S { x: number } interface D { a: number; b: number; c: boolean }
export const order: string[] = [];
const s: S = { x: 1 };
export const d = transformInto<S, D>(s, {
  compute: {
    c: (v) => { order.push("c"); return v === s; },
    b: (v) => { order.push("b"); return v.x + 2; },
    a: (v) => { order.push("a"); return v.x + 1; },
  },
});`,
    (out) => {
      expect(out.d).toEqual({ a: 2, b: 3, c: true });
      expect(out.order).toEqual(["a", "b", "c"]);
    }
  );

  maps(
    "compute wins over a source field of the same name",
    `
interface S { name: string } interface D { name: string }
const s: S = { name: "from source" };
export const d = transformInto<S, D>(s, { compute: { name: (v) => v.name.toUpperCase() } });`,
    (out) => expect(out.d).toEqual({ name: "FROM SOURCE" })
  );

  maps(
    "compute accepts a method and a shorthand",
    `
interface S { first: string } interface D { upper: string; label: string }
const s: S = { first: "ab" };
const label = (x: S) => x.first + "!";
export const d = transformInto<S, D>(s, {
  compute: { upper(x) { return x.first.toUpperCase(); }, label },
});`,
    (out) => expect(out.d).toEqual({ upper: "AB", label: "ab!" })
  );

  maps(
    "ignore.target leaves an optional field out",
    `
interface S { a: number } interface D { a: number; b?: number; c?: number }
const s: S = { a: 1 };
export const d = transformInto<S, D>(s, { const: { b: 2 }, ignore: { target: ["b", "c"] as const } });`,
    (out) => expect(out.d).toStrictEqual({ a: 1 })
  );

  maps(
    "ignore.source is accepted and changes nothing",
    `
interface S { a: number; b: number } interface D { a: number }
const s: S = { a: 1, b: 2 };
export const d = transformInto<S, D>(s, { ignore: { source: ["a", "b"] } });`,
    (out) => expect(out.d).toStrictEqual({ a: 1 })
  );

  typeRejects(
    "compute does not type-check with the wrong return type",
    `
interface S { x: number } interface D { y: string }
declare const s: S;
export const d = transformInto<S, D>(s, { compute: { y: (v) => v.x } });`,
    /'number' is not assignable to type 'string'/
  );
});

describe("nested", () => {
  maps(
    "applies rename, compute and const inside an object field",
    `
interface S { id: number; address: { city: string; zip: string } }
interface D { id: number; address: { location: string; zip: string; label: string; kind: string } }
const s: S = { id: 1, address: { city: "Oslo", zip: "0150" } };
export const d = transformInto<S, D>(s, {
  nested: {
    address: {
      rename: { location: "city" },
      compute: { label: (a) => a.zip + " " + a.city },
      const: { kind: "home" },
    },
  },
});`,
    (out) =>
      expect(out.d).toEqual({
        id: 1,
        address: { location: "Oslo", zip: "0150", label: "0150 Oslo", kind: "home" },
      })
  );

  maps(
    "copies the fields into a new object when its config is empty",
    `
interface S { inner: { x: number } }
export const s: S = { inner: { x: 1 } };
export const d = transformInto<S, S>(s, { nested: { inner: {} } });`,
    (out) => {
      expect(out.d).toEqual({ inner: { x: 1 } });
      expect(out.d.inner).not.toBe(out.s.inner);
    }
  );

  maps(
    "maps an optional object when present and passes undefined through",
    `
interface S { address?: { city: string } } interface D { address?: { location: string } }
const f = (s: S) => transformInto<S, D>(s, { nested: { address: { rename: { location: "city" } } } });
export const present = f({ address: { city: "Paris" } });
export const absent = f({});`,
    (out) => {
      expect(out.present).toEqual({ address: { location: "Paris" } });
      expect(out.absent.address).toBeUndefined();
    }
  );

  maps(
    "passes undefined through without strict",
    `
interface S { address?: { city: string } } interface D { address?: { location: string } }
const s: S = {};
export const d = transformInto<S, D>(s, { nested: { address: { rename: { location: "city" } } } });`,
    (out) => expect(out.d.address).toBeUndefined(),
    { strict: false }
  );

  maps(
    "applies nested rules inside nested rules",
    `
interface S { a: { b: { c: number } } } interface D { a: { b: { x: number } } }
const s: S = { a: { b: { c: 1 } } };
export const d = transformInto<S, D>(s, {
  nested: { a: { nested: { b: { rename: { x: "c" } } } } },
});`,
    (out) => expect(out.d).toEqual({ a: { b: { x: 1 } } })
  );

  maps(
    "takes rules for a renamed source when the source also has a field of that name",
    `
interface S { a: { p: number }; b: { x: number } } interface D { a: { y: number; z: number } }
const s: S = { a: { p: 1 }, b: { x: 2 } };
export const d = transformInto<S, D>(s, {
  rename: { a: "b" },
  nested: { a: { rename: { y: "x" as never }, compute: { z: (v: any) => v.x + 1 } } },
});`,
    (out) => expect(out.d).toEqual({ a: { y: 2, z: 3 } })
  );

  maps(
    "combines with rename of the field itself",
    `
interface S { addr: { city: string } } interface D { address: { location: string } }
const s: S = { addr: { city: "Oslo" } };
export const d = transformInto<S, D>(s, {
  rename: { address: "addr" }, nested: { address: { rename: { location: "city" } } },
});`,
    (out) => expect(out.d).toEqual({ address: { location: "Oslo" } })
  );

  rejects(
    "reports an optional object mapped to a required one",
    `
interface S { address?: { city: string } } interface D { address: { location: string } }
declare const s: S;
export const d = transformInto<S, D>(s, { nested: { address: { rename: { location: "city" } } } });`,
    /'address': source field 'address' may be null or undefined/
  );

  typeRejects(
    "does not type-check with a nested source field that does not exist",
    `
interface S { address: { city: string } } interface D { address: { location: string } }
declare const s: S;
export const d = transformInto<S, D>(s, { nested: { address: { rename: { location: "town" } } } });`,
    /"town"/
  );

  typeRejects(
    "does not type-check for an array field",
    `
interface S { items: { x: number }[] }
declare const s: S;
export const d = transformInto<S, S>(s, { nested: { items: {} } });`,
    /not assignable to type 'undefined'/
  );
});

describe("collections and transformArrayInto", () => {
  maps(
    "applies element rules to an array field",
    `
interface S { name: string; items: { id: number }[]; meta: { version: number } }
interface D { name: string; items: { itemId: number; tag: string }[]; meta: { version: number } }
const s: S = { name: "n", items: [{ id: 1 }, { id: 2 }], meta: { version: 1 } };
export const d = transformInto<S, D>(s, {
  nested: { meta: {} },
  collections: { items: { rename: { itemId: "id" }, const: { tag: "item" } } },
});`,
    (out) =>
      expect(out.d).toEqual({
        name: "n",
        items: [
          { itemId: 1, tag: "item" },
          { itemId: 2, tag: "item" },
        ],
        meta: { version: 1 },
      })
  );

  maps(
    "accepts optional, readonly and renamed array fields",
    `
interface S { a?: { x: number }[]; b: readonly { x: number }[]; old: { x: number }[] }
interface D { a?: { y: number }[]; b: readonly { y: number }[]; renamed: { y: number }[] }
const s: S = { b: [{ x: 1 }], old: [{ x: 2 }] };
export const d = transformInto<S, D>(s, {
  rename: { renamed: "old" },
  collections: {
    a: { rename: { y: "x" } }, b: { compute: { y: (e) => e.x * 10 } }, renamed: { rename: { y: "x" } },
  },
});`,
    (out) => expect(out.d).toEqual({ a: undefined, b: [{ y: 10 }], renamed: [{ y: 2 }] })
  );

  maps(
    "transformArrayInto maps a readonly array",
    `
interface S { first_name: string } interface D { firstName: string; role: string }
const items: readonly S[] = [{ first_name: "Ada" }];
export const d = transformArrayInto<S, D>(items, {
  rename: { firstName: "first_name" }, const: { role: "user" },
});`,
    (out) => expect(out.d).toEqual([{ firstName: "Ada", role: "user" }])
  );

  typeRejects(
    "does not type-check with an element field that does not exist",
    `
interface S { items: { id: number }[] } interface D { items: { itemId: number }[] }
declare const s: S;
export const d = transformInto<S, D>(s, { collections: { items: { rename: { itemId: "nope" } } } });`,
    /"nope"/
  );

  typeRejects(
    "compute sees that an element may be null",
    `
interface S { items: ({ x: number } | null)[] } interface D { items: { y: number }[] }
declare const s: S;
export const d = transformInto<S, D>(s, {
  collections: { items: { compute: { y: (e) => e.x } } },
});`,
    /'e' is possibly 'null'/
  );

  rejects(
    "reports rules for a renamed source that is not an array",
    `
interface S { ids: Set<{ p: number }> } interface D { t: { q: number }[] }
declare const s: S;
export const d = transformInto<S, D>(s, {
  rename: { t: "ids" }, collections: { t: { rename: { q: "p" } } },
});`,
    /both 'ids' and the target field must be arrays/
  );

  rejects(
    "reports rules for a source of type any",
    `
interface S { t: any } interface D { t: { q: number }[] }
declare const s: S;
export const d = transformInto<S, D>(s, { collections: { t: { rename: { q: "p" } } } });`,
    /both 't' and the target field must be arrays/
  );

  typeRejects(
    "does not type-check when the source field is not an array",
    `
interface S { items: Set<{ x: number }> } interface D { items: { x: number }[] }
declare const s: S;
export const d = transformInto<S, D>(s, { collections: { items: {} } });`,
    /not assignable to type 'undefined'/
  );
});

describe("renamePaths", () => {
  maps(
    "renames at any depth and copies the fields beside them",
    `
interface S { first_name: string; address: { city: string; zip: string }; a: { b: { c: number } } }
interface D { name: string; address: { location: string; zip: string }; a: { b: { x: number } } }
const s: S = { first_name: "Ada", address: { city: "Oslo", zip: "0150" }, a: { b: { c: 5 } } };
export const d = transformInto<S, D>(s, {
  renamePaths: { name: "first_name", "address.location": "address.city", "a.b.x": "a.b.c" },
});`,
    (out) =>
      expect(out.d).toEqual({
        name: "Ada",
        address: { location: "Oslo", zip: "0150" },
        a: { b: { x: 5 } },
      })
  );

  rejects(
    "reports a required nested field that nothing maps",
    `
interface S { address: { city: string } } interface D { address: { location: string; zip: string } }
declare const s: S;
export const d = transformInto<S, D>(s, { renamePaths: { "address.location": "address.city" } });`,
    /Cannot map field 'address\.zip'/
  );

  rejects(
    "reports a source path that does not exist",
    `
interface S { address: { city: string } } interface D { address: { location: string } }
declare const s: S;
export const d = transformInto<S, D>(s, { renamePaths: { "address.location": "address.town" } });`,
    /source path 'address\.town' does not exist/
  );

  maps(
    "gives undefined for a path through an absent parent",
    `
interface S { address?: { geo: { city: string } } | null } interface D { city?: string }
const f = (s: S) => transformInto<S, D>(s, { renamePaths: { city: "address.geo.city" } });
export const out = [f({}), f({ address: null }), f({ address: { geo: { city: "Oslo" } } })];`,
    (out) => expect(out.out).toEqual([{}, {}, { city: "Oslo" }])
  );

  maps(
    "passes an absent parent through to an optional target object",
    `
interface S { address?: { city: string; zip: string } }
interface D { address?: { location: string; zip: string } }
const f = (s: S) => transformInto<S, D>(s, { renamePaths: { "address.location": "address.city" } });
export const present = f({ address: { city: "Oslo", zip: "0150" } });
export const absent = f({});`,
    (out) => {
      expect(out.present).toEqual({ address: { location: "Oslo", zip: "0150" } });
      expect(out.absent.address).toBeUndefined();
    }
  );

  maps(
    "accepts a field keyed by a symbol beside a rename",
    `
const k = Symbol();
interface S { a: { c: number; [k]?: string } } interface D { a: { x: number; [k]?: string } }
const s: S = { a: { c: 1 } };
export const d = transformInto<S, D>(s, { renamePaths: { "a.x": "a.c" } });`,
    (out) => expect(out.d.a.x).toBe(1)
  );

  maps(
    "passes null through below an optional parent",
    `
interface S { a?: { b: { c: number } | null } } interface D { a: { b: { x: number } | null } }
const s: S = { a: { b: null } };
export const d = transformInto<S, D>(s, { renamePaths: { "a.b.x": "a.b.c" } });`,
    (out) => expect(out.d).toEqual({ a: { b: null } })
  );

  maps(
    "passes an absent parent through at a deeper level",
    `
interface S { a?: { b?: { c: number; z: number } } }
interface D { a: { b?: { x: number; z: number } } }
const f = (s: S) => transformInto<S, D>(s, { renamePaths: { "a.b.x": "a.b.c" } });
export const out = [f({}), f({ a: {} }), f({ a: { b: { c: 1, z: 2 } } })];`,
    (out) => expect(out.out).toEqual([{ a: {} }, { a: {} }, { a: { b: { x: 1, z: 2 } } }])
  );

  maps(
    "copies optional fields beside a rename from another parent",
    `
interface S { town: string; address?: { zip: string } }
interface D { address: { location: string; zip?: string } }
const s: S = { town: "Oslo" };
export const d = transformInto<S, D>(s, { renamePaths: { "address.location": "town" } });`,
    (out) => expect(out.d).toEqual({ address: { location: "Oslo", zip: undefined } })
  );
});

describe("the config must be readable at compile time", () => {
  const decls = `
interface S { name: string; fullName: string } interface D { name: string }
declare const s: S;`;

  maps(
    "'as const' on a rename value is accepted",
    `
interface S { name: string; fullName: string } interface D { name: string }
const s: S = { name: "n", fullName: "full" };
export const d = transformInto<S, D>(s, { rename: { name: "fullName" as const } });`,
    (out) => expect(out.d).toEqual({ name: "full" })
  );

  rejects(
    "reports a config held in a variable",
    `${decls}
const cfg: TransformConfig<S, D> = { rename: { name: "fullName" } };
export const d = transformInto<S, D>(s, cfg);`,
    /inline object literal/
  );

  rejects(
    "reports a spread",
    `${decls}
const base = { rename: { name: "fullName" as const } };
export const d = transformInto<S, D>(s, { ...base });`,
    /spread \('\.\.\.'\) is not supported/
  );

  rejects(
    "reports a rename value that is not a string literal",
    `${decls}
const key = "fullName" as const;
export const d = transformInto<S, D>(s, { rename: { name: key } });`,
    /'rename\.name' must be a string literal/
  );

  rejects(
    "reports an unknown option",
    `${decls}
export const d = transformInto<S, D>(s, { renames: { name: "fullName" } } as any);`,
    /unknown option 'renames'/
  );
});
