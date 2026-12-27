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
const HEAD = `import { implicit, summon, type Eq } from "typesugar";
import { by, convert, type Convert, Kind, List, lookUp, Loud, type MapLike, type Out, type Schema, Str } from "./kinds.js";
import { anyKind, listed, mapLike } from "./instances.js";
export const all = [implicit, by, convert, Kind, List, lookUp, Loud, Str, anyKind, listed, mapLike];
`;
const SAME = "{ equals: () => true, notEquals: () => false }";

const files = (main: string): Files => ({
  "kinds.ts": KINDS,
  "instances.ts": INSTANCES,
  "main.ts": HEAD + main,
});
const values = { typesugar: std, "@typesugar/std": std };

/** What `main` exports as `out`, and the code it became, after a check that finds nothing. */
function resultOf(main: string): { out: unknown; code: string } {
  const transformed = transformAll(files(main));
  expect(transformErrors(transformed)).toEqual({});
  expect(typecheck(transformed.code)).toEqual([]);
  return { out: run(transformed.code, "main.ts", values).out, code: transformed.code["main.ts"] };
}
const errorsOf = (main: string): string =>
  (transformErrors(transformAll(files(main)))["main.ts"] ?? []).join("\n");

describe("an instance for several types", () => {
  it("is found by the first, and the others agree", () => {
    const { out } = resultOf(`const m = new Map([["a", 1]]);
export const out = [summon<MapLike<Map<string, number>, string, number>>().get(m, "a"), lookUp(m, "a")];`);
    expect(out).toEqual([1, 1]);
  });
  it("isn't one for others", () => {
    expect(errorsOf("summon<MapLike<Map<string, number>, number, number>>();")).toContain("TS9001");
    expect(errorsOf("summon<Convert<Set<string>, number[]>>();")).toContain("TS9001");
    expect(errorsOf("export const n: number = convert(new Set([1]));")).toContain("TS9001");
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
    const all = { ...files(main), "own.ts": `${HEAD}/** @impl */ export ${own}` };
    const transformed = transformAll(all);
    expect(transformErrors(transformed)).toEqual({});
    expect(run(transformed.code, "main.ts", values).out).toBe("own");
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
    const { out } = resultOf(`class Id { constructor(readonly id: number) {} }
/** @impl */ function eqId<S extends Id>(): Eq<S> { return { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id }; }
/** @impl */ function shy<S extends Id>(E: Eq<S>): Convert<S, boolean> { return { convert: (a) => E.equals(a, a) }; }
class User extends Id {}
const yes: boolean = convert(new User(1));
export const out = [yes, summon<Eq<User[]>>().equals([new User(1)], [new User(1)])];`);
    expect(out).toEqual([true, true]);
  });
  it("serves the fields of a derive, and methods", () => {
    const { out } = resultOf(`import { derive } from "typesugar";
import "@typesugar/std/syntax/eq";
class Id { constructor(readonly id: number) {} }
/** @impl */ function eqId<S extends Id>(): Eq<S> { return { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id }; }
class User extends Id {}
/** @derive(Eq) */ interface Post { by: User }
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
    [" extends string | null", "string | null includes null or undefined"],
  ])("needs a bound that says something: S%s", (bound, why) => {
    const main = `/** @impl */ function every<S${bound}>(): Eq<S> { return ${SAME}; }`;
    expect(errorsOf(main)).toContain(`[TS9012] This @impl tag can't work: ${why}`);
  });
});
