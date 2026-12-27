/**
 * Generic instances (PEP-073) of a typeclass that is applied to several types, and those for every
 * type under a bound (PEP-076).
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import {
  emitDeclarations,
  type Files,
  run,
  transformAll,
  transformErrors,
  typecheck,
} from "./external-types-harness.js";

const KINDS = `import { type Eq, implicit, type Implicit } from "typesugar";
export abstract class Kind<T> { declare readonly out: T; abstract read(value: unknown): T }
export class Str extends Kind<string> { read(value: unknown): string { return "" + value; } }
export class Loud extends Str { loud = true; }
export class List<T> extends Kind<T[]> {
  constructor(readonly of: Kind<T>) { super(); }
  read(value: unknown): T[] { return [value].flat().map((v) => this.of.read(v)); }
}
export type Out<S extends Kind<unknown>> = S["out"];
/** @typeclass */ export interface Schema<S, A> { parse(schema: S, value: unknown): A; readonly by: string }
export function by<S, A>(schema: S, S: Implicit<Schema<S, A>> = implicit()): string { return S.by; }
/** @typeclass */ export interface MapLike<M, K, V> { get(m: M, key: K): V | undefined; same(a: K, b: K): boolean }
export function lookUp<M, K, V>(m: M, key: K, ML: Implicit<MapLike<M, K, V>> = implicit()): V | undefined { return ML.get(m, key); }
/** @typeclass */ export interface Convert<A, B> { convert(a: A): B }
export function convert<A, B>(a: A, C: Implicit<Convert<A, B>> = implicit()): B { return C.convert(a); }
`;
const INSTANCES = `import type { Eq } from "typesugar";
import type { Convert, Kind, MapLike, Out, Schema } from "./kinds.js";
/** @impl */ export function anyKind<S extends Kind<unknown>>(): Schema<S, Out<S>> {
  return { parse: (schema, value) => schema.read(value), by: "bound" };
}
/** @impl */ export function mapLike<K, V>(E: Eq<K>): MapLike<Map<K, V>, K, V> { return { get: (m, k) => m.get(k), same: E.equals }; }
/** @impl */ export function listed<A>(): Convert<Set<A>, A[]> { return { convert: (s) => [...s] }; }
`;
const HEAD = `import { implicit, type Implicit, summon, type Eq } from "typesugar";
import { by, convert, type Convert, Kind, List, lookUp, Loud, type MapLike, type Out, type Schema, Str } from "./kinds.js";
import { anyKind, listed, mapLike } from "./instances.js";
export const all = [implicit, by, convert, Kind, List, lookUp, Loud, Str, anyKind, listed, mapLike];
`;
const ID = `class Id { constructor(readonly id: number) {} }
class User extends Id {}
/** @impl */ function eqId<S extends Id>(): Eq<S> { return { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id }; }
`;
const SAME = "{ equals: () => true, notEquals: () => false }";

const files = (main: string, others: Files = {}): Files => ({
  "kinds.ts": KINDS,
  "instances.ts": INSTANCES,
  ...others,
  "main.ts": HEAD + main,
});
const values = { typesugar: std, "@typesugar/std": std };

/** What `main` exports as `out`, and the code it became, after a check that finds nothing. */
function resultOf(main: string, others?: Files): { out: unknown; code: string } {
  const transformed = transformAll(files(main, others));
  expect(transformErrors(transformed)).toEqual({});
  expect(typecheck(transformed.code)).toEqual([]);
  return { out: run(transformed.code, "main.ts", values).out, code: transformed.code["main.ts"] };
}
const errorsOf = (main: string): string =>
  (transformErrors(transformAll(files(main)))["main.ts"] ?? []).join("\n");
/** No instance, one that an argument doesn't go with, or what TypeScript says of the types. */
const NO_FIT = /TS9001|TS9014|^main\.ts: .*(is not assignable to| is missing )/;
/** TypeScript's too: it has the instance in the call, and says what is wrong with its other types. */
function allErrorsOf(main: string): string {
  const transformed = transformAll(files(main));
  const own = transformErrors(transformed)["main.ts"] ?? [];
  return [...own, ...typecheck(transformed.code)].join("\n");
}

describe("an instance for several types", () => {
  it("is found by the first, and the others agree", () => {
    const { out } = resultOf(`const m = new Map([["a", 1]]);
