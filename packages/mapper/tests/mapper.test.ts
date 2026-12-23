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

  maps(
    "gives a __proto__ field a value instead of setting the prototype",
    `
interface S { ["__proto__"]: { a: number }; x: number }
const s = JSON.parse('{"__proto__":{"a":1},"x":1}') as S;
export const json = JSON.stringify(transformInto<S, S>(s));`,
    (out) => expect(out.json).toBe('{"__proto__":{"a":1},"x":1}')
  );

  rejects(
    "reports a field keyed by a symbol",
    `
const k: unique symbol = Symbol("k");
interface S { x: number; [k]: string }
declare const s: S;
export const d = transformInto<S, S>(s);`,
    /field '\[k\]': fields keyed by a symbol are not supported/
  );

  rejects(
    "reports a private source field",
    `
class S { private secret = "pw"; x = 1 } interface D { x: number; secret: string }
export const d = transformInto<S, D>(new S());`,
    /source field 'secret': it is private/
  );

  maps(
    "reads private and protected fields inside a class that may",
    `
interface D { secret: string } interface P { p: number }
class S { constructor(private secret: string, protected p = 1) {} toD(): D { return transformInto<S, D>(this); } }
class T extends S { toP(): P { return transformInto<T, P>(this); } }
export const d = new S("pw").toD();
export const p = new T("pw").toP();`,
    (out) => {
      expect(out.d).toEqual({ secret: "pw" });
      expect(out.p).toEqual({ p: 1 });
    }
  );
});

describe("private and protected fields", () => {
  maps(
    "reads protected fields inside a class expression and a class built on a mixin",
    `
interface D { x: number }
class B { protected x = 1 }
type Ctor<T> = new (...args: any[]) => T;
const E = class extends B { to(): D { return transformInto<B, D>(this); } };
const Mix = <C extends Ctor<B>>(Base: C) => class extends Base { to(): D { return transformInto<B, D>(this); } };
class M extends Mix(B) { own(): D { return transformInto<B, D>(this); } }
export const d = [new E().to(), new M().to(), new M().own()];`,
    (out) => expect(out.d).toEqual([{ x: 1 }, { x: 1 }, { x: 1 }])
  );

  rejects(
    "reports a #private field",
    `
class S { #x = 1; a = this.#x }
export const d = transformInto<S, S>(new S());`,
    /source field '#x': it is private/
  );
});

