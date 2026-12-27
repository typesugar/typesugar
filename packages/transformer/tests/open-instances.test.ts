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
const NO_FIT = /TS9001|TS9014|^main\.ts: /;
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
  describe("gives a call only what TypeScript would take there", () => {
    const main = (place: string, from: string) => `
class Dog { constructor(readonly name = "") {} }
class Cat extends Dog { lives = 9; }
class Box<A> { constructor(readonly value: A) {} }
interface Check<A> { ok(a: A): boolean }
/** @impl */ function boxed<A>(): Convert<Box<A>, Box<A | undefined>> { return { convert: (b) => b }; }
/** @impl */ function pack<A>(): Convert<Map<A, A>, Box<A>> { return { convert: (m) => new Box([...m.keys()][0]) }; }
/** @impl */ function litter<S extends Dog>(): Convert<S, S[]> { return { convert: (s) => [s] }; }
/** @impl */ function check<A>(): Convert<Promise<A>, Check<A>> { return null!; }
/** @impl */ function first<A>(): Convert<A[], A | undefined> { return { convert: (s) => s[0] }; }
export const out: ${place} = convert(${from});`;
    it.each([
      ["number | undefined", "[5]"],
      ["number | string | undefined", "[5]"],
      ["Box<number | undefined>", "new Box(1)"],
      ["Box<number>", "new Map([[1, 1]])"],
      ["Box<unknown>", "new Map([[1, 1]])"],
      ["{ readonly value: number }", "new Map([[1, 1]])"],
      ["Dog[]", "new Cat()"],
      ["readonly Dog[]", "new Cat()"],
      ["ArrayLike<Dog>", "new Cat()"],
      ["{ readonly length: number }", "new Dog()"],
      ["Check<Cat>", "Promise.resolve(new Dog())"],
      // The parameter of a method can be narrower, too.
      ["Check<Dog>", "Promise.resolve(new Cat())"],
    ])("%s from %s", (place, from) => {
      expect(allErrorsOf(main(place, from))).toBe("");
    });
    it.each([
      ["number", "[5]"],
      ["string | undefined", "[5]"],
      ["Box<string | undefined>", "new Box(1)"],
      ["Box<string>", "new Map([[1, 1]])"],
      ["Date", "new Map([[1, 1]])"],
      ["{ readonly value: string }", "new Map([[1, 1]])"],
      ["Cat[]", "new Dog()"],
      ["readonly Cat[]", "new Dog()"],
      ["ArrayLike<Cat>", "new Dog()"],
      ["Iterable<Cat>", "new Dog()"],
      ["Map<Dog, Dog>", "new Dog()"],
      ["Date[]", "new Set([1])"],
      ["Iterable<Date>", "new Set([1])"],
      ["() => number[]", "new Set([1])"],
    ])("not %s from %s", (place, from) => {
      expect(allErrorsOf(main(place, from))).toMatch(NO_FIT);
    });
    // Whether a value takes an `A` or gives one, however deep in it that is.
    const made = (type: string, place: string, from: string) => `
class Dog { constructor(readonly name = "") {} }
class Cat extends Dog { lives = 9; }
interface Check<A> { readonly ok: (a: A) => boolean }
interface Holder<A> { readonly check: Check<A> }
interface Named<N, A> { readonly name: N; readonly ok: (a: A) => boolean }
interface Cell<A> { readonly get: () => A; readonly set: (a: A) => void }
interface Stream<A> { each(f: (a: A) => void): void; next(): Stream<A> }
interface Folded<A> { fold(f: (a: A, b: A) => A): A }
interface Box<A> { readonly get: () => A }
interface Rec<A> { readonly all: { [K in keyof A]: A[K] } }
interface Node<A> { readonly id: number; readonly link: Link<A>; readonly value: A }
interface Link<A> { readonly back: Node<A> }
type Json<A> = A | Json<A>[];
class Cage<A> { #secret: A; constructor(a: A) { this.#secret = a; } get(): A { return this.#secret; } }
class Secret<A> { constructor(private readonly secret: A) {} get(): A { return this.secret; } }
/** @impl */ function make<A>(): Convert<Promise<A>, ${type}> { return null!; }
export const out: ${place} = convert(Promise.resolve(new ${from}()));`;
    it.each([
      ["Check<A>[]", "Check<Cat>[]", "Dog"],
      ["Holder<A>", "Holder<Cat>", "Dog"],
      ["Named<string, A>", "Named<string, Cat>", "Dog"],
      ["Check<Check<A>>", "Check<Check<Dog>>", "Cat"],
      ["Cell<A>", "{ readonly get: () => Dog }", "Cat"],
      ["Stream<A>", "Stream<Dog>", "Cat"],
      // TypeScript makes `A` a Dog for the call, and the promise of a Cat is one of a Dog.
      ["Cell<A>", "Cell<Dog>", "Cat"],
      ["[A, Check<A>]", "readonly [Dog, Check<Dog>]", "Cat"],
      ["Promise<A>", "Promise<Dog>", "Cat"],
      ["(a: A) => void", "(a: Cat) => void", "Dog"],
      ["Map<string, A>", "ReadonlyMap<string, Dog>", "Cat"],
      ["Record<string, A>", "{ readonly [name: string]: Dog }", "Cat"],
      ["{ item: A }", "Record<string, Dog>", "Cat"],
      ["Promise<A>", "Promise<Dog | string>", "Cat"],
      ["Promise<A>", "PromiseLike<Dog>", "Cat"],
      ["Folded<A>", "Folded<Dog | string>", "Cat"],
      ["AsyncIterable<A>", "AsyncIterable<unknown>", "Dog"],
      ["A[]", "object", "Dog"],
      ["A & { tag: 1 }", "Dog", "Cat"],
      ["(a: A) => void", "(a: Dog, b: string) => unknown", "Dog"],
      ["(a: A, b: A) => void", "(...all: Cat[]) => void", "Dog"],
      ["(...all: A[]) => void", "(a: Cat, b: Cat) => void", "Dog"],
      ["{ rec: Rec<A> }", "{ rec: Rec<Dog> }", "Dog"],
      ["Rec<A>[]", "readonly Rec<Dog>[]", "Cat"],
      ["() => A", "() => void", "Dog"],
      ["Holder<A>", "Record<string, any>", "Dog"],
      ["{ item?: A }", "Record<string, Dog>", "Cat"],
      ["Cage<A>", "Cage<Dog | string>", "Cat"],
      ["Cage<A>", "{ get(): Dog }", "Cat"],
      ["Readonly<A>", "{ readonly name: string }", "Dog"],
      ["Omit<A, 'lives'>", "{ readonly name: string }", "Cat"],
      ["{ ok: boolean; a: A }", "{ ok: true; a: Dog } | { ok: false; a: Dog }", "Cat"],
      ["(a: A, b: string) => void", "(...all: [Cat, string]) => void", "Dog"],
      ["(...all: [A, string]) => void", "(a: Cat, b: string) => void", "Dog"],
      ["[string, ...A[]]", "readonly [string, ...Dog[]]", "Cat"],
      ["(a: A) => void", "Function", "Dog"],
      ["{ a?: A }", "{ a?: Dog } & { label?: string }", "Cat"],
      ["A & { tag: 1 }", "{ readonly name: string; tag: 1 }", "Cat"],
      ["A & { tag: 1 }", "Dog & { tag: number }", "Cat"],
      ["Json<A>", "Json<Dog | string>", "Cat"],
    ])("%s is a %s, from a %s", (type, place, from) => {
      expect(allErrorsOf(made(type, place, from))).toBe("");
    });
    it.each([
      ["Check<A>[]", "Check<Dog>[]", "Cat"],
      ["Holder<A>", "Holder<Dog>", "Cat"],
      ["Named<string, A>", "Named<string, Dog>", "Cat"],
      ["Check<Check<A>>", "Check<Check<Cat>>", "Dog"],
      // For the call, TypeScript makes `A` a Cat, which the promise doesn't have.
      ["[A, Check<A>]", "readonly [Dog, Check<Cat>]", "Dog"],
      ["Cell<A>", "Cell<Cat>", "Dog"],
      ["Stream<A>", "Stream<Cat>", "Dog"],
      ["Promise<A>", "Promise<Cat>", "Dog"],
      ["(a: A) => void", "(a: Dog) => void", "Cat"],
      ["Map<string, A>", "ReadonlyMap<string, Cat>", "Dog"],
      ["Record<string, A>", "{ readonly [name: string]: Cat }", "Dog"],
      ["{ item: A }", "Record<string, Cat>", "Dog"],
      ["Promise<A>", "PromiseLike<Cat>", "Dog"],
      ["Folded<A>", "Folded<Cat>", "Dog"],
      ["Box<Box<A>>", "Cell<Cell<Cat>>", "Dog"],
      ["(a: A, b: A) => void", "(a: Dog) => void", "Dog"],
      ["(...all: A[]) => void", "(a: Dog, b: Dog) => void", "Cat"],
      // An interface has no index signature, and a type whose members are all optional needs one.
      ["Holder<A>", "Record<string, unknown>", "Dog"],
      ["A[]", "Record<string, Dog>", "Dog"],
      ["A[]", "{ name?: string }", "Dog"],
      ["Box<A>", "new () => unknown", "Dog"],
      ["(a: A) => void", "{ title?: string }", "Dog"],
      ["Box<A> & { name: string }", "Record<string, unknown>", "Dog"],
      ["A & { tag: 1 }", "Record<string, unknown>", "Dog"],
      ["Secret<A>", "{ get(): Dog; secret: Dog }", "Dog"],
      ["{ item?: A }", "{ item: Dog | undefined }", "Dog"],
      ["{ item: A | undefined }", "Record<string, Dog>", "Dog"],
      // Only TypeScript can compare these, and it does: the instance is in the call.
      ["Readonly<A>", "{ readonly name: number }", "Dog"],
      ["Promise<Partial<A>>", "Promise<string>", "Dog"],
      ["A extends string ? 1 : 2", "1", "Dog"],
      ["Cage<A>", "Cage<Cat>", "Dog"],
      ["Json<A>", "Json<Cat>", "Dog"],
      ["A & { tag: 1 }", "{ readonly name: number; tag: 1 }", "Cat"],
      ["Cage<A>", "{ get(): Dog; '#secret': Dog }", "Dog"],
      ["{ ok: boolean; a: A }", "{ ok: true; a: Cat } | { ok: false; a: Dog }", "Dog"],
      ["{ ok: boolean; a: A }", "{ ok: true; a: Dog }", "Dog"],
      ["(...all: [A, string]) => void", "(a: Dog, b: number) => void", "Dog"],
      ["[A, ...A[]]", "readonly [Dog, ...string[]]", "Dog"],
      ["[...A[], string]", "readonly [...string[], string]", "Dog"],
      ["{ b?: A }", "{ a?: Dog } & { label?: string }", "Dog"],
      // Only what a method's callback gives may be wider.
      [
        "{ readonly on: (f: (a: A) => void) => void }",
        "{ readonly on: (f?: (a: Dog) => void) => void }",
        "Dog",
      ],
      // The node isn't one, and so the link isn't either.
      [
        "{ node: Node<A>; link: Link<A> }",
        "{ node: Node<Cat> | { id: number }; link: Link<Cat> }",
        "Dog",
      ],
    ])("%s isn't a %s, from a %s", (type, place, from) => {
      expect(allErrorsOf(made(type, place, from))).toMatch(NO_FIT);
    });
    it("in time, for types whose methods give more and more of one another", () => {
      const all = [0, 1, 2].map((n) => {
        const methods = [0, 1, 2].map((m) => {
          const to = `Q${(n + m) % 3}`;
          return `both${m}<U>(f: (a: A) => U, o: ${to}<U>): ${to}<[A, U]>; kept${m}(f: (a: A, q: ${to}<A>) => boolean): ${to}<A[]>;`;
        });
        return `interface Q${n}<A> { readonly value: A; ${methods.join(" ")} }`;
      });
      const main = (place: string) => `${all.join("\n")}
/** @impl */ function wrapped<A>(): Convert<Set<A>, Q0<A>> { return null!; }
export const out: ${place} = convert(new Set([1]));`;
      expect(allErrorsOf(main("Q0<number | string>"))).toBe("");
      expect(allErrorsOf(main("Q0<string>"))).toMatch(NO_FIT);
    }, 15_000);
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
    it("of two, the one that can be it", () => {
      const { out } =
        resultOf(`/** @impl */ function pairs<A>(): Convert<Set<A>, Map<A, A>> { return { convert: (s) => new Map(s.entries()) }; }
export const out: readonly number[] = convert(new Set([1]));`);
      expect(out).toEqual([1]);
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
    // TypeScript makes it a set of strings and numbers for the call.
    expect(resultOf(main(`new Marked("a")`)).out).toBe(2);
    expect(allErrorsOf(main("new Date()"))).toMatch(NO_FIT);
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