export const out = [summon<MapLike<Map<string, number>, string, number>>().get(m, "a"), lookUp(m, "a")];`);
    expect(out).toEqual([1, 1]);
  });
  it("isn't one for others", () => {
    expect(errorsOf("summon<MapLike<Map<string, number>, number, number>>();")).toContain("TS9001");
    expect(errorsOf("summon<Convert<Set<string>, number[]>>();")).toContain("TS9001");
    // The only instance is used, so this one is TypeScript's to report.
    const { code } = transformAll(files("export const n: number = convert(new Set([1]));"));
    expect(typecheck(code).join()).toContain("Type 'number[]' is not assignable to type 'number'");
  });
  it.each(["number[]", "readonly number[]", "number[] | null", "Iterable<number>"])(
    "gives what a wider place takes: %s",
    (place) => {
      expect(resultOf(`export const out: ${place} = convert(new Set([1, 2]));`).out).toEqual([
        1, 2,
      ]);
    }
  );
  it.each([
    "convert<Set<number>, readonly number[]>(new Set([1]))",
    "readonlyOf(new Set([1]))",
    "stringOf(new Set([1]))",
  ])("serves for a wider type that is written: %s", (call) => {
    const { out } = resultOf(`
function readonlyOf(a: Set<number>, C: Implicit<Convert<Set<number>, readonly number[]>> = implicit()) { return C.convert(a); }
interface Showable { toString(): string }
function stringOf(a: Set<number>, C: Implicit<Convert<Set<number>, Showable>> = implicit()) { return C.convert(a); }
export const out = ${call};
export const used = [readonlyOf, stringOf];`);
    expect(out).toEqual([1]);
  });
  it("and only for the type itself in summon, as nothing compares what that gives", () => {
    expect(errorsOf("summon<Convert<Set<number>, readonly number[]>>();")).toContain("TS9001");
    const runs =
      "/** @impl */ function runs<A>(): Convert<Set<A>, { run(): A }> { return { convert: (s) => ({ run: () => [...s][0] }) }; }";
    expect(errorsOf(`${runs}\nsummon<Convert<Set<number>, { run(): string }>>();`)).toContain(
      "TS9001"
    );
  });
  it("is less specific than one for the types themselves", () => {
    const { out } =
      resultOf(`/** @impl */ const own: Convert<Set<number>, number[]> = { convert: () => [7] };
export const out: number[][] = [convert(new Set([1])), summon<Convert<Set<number>, number[]>>().convert(new Set())];
export const strings: string[] = convert(new Set(["a"]));`);
    expect(out).toEqual([[7], [7]]);
  });
  it("is chosen among several by what the call needs", () => {
    const { out } =
      resultOf(`/** @impl */ function joined<A>(): Convert<Set<A>, string> { return { convert: (s) => [...s].join() }; }
const s: string = convert(new Set([1, 2]));
const l: number[] = convert(new Set([1, 2]));
export const out = [s, l];`);
    expect(out).toEqual(["1,2", [1, 2]]);
  });
  it("can have one that is worked out from the first", () => {
    const { out } =
      resultOf(`interface MapOf<R extends { [key in PropertyKey]: unknown }> { read<K extends keyof R>(key: K): R[K] }
/** @impl */ function mapOfLike<R extends { [key in PropertyKey]: unknown }>(): MapLike<MapOf<R>, keyof R, R[keyof R]> {
  return { get: (m, k) => m.read(k), same: (a, b) => a === b };
}
const m: MapOf<{ a: number; b: string }> = { read: (key) => ({ a: 1, b: "x" })[key] };
export const out = [summon<MapLike<typeof m, "a" | "b", number | string>>().get(m, "b"), lookUp(m, "a" as "a" | "b")];`);
    expect(out).toEqual(["x", 1]);
  });
  describe("with a type made from what the first gives", () => {
    const wanted = (type: string) => `