describe("target types without a known list of fields", () => {
  maps(
    "accepts a nullable target",
    `
interface S { x: number } interface D { x: number }
const s: S = { x: 1 };
export const d = transformInto<S, D | undefined>(s);`,
    (out) => expect(out.d).toEqual({ x: 1 })
  );

  maps(
    "accepts an intersection with object",
    `
interface S { x: number }
const s: S = { x: 1 };
export const d = transformInto<S, { x: number } & object>(s);`,
    (out) => expect(out.d).toEqual({ x: 1 })
  );

  rejects(
    "reports an index signature in one member of a union",
    `
const s = { x: 1, z: 2 };
export const d = transformInto<typeof s, { x: number } | { x: number; [k: string]: unknown }>(s);`,
    /index signature/
  );

  maps(
    "takes the target type from the config when nothing names it",
    `
const s = { x: 1 };
export const d = transformInto(s, { compute: { y: (v: { x: number }) => v.x + 1 } });`,
    (out) => expect(out.d).toEqual({ y: 2 })
  );

  rejects(
    "reports a mapped type over a type parameter",
    `
interface S { id: number; extra: string }
export function f<T extends { id: number }>(s: S) { return transformInto<S, Omit<T, "extra">>(s); }`,
    /type parameter/
  );

  rejects(
    "reports a mapped type over some keys of a type parameter",
    `
export function f<T extends { x: number }>(s: T) {
  return transformInto<T, Pick<T, keyof T & ("x" | "z")>>(s);
}`,
    /type parameter/
  );

  maps(
    "accepts a generic object with known fields, and a mapped type over a known one",
    `
interface Box<T> { value: T }
export const box = <T>(s: Box<T>) => transformInto<Box<T>, Partial<Box<T>>>(s);`,
    (out) => expect(out.box({ value: 1 })).toEqual({ value: 1 })
  );

  maps(
    "accepts an intersection of object types",
    `
interface S { x: number; y: number }
const s: S = { x: 1, y: 2 };
export const d = transformInto<S, { x: number } & { y: number }>(s);`,
    (out) => expect(out.d).toEqual({ x: 1, y: 2 })
  );

  const s = `
interface S { kind: "a"; x: number }
const s: S = { kind: "a", x: 1 };`;

  rejects(
    "reports a union",
    `${s}
export const d = transformInto<S, S | { kind: "b"; y: string }>(s);`,
    /a union has no single list of fields/
  );

  rejects(
    "reports an index signature",
    `${s}
export const d = transformInto<S, { x: number; [key: string]: unknown }>(s);`,
    /index signature/
  );

  rejects(
    "reports a target type that nothing names",
    `${s}
export const d = transformInto(s);`,
    /to type 'unknown': the target type is not known/
  );

  rejects(
    "reports a type parameter",
    `${s}
export function f<T extends S>(): T { return transformInto<S, T>(s); }`,
    /type parameter/
  );

  rejects(
    "reports an array",
    `${s}
export const d = transformInto<S[], S[]>([s]);`,
    /Use transformArrayInto/
  );

  rejects(
    "reports array elements that are not objects",
    `
interface S { tags: number[] }
declare const s: S;
export const d = transformInto<S, S>(s, { collections: { tags: {} } });`,
    /field 'tags\[\]' to type 'number': it is not an object type/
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

  maps(
    "a const expression runs once, in the caller's scope",
    `
interface S { x: number } interface D { x: number; batch: number; tags: string[] }
interface Outer { items: S[] } interface OuterD { items: D[]; id: number }
let n = 0;
const next = async () => ++n;
const xs: S[] = [{ x: 1 }, { x: 2 }];
const outer = (): Outer => ({ items: xs });
export async function f() {
  const array = transformArrayInto<S, D>(xs, { const: { batch: await next(), tags: ["t"] } });
  const object = transformInto<Outer, OuterD>(outer(), {
    const: { id: await next() },
    collections: { items: { const: { batch: await next(), tags: [] } } },
  });
  const plain: Outer = { items: xs };
  const simple = transformInto<Outer, OuterD>(plain, {
    const: { id: await next() },
    collections: { items: { const: { batch: await next(), tags: [] } } },
  });
  return { array, object, simple };
}`,
    async (out) => {
      const { array, object, simple } = await out.f();
      expect(array).toEqual([
        { x: 1, batch: 1, tags: ["t"] },
        { x: 2, batch: 1, tags: ["t"] },
      ]);
      expect(array[0].tags).not.toBe(array[1].tags);
      const batches = (d: any) => [d.id, ...d.items.map((i: any) => i.batch)].sort();
      expect(batches(object)).toEqual([2, 2, 3]);
      expect(batches(simple)).toEqual([4, 4, 5]);
    }
  );

  maps(
    "a compute expression is evaluated once, and a method keeps its this",
    `
interface S { x: number } interface D { a: number; b: number }
let made = 0;
const make = async () => { made++; return (v: S) => v.x + 1; };
const pricing = { rate: 10, price(v: S) { return v.x * this.rate; } };
const xs: S[] = [{ x: 1 }, { x: 2 }];
export async function f() {
  return transformArrayInto<S, D>(xs, { compute: { a: await make(), b: pricing.price } });
}
export const count = () => made;`,
    async (out) => {
      expect(await out.f()).toEqual([
        { a: 2, b: 10 },
        { a: 3, b: 20 },
      ]);
      expect(out.count()).toBe(1);
    }
  );

  const required = `
interface S { x: number } interface D { x: number; y: number }
declare const s: S;
export const d = transformInto<S, D>(s, { ignore: { target: ["y"] } });`;
  rejects("reports ignore.target for a required field", required, /'y' is required by the target/);
  typeRejects("does not type-check with ignore.target for a required field", required, /never/);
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
    /'address': source field 'address' may be undefined, which the target does not accept/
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

  rejects(
    "reports null for a target that accepts only undefined",
    `
interface S { a: { x: number } | null } interface D { a?: { x: number } }
declare const s: S;
export const d = transformInto<S, D>(s, { nested: { a: {} } });`,
    /'a' may be null, which the target does not accept/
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

  maps(
    "applies rules to nullable elements of transformArrayInto",
    `
interface S { x: number } interface D { y: number; z: number; opt?: string }
const items: (S | null)[] = [{ x: 1 }, null];
export const d = transformArrayInto<S | null, D | null>(items, {
  rename: { y: "x" }, compute: { z: (e) => e.x + 1 }, ignore: { target: ["opt"] },
});`,
    (out) => expect(out.d).toEqual([{ y: 1, z: 2 }, null])
  );

  maps(
    "accepts a tuple whose elements have the same shape",
    `
interface S { t: { x: number }[] } interface D { t: [{ x: number }, { x: number }] | { x: number }[] }
const s: S = { t: [{ x: 1 }] };
export const d = transformInto<S, D>(s, { collections: { t: {} } });`,
    (out) => expect(out.d).toEqual({ t: [{ x: 1 }] })
  );

  maps(
    "passes null elements through when the target accepts them",
    `
interface S { items: ({ x: number } | null)[] } interface D { items: ({ y: number } | null)[] }
const s: S = { items: [{ x: 1 }, null] };
export const d = transformInto<S, D>(s, { collections: { items: { rename: { y: "x" } } } });`,
    (out) => expect(out.d).toEqual({ items: [{ y: 1 }, null] })
  );

  rejects(
    "reports null elements when the target does not accept them",
    `
interface S { x: number }
declare const items: (S | null)[];
export const d = transformArrayInto<S | null, S>(items);`,
    /may be null, which the target does not accept/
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

  rejects(
    "reports an optional parent when the target object does not accept undefined",
    `
interface S { a?: { b: { c: number } | null } } interface D { a: { b: { x: number } | null } }
declare const s: S;
export const d = transformInto<S, D>(s, { renamePaths: { "a.b.x": "a.b.c" } });`,
    /source field 'a' may be null or undefined/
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

  rejects(
    "reports a required field read through an optional parent",
    `
interface S { address?: { city: string } } interface D { city: string }
declare const s: S;
export const d = transformInto<S, D>(s, { renamePaths: { city: "address.city" } });`,
    /source field 'address' may be null or undefined, but target field 'city'/
  );

  maps(
    "copies the remaining fields from a renamed parent",
    `
interface S { a: { l: string; z: string }; b: { c: string; z: string } } interface D { a: { l: string; z: string } }
const s: S = { a: { l: "wrong", z: "wrong" }, b: { c: "C", z: "Z" } };
export const d = transformInto<S, D>(s, { rename: { a: "b" }, renamePaths: { "a.l": "b.c" } });`,
    (out) => expect(out.d).toEqual({ a: { l: "C", z: "Z" } })
  );

  rejects(
    "reports a field that also has a nested rule",
    `
interface S { a: { c: string } } interface D { a: { l: string } }
declare const s: S;
export const d = transformInto<S, D>(s, {
  nested: { a: { const: { l: "x" } } }, renamePaths: { "a.l": "a.c" },
});`,
    /'a' has a 'nested' rule and a renamePaths rule/
  );

  rejects(
    "reports an optional nested field that nothing maps",
    `
interface S { a: { c: string } } interface D { a: { l: string; note?: string } }
declare const s: S;
export const d = transformInto<S, D>(s, { renamePaths: { "a.l": "a.c" } });`,
    /Cannot map field 'a\.note'/
  );

  rejects(
    "reports a union target object",
    `
interface S { a: { c: string } } interface D { a: { k: 1; l: string } | { k: 2; m: string } }
declare const s: S;
export const d = transformInto<S, D>(s, { renamePaths: { "a.k": "a.c" } });`,
    /field 'a' to type .*a union has no single list of fields/
  );
});

describe("expressions in the config", () => {
  maps(
    "an iterator in const fills every element",
    `
const m = new Map([["a", 1], ["b", 2]]);
interface S { x: number } interface D { x: number; k: string[] }
const items: S[] = [{ x: 1 }, { x: 2 }];
export const d = transformArrayInto<S, D>(items, { const: { k: [...m.keys()] } });
export const own = d[0].k !== d[1].k;`,
    (out) => {
      expect(out.d.map((e: any) => e.k)).toEqual([
        ["a", "b"],
        ["a", "b"],
      ]);
      expect(out.own).toBe(true);
    }
  );

  maps(
    "a compute method keeps its this through parentheses, as and !",
    `
class K { p = "P"; f(s: { x: number }) { return this.p + s.x; } }
const k = new K();
interface S { x: number } interface D { a: string; b: string; c: string; d: string }
let made = 0;
const make = () => { made++; return k; };
const items: S[] = [{ x: 1 }, { x: 2 }];
export const d = transformArrayInto<S, D>(items, {
  compute: { a: (k.f), b: k.f as (s: S) => string, c: k.f!, d: make().f },
});
export const count = made;`,
    (out) => {
      expect(out.d[1]).toEqual({ a: "P2", b: "P2", c: "P2", d: "P2" });
      expect(out.count).toBe(1);
    }
  );

  maps(
    "a variable that a later const changes is read in order",
    `
interface S { x: number } interface D { x: number; a: number; p: { n: number; m: number }; b: number }
let n = 0;
const items: S[] = [{ x: 1 }];
export const d = transformArrayInto<S, D>(items, { const: { a: n, p: { n, m: ++n }, b: ++n } });`,
    (out) => expect(out.d).toEqual([{ x: 1, a: 0, p: { n: 0, m: 1 }, b: 2 }])
  );

  maps(
    "one object keeps the order of its fields when its source is a call",
    `
interface S { q: number[]; length: number }
interface D { length: number; a: string; b: string }
export const log: string[] = [];
const get = (): S => ({ q: [], length: 3 });
export const d = transformInto<S, D>(get(), {
  compute: { a: () => { log.push("a"); return "a"; } },
  const: { b: (log.push("b"), "b") },
});`,
    (out) => expect(out.log).toEqual(["a", "b"])
  );

  maps(
    "a compute method may come from an awaited object",
    `
interface S { x: number } interface D { y: number }
const load = async () => ({ k: 10, f(s: S) { return s.x * this.k; } });
const items: S[] = [{ x: 1 }, { x: 2 }];
export const run = async () => transformArrayInto<S, D>(items, { compute: { y: (await load()).f } });`,
    (out) => expect(out.run()).resolves.toEqual([{ y: 10 }, { y: 20 }])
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