/** @impl */ export function first<A>(): Convert<Set<A>, A | null> { return { convert: (s) => [...s][0] ?? null }; }
/** @impl */ export function entries<V>(): Convert<Map<string, V>, Record<string, V>> { return { convert: (m) => Object.fromEntries(m) }; }
export const out = summon<Convert<${type}>>();`;
    it.each([
      "Set<string>, string | null",
      "Set<boolean>, boolean | null",
      "Set<string | number>, number | string | null",
      "Set<string | null>, string | null",
      "Map<string, number>, Record<string, number>",
      "Map<string, number>, { [name: string]: number }",
    ])("is for Convert<%s>", (type) => {
      expect(resultOf(wanted(type)).out).toHaveProperty("convert");
    });
    it.each([
      "Set<string>, number | null",
      "Set<string>, string | undefined",
      "Set<string>, string | number | null",
      "Set<string>, string",
      "Map<string, number>, Record<string, Date>",
      "Map<string, number>, number",
    ])("isn't for Convert<%s>", (type) => {
      expect(errorsOf(wanted(type))).toContain("TS9001");
    });
  });
  describe("is used for what it can give", () => {
    const main = (place: string, from: string) => `
class Dog { constructor(readonly name = "") {} }
class Cat extends Dog { lives = 9; }
class Box<A> { constructor(readonly value: A) {} }
interface Check<A> { ok(a: A): boolean }
interface Effect<A> { run(): A }
class Name<A> { constructor(readonly of: A) {} }
class Gift<A> { constructor(readonly gift: A) {} }
/** @impl */ function boxed<A>(): Convert<Box<A>, Box<A | undefined>> { return { convert: (b) => b }; }
/** @impl */ function pack<A>(): Convert<Map<A, A>, Box<A>> { return { convert: (m) => new Box([...m.keys()][0]) }; }
/** @impl */ function litter<S extends Dog>(): Convert<S, S[]> { return { convert: (s) => [s] }; }
/** @impl */ function check<A>(): Convert<Promise<A>, Check<A>> { return null!; }
/** @impl */ function first<A>(): Convert<A[], A | undefined> { return { convert: (s) => s[0] }; }
/** @impl */ function effect<A>(): Convert<WeakRef<Box<A>>, Effect<A>> { return null!; }
/** @impl */ function partial<A>(): Convert<WeakSet<Box<A>>, Partial<A>> { return null!; }
/** @impl */ function stored<A>(): Convert<WeakSet<Set<Box<A>>>, A & { id: string; at: Date }> { return null!; }
/** @impl */ function name<A>(): Convert<Name<A>, string & { readonly __of: A }> { return null!; }
/** @impl */ function gift<A>(): Convert<Gift<A>, A & { tag: 1 }> { return null!; }
export const out: ${place} = convert(${from});`;
    it.each([
      ["number | undefined", "[5]"],
      ["number | string | undefined", "[5]"],
      ["Box<number | undefined>", "new Box(1)"],
      ["Box<number>", "new Map([[1, 1]])"],
      ["Box<unknown>", "new Map([[1, 1]])"],
      ["{ readonly value: number }", "new Map([[1, 1]])"],
      ["object", "new Map([[1, 1]])"],
      ["Dog[]", "new Cat()"],
      ["readonly Dog[]", "new Cat()"],
      ["ArrayLike<Dog>", "new Cat()"],
      ["{ readonly length: number }", "new Dog()"],
      ["Check<Cat>", "Promise.resolve(new Dog())"],
      // The parameter of a method can be narrower, too.
      ["Check<Dog>", "Promise.resolve(new Cat())"],
      ["Effect<void>", "new WeakRef(new Box(1))"],
      ["{ readonly name?: string }", "new WeakSet([new Box(new Dog())])"],
      ["{ name: string; id: string }", "new WeakSet([new Set([new Box(new Dog())])])"],
      ["string", "new Name(1)"],
      ["Dog", "new Gift(new Cat())"],
    ])("%s from %s", (place, from) => {
      expect(allErrorsOf(main(place, from))).toBe("");
    });
    it.each([
      ["number", "new Dog()"],
      ["Date", "new Map([[1, 1]])"],
      ["Iterable<Cat>", "Promise.resolve(new Cat())"],
      ["Map<Dog, Dog>", "new Dog()"],
      ["() => number[]", "new Set([1])"],
    ])("not %s from %s", (place, from) => {
      expect(allErrorsOf(main(place, from))).toMatch(NO_FIT);
    });
    const LISTED = `/** @impl */ function elements<A>(): Convert<Set<A>, A[]> { return { convert: (s) => [...s] }; }
/** @impl */ function later<A>(): Convert<A[], Promise<A>> { return { convert: async (a) => a[0] }; }
`;
    it.each([
      ["a callback that gives nothing", "[new Set([1])].forEach((s) => convert(s));"],
      ["a parameter that takes an object", "new WeakSet<object>().add(convert(new Set([1])));"],
      [
        "an async function",
        "async function f(): Promise<number | null> { return convert([1]); } f();",
      ],
    ])("in %s", (_, code) => {
      expect(allErrorsOf(LISTED + code)).toBe("");
    });
    it.each([
      [
        "an async function that gives nothing",
        "async function f(): Promise<void> { return convert(new Set([1])); } f();",
      ],
      [
        "what an async function gives",
        "async function f(): Promise<string> { return convert([1]); } f();",
      ],
      [
        "what is awaited",
        "async function f() { const s: string = await convert([1]); return s; } f();",
      ],
    ])("not for %s, if it is another type", (_, code) => {
      expect(allErrorsOf(LISTED + code)).toMatch(NO_FIT);
    });
    const SEVERAL = `
/** @impl */ function pairs<A>(): Convert<Set<A>, Map<A, A>> { return { convert: (s) => new Map(s.entries()) }; }
/** @impl */ function getter<A>(): Convert<Set<A>, () => A> { return { convert: (s) => () => [...s][0] }; }
/** @impl */ function later<A>(): Convert<Set<A>, Promise<A[]>> { return { convert: async (s) => [...s] }; }
/** @impl */ function text<A>(): Convert<Set<A>, string> { return { convert: (s) => [...s].join() }; }
`;
    it.each([
      ["readonly (number | string)[]", "listed"],
      ["ReadonlyMap<number, number>", "pairs"],
      ["() => number | string", "getter"],
      ["PromiseLike<readonly number[]>", "later"],
      ["string | Date", "text"],
    ])("of several, for %s the one that can be it: %s", (place, used) => {
      const { code } = resultOf(`${SEVERAL}export const out: ${place} = convert(new Set([1]));`);
      expect(code).toMatch(new RegExp(`out.* = .*\\b${used}\\(`));
    });
    const TWO = (one: string, two: string, place: string) => `
class From<A> { constructor(readonly value: A) {} }
class Box<A> { constructor(readonly value: A) {} }
/** @impl */ function one<A>(): Convert<From<A>, ${one}> { return null!; }
/** @impl */ function two<A>(): Convert<From<A>, ${two}> { return null!; }
export const out = (): ${place} => convert(new From(1));
export const from = Box;`;
    it.each([
      ["A[]", "A[][]", "readonly number[]", "one"],
      ["A[]", "A[][]", "readonly (number | null)[][]", "two"],
      ["Box<A>", "Box<A[]>", "Box<number | null>", "one"],
      ["Box<A>", "Box<A[]>", "Box<readonly number[]>", "two"],
      ["A | null", "string", "string | undefined", "two"],
      ["{ kind: 'one'; a: A }", "{ kind: 'two'; a: A }", "{ readonly kind: 'two' }", "two"],
    ])("of %s and %s, for %s", (one, two, place, used) => {
      const { code } = transformAll(files(TWO(one, two, place)));
      expect(typecheck(code)).toEqual([]);
      expect(code["main.ts"]).toContain(`= ${used}())`);
    });
    it("or an error that names both, where only a function's type tells them apart", () => {
      const errors = errorsOf(TWO("Promise<A>", "Promise<A[]>", "PromiseLike<number>"));
      expect(errors).toMatch(/TS9052.*one.*two/s);
    });
    it("also where the typeclass only has a Partial of the type", () => {
      const main = `
/** @typeclass */ interface Lens<A, B> { pick(a: A): Partial<B> }
class Table<A> { constructor(readonly row: A) {} }
interface User { name: string }
interface Keyed { id: string }
/** @impl */ function own<A>(): Lens<Table<A>, A> { return { pick: (t) => t.row }; }
/** @impl */ function keyed<A>(): Lens<Table<A>, Keyed> { return { pick: () => ({ id: "k" }) }; }
function lens<A, B>(a: A, b: B, L: Lens<A, B> = implicit()): Partial<B> { return L.pick(a); }
const user = { name: "ann", age: 3 }, key = { id: "x" };
export const out = [lens(new Table<User>({ name: "bob" }), user), lens(new Table<User>(user), key)];`;
      expect(resultOf(main).out).toEqual([{ name: "bob" }, { id: "k" }]);
    });
    it("and a null argument chooses none", () => {
      const main = `${SEVERAL}
function convertOr<A, B>(a: A, other: B, C: Convert<A, B> = implicit()): B { return C.convert(a) ?? other; }
export const out = convertOr(new Set([1]), null);`;
      expect(errorsOf(main)).toContain("TS9052");
    });
    it("and it is an error where two can be it", () => {
      expect(errorsOf(`${SEVERAL}const out: Iterable<unknown> = convert(new Set([1]));`)).toContain(
        "TS9052"
      );
    });
  });
  it("takes a value that has more than it needs", () => {
    const main = (from: string) => `
class Box<A> { constructor(readonly value: A) {} }
class Marked<A> extends Box<A> { mark = true; }
/** @typeclass */ interface Put<C, V> { put(c: C, v: V): number }
function put<C, V>(c: C, v: V, P: Implicit<Put<C, V>> = implicit()): number { return P.put(c, v); }
/** @impl */ function boxes<A>(): Put<Set<A>, Box<A>> { return { put: (s, b) => s.add(b.value).size }; }
export const out = put(new Set([1]), ${from});`;
    expect(resultOf(main("new Marked(2)")).out).toBe(2);
    // TypeScript would make it a set of strings and numbers for the call.
    expect(allErrorsOf(main(`new Marked("a")`))).toContain(
      "`Marked<string>` where `boxes()` has `Box<A>`"
    );
    expect(allErrorsOf(main("new Date()"))).toMatch(NO_FIT);
  });
  it.each(["Iterable", "ArrayLike"])("takes a string for its %s", (type) => {
    const { out } = resultOf(`/** @typeclass */ interface Put<C, V> { put(c: C, v: V): number }
function put<C, V>(c: C, v: V, P: Implicit<Put<C, V>> = implicit()): number { return P.put(c, v); }
/** @impl */ function parts<A>(): Put<Set<A>, ${type}<A>> { return { put: (s, v) => Array.from(v).filter((a) => s.has(a)).length }; }
export const out = put(new Set(["a", "b"]), "abc");`);
    expect(out).toBe(2);
  });
  it("reads a head that names its typeclass by import()", () => {
    expect(
      errorsOf(`/** @impl */ export function sizes<A>(): import("./kinds.js").Convert<Map<A, A>, { size: number; of: A }> {
  return { convert: (m) => ({ size: m.size, of: [...m.keys()][0] }) };
}`)
    ).toBe("");
  });
  it("is for a tuple also where its elements have names", () => {
    const { out } =
      resultOf(`/** @impl */ const pair: Convert<Date, [x: number, y: number]> = { convert: () => [1, 2] };
export const out = summon<Convert<Date, [number, number]>>().convert(new Date());`);
    expect(out).toEqual([1, 2]);
  });
  it("can't be what another one takes", () => {
    const main = `/** @impl */ function pair<M>(ML: MapLike<M, string, number>): Eq<Set<M>> { return ${SAME}; }`;
    expect(errorsOf(main)).toContain(
      "[TS9012] This @impl tag can't work: the parameter ML takes an instance for several types"
    );
  });
  it("needs its first type to say what its parameters are", () => {
    const main = `/** @impl */ function dated<B>(): Convert<Date, B> { return null!; }`;
    expect(errorsOf(main)).toContain("nothing in Date says what B is");
  });
});

describe("an instance for every type under a bound", () => {
  it("is found for each", () => {
    const { out } = resultOf(`const s = summon<Schema<Str, string>>();
const l = summon<Schema<List<string>, string[]>>();
export const out = [s.parse(new Str(), 1), l.parse(new List(new Str()), [1, 2]), by(new Loud())];`);
    expect(out).toEqual(["1", ["1", "2"], "bound"]);
  });
  it("is found from a .d.ts", () => {
    const own = files("");
    const { "kinds.d.ts": kinds, "instances.d.ts": instances } = emitDeclarations(own);
    const main = `${HEAD}export const out = [by(new Str()), summon<MapLike<Map<string, number>, string, number>>().same("a", "a")];`;
    const lib: Files = { "kinds.d.ts": kinds, "instances.d.ts": instances };
    const published = transformAll({ ...lib, "main.ts": main }, ["main.ts"]);
    expect(transformErrors(published)).toEqual({});
    expect(typecheck({ ...lib, ...published.code })).toEqual([]);
    const code = { ...transformAll(own).code, ...published.code };
    expect(run(code, "main.ts", values).out).toEqual(["bound", true]);
  });
  it("is found for a class with more fields, one of several kinds", () => {
    const { out } =
      resultOf(`const extended = new Str() as Str & (Record<string, never> | { [x: string]: never });
export const out = by(extended);`);
    expect(out).toBe("bound");
  });
  it("can be object, for what isn't a primitive", () => {
    const main = `/** @impl */ function sameRef<S extends object>(): Eq<S> { return { equals: (a, b) => a === b, notEquals: (a, b) => a !== b }; }
class Id { constructor(readonly id: number) {} }
const id = new Id(1);
export const out = [summon<Eq<Id>>().equals(id, id), summon<Eq<Id>>().equals(id, new Id(1))];`;
    expect(resultOf(main).out).toEqual([true, false]);
    expect(errorsOf(`${main} summon<Eq<1n | "a">>();`)).toContain("TS9001");
  });
  it("can be object, and a branded string isn't one", () => {
    const bounded = (bound: string) => `type UserId = string & { readonly __id: true };
/** @impl */ function own<S extends ${bound}>(): Eq<S> { return ${SAME}; }
export const out = summon<Eq<UserId>>();`;
    for (const bound of ["object", "Record<string, unknown>"]) {
      expect(resultOf(bounded(bound)).code).toMatch(/out = .*\beqString\b/);
    }
    for (const bound of ["{ readonly __id: true }", "UserId"]) {
      expect(resultOf(bounded(bound)).code).toMatch(/out = .*\bown\b/);
    }
  });
  it("can be an enum, and a number isn't one", () => {
    const main = `enum Color { Red, Blue }
/** @typeclass */ interface Tag<A> { tag(a: A): string }
/** @impl */ function color<S extends Color>(): Tag<S> { return { tag: (c) => Color[c] }; }
export const out = summon<Tag<Color.Blue>>().tag(Color.Blue);`;
    expect(resultOf(main).out).toBe("Blue");
    expect(errorsOf(`${main} summon<Tag<number>>();`)).toContain("TS9001");
  });
  it.each([
    ["object", "UserId"],
    ["object", "UserId | Date"],
    ["Color", "number"],
  ])("can be %s, and a T extends %s isn't one", (bound, type) => {
    const main = `enum Color { Red, Blue }
type UserId = string & { readonly __id: true };
/** @typeclass */ interface Tag<A> { tag(a: A): string }
/** @impl */ function own<S extends ${bound}>(): Tag<S> { return { tag: () => "own" }; }
export function tag<T extends ${type}>(t: T): string { return summon<Tag<T>>().tag(t); }
export const all = Color;`;
    expect(errorsOf(main)).toContain("TS9001");
  });
  it("isn't for a type outside it, or one that nothing says", () => {
    expect(errorsOf("summon<Schema<Date, string>>();")).toContain("TS9001");
    expect(errorsOf("summon<Schema<Str | undefined, string>>();")).toContain("TS9001");
    expect(errorsOf("declare const some: any; by(some);")).toContain("TS9001");
    expect(errorsOf("declare const none: never; by(none);")).toContain("TS9001");
  });
  it("is for a type parameter that has the bound", () => {
    const { out } =
      resultOf(`function name<T extends Kind<unknown>>(kind: T): string { return by(kind); }
export const out = name(new Str());`);
    expect(out).toBe("bound");
  });
  it.each([
    ["a named type", "const own: Schema<Str, string> = { parse: () => 'x', by: 'own' };", "Str()"],
    [
      "a generic type",
      "function own<T>(): Schema<List<T>, T[]> { return { parse: () => [], by: 'own' }; }",
      "List(new Str())",
    ],
    [
      "a narrower bound",
      "function own<S extends Str>(): Schema<S, string> { return { parse: () => 'x', by: 'own' }; }",
      "Loud()",
    ],
  ])("comes after one for %s, wherever that is", (_, own, made) => {
    const main = `import "./own.js";
/** @impl */ function near<S extends Kind<unknown>>(): Schema<S, Out<S>> { return { parse: null!, by: "near" }; }
export const out = by(new ${made});`;
    const others = { "own.ts": `${HEAD}/** @impl */ export ${own}` };
    expect(resultOf(main, others).out).toBe("own");
  });
  it.each([
    ["narrower than the type", `S extends "s" | "m"`, `"s"`, "bounded"],
    ["narrower than the type, for a brand", "S extends Id", "UserId", "bounded"],
    ["wider than the type", "S extends string | number", `"s"`, "eqString"],
    ["wider than the type, that is the goal", "S extends string", "string", "eqString"],
  ])("against one for a wider type, with a bound %s", (_, bound, goal, used) => {
    const { code } = resultOf(`type Id = string & { readonly __id: true };
type UserId = Id & { readonly __user: true };
/** @impl */ function bounded<${bound}>(): Eq<S> { return ${SAME}; }
export const out = summon<Eq<${goal}>>();`);
    expect(code).toMatch(new RegExp(`out = .*\\b${used}\\b`));
  });
  it.each([
    [
      "a class without members of its own",
      "S extends NotFound",
      "S extends HttpError",
      "new NotFound()",
    ],
    ["an enum, against number", "S extends Color", "S extends number", "Color.Red"],
    [
      "a type argument, against any",
      "S extends List<string>",
      "S extends List<any>",
      "new List(new Str())",
    ],
    [
      "a function, against one that takes any",
      "S extends (name: string) => string",
      "S extends (...all: any[]) => any",
      "(name: string) => name",
    ],
    ["a member, against any", "S extends { a: string }", "S extends { a: any }", '{ a: "x" }'],
    [
      "one of an enum, against the enum",
      "S extends Color.Red",
      "S extends Color",
      "Color.Red as Color.Red",
    ],
  ])("comes after a narrower one: %s", (_, narrow, wide, value) => {
    const shared = `export class HttpError extends Error { status = 0; }
export class NotFound extends HttpError {}
export enum Color { Red, Blue }
/** @typeclass */ export interface Tag<A> { tag(a: A): string }`;
    const names = `import { Color, HttpError, NotFound, type Tag } from "./shared.js";
export const some = [Color, HttpError, NotFound];`;
    const main = `import "./narrow.js";
${names}
function tag<A>(a: A, T: Implicit<Tag<A>> = implicit()): string { return T.tag(a); }
/** @impl */ function near<${wide}>(): Tag<S> { return { tag: () => "wide" }; }
export const out = tag(${value});`;
    const others = {
      "shared.ts": shared,
      "narrow.ts": `${HEAD}${names}
/** @impl */ export function far<${narrow}>(): Tag<S> { return { tag: () => "narrow" }; }`,
    };
    expect(resultOf(main, others).out).toBe("narrow");
  });
  it("comes before one for the enum, where it is for one of its members", () => {
    const { code } = resultOf(`enum Color { Red, Blue }
/** @impl */ const color: Eq<Color> = ${SAME};
/** @impl */ function red<S extends Color.Red>(): Eq<S> { return ${SAME}; }
export const out = [summon<Eq<Color.Red>>(), summon<Eq<Color.Blue>>()];`);
    expect(code).toMatch(/out = .*\bred\b.*\bcolor\b/);
  });
  it("is an error where three each beat the next, by an any in each", () => {
    const main = `/** @impl */ function a<S extends { p: "a"; q: string; r: any }>(): Eq<S> { return ${SAME}; }
/** @impl */ function b<S extends { p: string; q: any; r: "a" }>(): Eq<S> { return ${SAME}; }
/** @impl */ function c<S extends { p: any; q: "a"; r: string }>(): Eq<S> { return ${SAME}; }
class All { p = "a" as const; q = "a" as const; r = "a" as const; }
summon<Eq<All>>();`;
    expect(errorsOf(main)).toMatch(/TS9052/);
    expect(errorsOf(main)).not.toContain("TS9999");
  });
  it("that has no tag is named where there is no instance", () => {
    const main = `class Id { constructor(readonly id: number) {} }
export function named<S extends Id>(): Schema<S, string> { return null!; }
summon<Schema<Id, string>>();`;
    expect(errorsOf(main)).toMatch(/named.*@impl/);
  });
  it("that takes as much as an instance for a wider type is decided by which is nearer", () => {
    const { code } =
      resultOf(`/** @impl */ function near<S extends string>(): Eq<S> { return ${SAME}; }
export const out = summon<Eq<"s">>();`);
    expect(code).toMatch(/out = .*\bnear\b/);
  });
  it("comes after a generic one, also where the bound is narrower", () => {
    const { out } =
      resultOf(`/** @impl */ function own<T>(): Schema<List<T>, T[]> { return { parse: () => [], by: "own" }; }
/** @impl */ function near<S extends List<string>>(): Schema<S, string[]> { return { parse: null!, by: "near" }; }
export const out = by(new List(new Str()));`);
    expect(out).toBe("own");
  });
  it("that is as near as another is an error", () => {
    const main = `/** @impl */ function one<S extends Str>(): Schema<S, string> { return null!; }
/** @impl */ function two<S extends Str>(): Schema<S, string> { return null!; }
by(new Str());`;
    expect(errorsOf(main)).toContain("TS9052");
  });
  it("takes what it needs", () => {
    const { out } =
      resultOf(`${ID}/** @impl */ function shy<S extends Id>(E: Eq<S>): Convert<S, boolean> { return { convert: (a) => E.equals(a, a) }; }
const yes: boolean = convert(new User(1));
export const out = [yes, summon<Eq<User[]>>().equals([new User(1)], [new User(1)])];`);
    expect(out).toEqual([true, true]);
  });
  it("serves the fields of a derive, and methods", () => {
    const { out } = resultOf(`import { derive } from "typesugar";
import "@typesugar/std/syntax/eq";
${ID}/** @derive(Eq) */ interface Post { by: User }
const [a, b] = [new User(1), new User(1)];
export const out = [summon<Eq<Post>>().equals({ by: a }, { by: b }), a.equals(b)];`);
    expect(out).toEqual([true, true]);
  });
  it.each([
    ["", "an instance for S alone would fit every type"],
    [
      " extends unknown",
      "an instance for every S that extends unknown would fit nearly every type",
    ],
    [" extends {}", "an instance for every S that extends {} would"],
    [" extends Object", "an instance for every S that extends Object would"],
    [" extends any", "an instance for every S that extends any would"],
    [" extends Loose", "an instance for every S that extends Loose would"],
    [" extends (any)", "an instance for every S that extends (any) would"],
    [" extends { next: S }", "S extends { next: S }, which is made from the parameter itself"],
    [" extends string | null", "string | null includes null or undefined"],
  ])("needs a bound that says something: S%s", (bound, why) => {
    const main = `type Loose = any;
/** @impl */ function every<S${bound}>(): Eq<S> { return ${SAME}; }`;
    expect(errorsOf(main)).toContain(`[TS9012] This @impl tag can't work: ${why}`);
  });
});
