/**
 * An instance that says a type which nothing else in the call does (PEP-076): `number`, for
 * `nodeList(links)` with a `GraphLike<Links, number, Link>`. TypeScript is given the call with the
 * instance in it, so it knows what the call gives. The output has the instance once, as before.
 */
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { type FillableCall, unknownPlaces } from "@typesugar/macros";
import * as std from "@typesugar/std";
import * as path from "node:path";
import { transformCode } from "@typesugar/transformer-core";
import { cliProjects, hasBuild } from "./cli-project.js";
import {
  createProgram,
  ROOT,
  run,
  transformAll,
  transformErrors,
  typecheck,
} from "./external-types-harness.js";

// Each makes several programs, and many tests run at once in this repo's suite.
vi.setConfig({ testTimeout: 120_000 });

const GL = `import "typesugar/required";
import { type Eq, implicit } from "typesugar";
/** @typeclass */
export interface GraphLike<G, N, E> { nodes(g: G): Iterable<N>; edges(g: G): Iterable<E>; from(e: E): N }
export function nodeList<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): N[] { return [...GL.nodes(g)]; }
export function repeats<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit(), eq: Eq<N> = implicit()): number {
  const all = [...GL.nodes(g)];
  return all.filter((a, i) => all.findIndex((b) => eq.equals(a, b)) !== i).length;
}
/** The instance that decides comes second. */
export function firstOf<G, N, E>(g: G, eq: Eq<N> = implicit(), GL: GraphLike<G, N, E> = implicit()): N | undefined {
  return [...GL.nodes(g)].find((n) => eq.equals(n, n));
}
export function has<G, N, E>(g: G, n: N, GL: GraphLike<G, N, E> = implicit(), eq: Eq<N> = implicit()): boolean {
  return [...GL.nodes(g)].some((m) => eq.equals(m, n));
}
export function total<G, N, E>(g: G, weigh: (e: E) => number, GL: GraphLike<G, N, E> = implicit()): number {
  return [...GL.edges(g)].reduce((sum, e) => sum + weigh(e), 0);
}
export class Walker<G, N, E> {
  constructor(readonly g: G, readonly GL: GraphLike<G, N, E> = implicit()) {}
  all(): N[] { return [...this.GL.nodes(this.g)]; }
}
export interface Runs<C, R> { run(c: C): R }
export function runOn<C, R>(c: C, R: Runs<C, R> = implicit()): R { return R.run(c); }
export interface MapLike<M, K, V> { entries(m: M): Iterable<[K, V]>; same(a: K, b: K): boolean }
export function entries<M, K, V>(m: M, ML: MapLike<M, K, V> = implicit()): [K, V][] { return [...ML.entries(m)]; }
/** @impl */
export function mapLike<K, V>(eq: Eq<K>): MapLike<Map<K, V>, K, V> { return { entries: (m) => m.entries(), same: eq.equals }; }
`;
const LINKS = `import type { GraphLike } from "./gl.js";
export class Links { constructor(readonly to: Map<number, number[]>) {} }
interface Link { src: number; dst: number; hours: Date }
/** @impl */
export const linksGraph: GraphLike<Links, number, Link> = {
  nodes: (g) => g.to.keys(),
  *edges(g) { for (const [src, ds] of g.to) for (const dst of ds) yield { src, dst, hours: new Date(src) }; },
  from: (e) => e.src,
};
`;
const HEAD = `import { implicit } from "typesugar";
import { entries, firstOf, type GraphLike, has, nodeList, repeats, runOn, type Runs, total, Walker } from "./gl.js";
import { Links } from "./links.js";
const links = new Links(new Map([[1, [2]], [2, []]]));
class Sync { rows = ["a"] }
class Async { rows = ["b"] }
/** @impl */ const syncRuns: Runs<Sync, string[]> = { run: (c) => c.rows };
/** @impl */ const asyncRuns: Runs<Async, Promise<string[]>> = { run: async (c) => c.rows };
`;

const files = (main: string) => ({ "gl.ts": GL, "links.ts": LINKS, "main.ts": HEAD + main });
/** What `main` exports as `out`, after a check that finds nothing. */
function outOf(main: string): unknown {
  const transformed = transformAll(files(main));
  expect(transformErrors(transformed)).toEqual({});
  expect(typecheck(transformed.code)).toEqual([]);
  return run(transformed.code, "main.ts", { typesugar: std, "@typesugar/std": std }).out;
}

describe("the instance decides what a call gives", () => {
  const right: Record<string, readonly [main: string, out: unknown]> = {
    "a result": ["export const out: number[] = nodeList(links).map((n) => n + 1);", [2, 3]],
    "a second instance that depends on the first": ["export const out = repeats(links);", 0],
    "the instance after one that needs its type": [
      "export const out: number | undefined = firstOf(links);",
      1,
    ],
    "a callback before it": ["export const out = total(links, (e) => e.hours.getTime());", 1],
    "a method without types before it": [
      `function totalBy<G, N, E>(g: G, how: { by(e: E): number }, GL: GraphLike<G, N, E> = implicit()): number { return total(g, how.by, GL); }
export const out = totalBy(links, { by(e) { return e.hours.getTime(); } });`,
      1,
    ],
    "one of two, chosen by the type that another call gives a callback": [
      `class Both { at = 5 }
/** @impl */ const bothText: Runs<Both, string> = { run: (b) => "" + b.at };
/** @impl */ const bothDate: Runs<Both, Date> = { run: (b) => new Date(b.at) };
function done<C, R>(c: C, then: (r: R) => number, R: Runs<C, R> = implicit()): number { return then(R.run(c)); }
const onDate = <T,>(f: (d: Date) => T) => f;
export const out = done(new Both(), onDate((d) => d.getTime()));`,
      5,
    ],
    "a value for a type that it also has": ["export const out = has(links, 2);", true],
    "a value or a promise": [
      "export const out: number = runOn(new Sync()).length; void runOn(new Async()).then((r) => r.length);",
      1,
    ],
    "a generic instance, with what it needs": [
      `export const out: string[] = entries(new Map([["a", 1]])).map(([k, v]) => k.toUpperCase() + v.toFixed());`,
      ["A1"],
    ],
    "a constructor": ["export const out: number[] = new Walker(links).all();", [1, 2]],
    "a call on what another call gives": [
      "const all = nodeList(links); export const out = has(links, all[1]) && nodeList(new Walker(links).g).length;",
      2,
    ],
    "a call in an argument of another": [
      "export const out = has(links, nodeList(links)[0]);",
      true,
    ],
    "the enclosing function's instance": [
      "function first<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): N { return nodeList(g)[0]; } export const out: number = first(links) + 1;",
      2,
    ],
    "an argument that is left out because it is void": [
      `class Reader<I> {
  list<G, N, E>(g: G, input: I, GL: GraphLike<G, N, E> = implicit()): N[] { return nodeList(g, GL); }
}
export const out: number[] = new Reader<void>().list(links);`,
      [1, 2],
    ],
    "a function that isn't called by its name alone": [
      'import * as gl from "./gl.js"; export const out: number[] = (gl.nodeList)(links);',
      [1, 2],
    ],
    "an argument that may be left out before it": [
      `import type { Implicit } from "typesugar";
function named<G, N, E>(g: G, name?: string, GL?: Implicit<GraphLike<G, N, E>>): N[] { return name ? [] : [...GL!.nodes(g)]; }
export const out: number[] = named(links);`,
      [1, 2],
    ],
    "a trailing comma and a comment": [
      "export const out = nodeList(\n  links, // the graph\n).map((n) => n + 1);",
      [2, 3],
    ],
  };
  for (const [name, [main, out]] of Object.entries(right)) {
    it(name, () => expect(outOf(main)).toEqual(out));
  }
});

describe("an instance for every type that meets a bound", () => {
  const SCHEMA = `import "typesugar/required";
import { implicit } from "typesugar";
export interface Shape { readonly out?: unknown }
export type Out<S extends Shape> = NonNullable<S["out"]>;
export class Text implements Shape { readonly out?: string; read(d: unknown) { return String(d); } }
export class Num implements Shape { readonly out?: number; read(d: unknown) { return Number(d); } }
export class Bare { private x = 1; }
export interface Schema<S, A> { parse(s: S, data: unknown): A }
/** @impl */
export function shapeSchema<S extends Shape & { read(d: unknown): unknown }>(): Schema<S, Out<S>> {
  return { parse: (s, d) => s.read(d) as Out<S> };
}
/** @impl */
export const numSchema: Schema<Num, number> = { parse: () => 42 };
export function parse<S, A>(s: S, data: unknown, SS: Schema<S, A> = implicit()): A { return SS.parse(s, data); }
`;
  const schemas = (main: string) => ({
    "schema.ts": SCHEMA,
    "main.ts": `import { Bare, Num, parse, Text } from "./schema.js";\nvoid Bare; ${main}`,
  });
  const outOfSchemas = (main: string): unknown => {
    const transformed = transformAll(schemas(main));
    expect(transformErrors(transformed)).toEqual({});
    expect(typecheck(transformed.code)).toEqual([]);
    return run(transformed.code, "main.ts", { typesugar: std, "@typesugar/std": std }).out;
  };
  it("gives the type that is worked out from the argument's", () => {
    expect(outOfSchemas("export const out = parse(new Text(), 1).toUpperCase();")).toBe("1");
  });
  it("with an annotation on the result", () => {
    expect(outOfSchemas("export const out: string | number = parse(new Text(), 1);")).toBe("1");
  });
  it("is a worse match than one for the type itself", () => {
    expect(outOfSchemas("export const out: number = parse(new Num(), 1);")).toBe(42);
  });
  it("isn't for a type that doesn't meet it", () => {
    const { "main.ts": errors } = transformErrors(
      transformAll(schemas("export const out = parse(new Bare(), 1);"))
    );
    expect(errors.join()).toContain("No instance found for `Schema<Bare, unknown>`");
  });
  it("is found in the file that declares it", () => {
    const main = `import type { Schema } from "./schema.js";
class Flag { readonly on = true; }
/** @impl */
export const flagSchema: Schema<Flag, "on"> = { parse: () => "on" };
class Box<T> { constructor(readonly value: T) {} }
/** @impl */
export function boxSchema<T>(): Schema<Box<T>, T> { return { parse: (s) => s.value }; }
export const out = [parse(new Flag(), 1).length, parse(new Box("a"), 1).length];`;
    expect(outOfSchemas(main)).toEqual([2, 1]);
  });
  it("reports a result that the instance doesn't give", () => {
    const { code } = transformAll(
      schemas("export const out: { nope: number } = parse(new Text(), 1);")
    );
    expect(typecheck(code).join()).toContain("nope");
  });
});

/** The errors of typesugar and of TypeScript for `main`, the latter's as "file: message". */
function errorsOf(main: string, others: Record<string, string> = {}): string[] {
  const sources: Record<string, string> = { ...files(main), ...others };
  const transformed = transformAll(sources);
  return [...Object.values(transformErrors(transformed)).flat(), ...typecheck(transformed.code)];
}

describe("a type of a generic instance that only TypeScript can work out", () => {
  const COMPARES = `
class Box<A> { constructor(readonly value: A) {} }
interface Compare<A> { readonly compare: (a: A, b: A) => number }
/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
/** @typeclass */ interface Has<S, B> { has(s: S, b: B): string }
function use<A, B>(a: A, C: Conv<A, B> = implicit()): B { return C.conv(a); }
function holds<S, B>(s: S, b: B, H: Has<S, B> = implicit()): string { return H.has(s, b); }
/** @impl */ function near<A>(): Conv<Box<A>, Compare<A>> { return null!; }
/** @impl */ function by<A>(): Has<Box<A>, Compare<A>> { return null!; }
/** @impl */ function takes<A>(): Has<Set<A>, (a: A) => void> { return null!; }
declare const text: Compare<string>, number: Compare<number>;
export const used = [near, by, takes, text, number];
`;
  it.each([
    [
      "in an argument",
      "holds(new Box(1), text);",
      "This call has `Compare<string>` where `by()` has `Compare<A>`",
    ],
    [
      "in a function",
      "holds(new Set([1]), (a: string) => {});",
      "This call has `(a: string) => void` where `takes()` has `(a: A) => void`",
    ],
  ])("is an error where the call has another: %s", (_, code, message) => {
    const errors = errorsOf(COMPARES + code);
    expect(errors, errors.join("\n")).toHaveLength(1);
    expect(errors[0]).toContain(`[TS9014] ${message}`);
    expect(errors[0]).toContain("`A` is `number` there");
  });
  it("is TypeScript's own in the place of the result", () => {
    const errors = errorsOf(COMPARES + "const z: Compare<string> = use(new Box(1)); z;");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("'Compare<number>' is not assignable to type 'Compare<string>'");
  });
  it("is none where the call has it", () => {
    const code = `const z: Compare<number> = use(new Box(1)); z;
holds(new Box(1), number); holds(new Set([1]), (a: number) => {});`;
    expect(errorsOf(COMPARES + code)).toEqual([]);
  });
});

/** `add` and `get` compare the types of their parameters both ways, as methods do for TypeScript. */
describe("a wrong type that TypeScript takes, as it works out a type of the instance from it", () => {
  const SINKS = `
/** @typeclass */ interface Sink<C, A> { add(c: C, a: A): void }
/** @typeclass */ interface Get<M, K, V> { get(m: M, k: K): V | undefined }
interface Order<A> { compare(a: A, b: A): number }
/** @typeclass */ interface By<C, O> { by(c: C, o: O): C }
/** @typeclass */ interface Ordered<C, O> { order(c: C): O }
/** @impl */ function setSink<A>(): Sink<Set<A>, A> { return { add: (c, a) => void c.add(a) }; }
/** @impl */ function mapGet<K, V>(): Get<Map<K, V>, K, V> { return { get: (m, k) => m.get(k) }; }
/** @impl */ function setBy<A>(): By<Set<A>, Order<A>> { return { by: (c, o) => new Set([...c].sort((a, b) => o.compare(a, b))) }; }
/** @impl */ function setOrder<A>(): Ordered<Set<A>, Order<A>> { return { order: () => ({ compare: () => 0 }) }; }
function put<C, A>(c: C, a: A, S: Sink<C, A> = implicit()): void { S.add(c, a); }
function putAll<C, A>(c: C, as: A[], S: Sink<C, A> = implicit()): void { as.forEach((a) => S.add(c, a)); }
function each<C, A>(c: C, f: (a: A) => void, S: Sink<C, A> = implicit()): void { void S; }
function getOr<M, K, V>(m: M, k: K, other: V, G: Get<M, K, V> = implicit()): V { return G.get(m, k) ?? other; }
function sorted<C, O>(c: C, o: O, B: By<C, O> = implicit()): C { return B.by(c, o); }
function orderOf<C, O>(c: C, O: Ordered<C, O> = implicit()): O { return O.order(c); }
class Animal { name = "a" }
class Dog extends Animal { bark = 1 }
const set = new Set<number>(), dogs = new Set<Dog>(), map = new Map([["a", 1]]);
declare function log(a: string): void;
declare function log(a: number): void;
declare function same<T>(a: T): T;
declare function show(a: string): void;
declare function show(a: number | null): void;
declare function show(a: Animal): void;
function look<M, K, V>(m: M, k: K, other: V, f: (v: V) => void, G: Get<M, K, V> = implicit()): void { void G; }
function addOr<C, A>(c: C, a: A, f: (a: A) => void, S: Sink<C, A> = implicit()): void { void S; }
/** @impl */ function listSink<A>(): Sink<A[], A> { return { add: (c, a) => void c.push(a) }; }
function push<T>(c: T[], a: T, S: Sink<T[], T> = implicit()): void { S.add(c, a); }
function pushAny<T, A>(c: T[], a: A, S: Sink<T[], A> = implicit()): void { S.add(c, a); }
function both<C, A>(c: C, d: C, a: A, S: Sink<C, A> = implicit()): void { S.add(c, a); S.add(d, a); }
function putFrom<C, A>(c: C, as: Iterable<A>, S: Sink<C, A> = implicit()): void { for (const a of as) S.add(c, a); }
function putMany<C, A>(c: C, a: A | readonly A[], S: Sink<C, A> = implicit()): void { void [c, a, S]; }
function putPart<C, A>(c: C, a: Partial<A>, S: Sink<C, A> = implicit()): void { void [c, a, S]; }
type Shape = { kind: "a"; x: number } | { kind: "b"; y: number };
declare const shapes: Set<Shape>, rows: Set<{ a: number }>, maybe: Set<string | undefined>;
declare function lengthOf(a: { length: number } | undefined): void;
type Handler<Args extends unknown[]> = (...args: Args) => void;
declare const onNumber: Handler<[number]>, onText: Handler<[string]>;
/** @typeclass */ interface Holds<C, O> { holds(c: C, o: O): void }
/** @impl */ function setRecord<A>(): Holds<Set<A>, Record<string, A>> { return { holds: () => {} }; }
/** @impl */ function listBox<A>(): Holds<A[], { value: A }> { return { holds: () => {} }; }
/** @impl */ function mapHandler<K, V>(): Holds<Map<K, V>, Handler<[K, V]>> { return { holds: () => {} }; }
function hold<C, O>(c: C, o: O, H: Holds<C, O> = implicit()): void { H.holds(c, o); }
declare const byText: Order<string>, byNumber: Order<number>;
export const used = [put, putAll, each, getOr, sorted, orderOf, hold, look, addOr, push, pushAny, both, putFrom, putMany, putPart, setSink, mapGet, setBy, setOrder, dogs];
export const instances = [setRecord, listBox, mapHandler, listSink];
`;
  it.each([
    [`put(set, "text");`, "`string` where `setSink()` has `number`"],
    [`putAll(set, ["text"]);`, "`string` where `setSink()` has `number`"],
    ["each(set, (a: string) => {});", "`string` where `setSink()` has `number`"],
    ["each(set, onText);", "`string` where `setSink()` has `number`"],
    [
      `hold(map, (k: number) => {});`,
      "`(k: number) => void` where `mapHandler()` has `Handler<[K, V]>`",
    ],
    [`getOr(map, "a", "x");`, "`string` where `mapGet()` has `number`"],
    ["getOr(map, 7, 1);", "`number` where `mapGet()` has `string`"],
    ["sorted(set, byText);", "`Order<string>` where `setBy()` has `Order<A>`"],
    [`pushAny([1], "text");`, "`string` where `listSink()` has `number`"],
    [`putFrom(set, ["text"]);`, "`string` where `setSink()` has `number`"],
    [`putMany(set, "text");`, "`string` where `setSink()` has `number`"],
    [`putMany(set, ["text"]);`, "`string` where `setSink()` has `number`"],
    [`put(set, ...(["text"] as [string]));`, "`string` where `setSink()` has `number`"],
  ])("is an error: %s", (code, message) => {
    const errors = errorsOf(SINKS + code);
    expect(errors, errors.join("\n")).toHaveLength(1);
    expect(errors[0]).toContain(`[TS9014] This call has ${message}`);
  });
  // With `setSink<number>()` in the call, TypeScript takes these too.
  it.each([
    "put(set, 1); putAll(set, []); each(set, (a: string | number) => {}); sorted(set, byNumber);",
    `getOr(map, "a", null); getOr(map, "a", undefined);`,
    // Functions whose types only TypeScript can compare.
    "each(set, log); each(set, (...xs: number[]) => {}); each(set, same);",
    "each(set, (...xs: (string | number)[]) => {}); each(set, onNumber);",
    `look(map, "a", null, same);`,
    "addOr(dogs, new Animal(), same); addOr(dogs, new Animal(), show);",
    "hold(map, (k: string, v: number) => {}); hold(map, (...all: (string | number)[]) => {});",
    "hold(set, { toString: () => 'a' } as { toString(): string });",
    "hold([1 as number | undefined], {} as { value: unknown });",
    "put(dogs, new Animal());",
    "const order: Order<number> = orderOf(set); order;",
    "const any: unknown = orderOf(set); any;",
    `put(shapes, { kind: "a", x: 1 }); putAll(shapes, [{ kind: "b", y: 1 }]);`,
    `getOr<Map<string, number>, string, number | string>(map, "a", "x");`,
    "each(maybe, lengthOf); each(maybe, (a: {} | undefined) => {});",
    "putFrom(set, new Set([1])); putMany(set, [1, 2]); putPart(rows, {}); push([1], 2);",
  ])("isn't one: %s", (code) => {
    expect(errorsOf(SINKS + code)).toEqual([]);
  });

  // The first round doesn't have the type of `out(box)` yet.
  describe("and an argument gets its type from another call", () => {
    const BOX = `${SINKS}
class Box<A> { constructor(readonly value: A) {} }
/** @typeclass */ interface Out<C, A> { out(c: C): A }
/** @impl */ function boxOut<A>(): Out<Box<A>, A> { return { out: (c) => c.value }; }
/** @impl */ function listOut<A>(): Out<A[], A> { return { out: (c) => c[0] }; }
function out<C, A>(c: C, O: Out<C, A> = implicit()): A { return O.out(c); }
function headOf<T, R>(c: T[], O: Out<T[], R> = implicit()): R { return O.out(c); }
function keyed<K, V>(m: Map<K, V>, k: K, other: V, G: Get<Map<K, V>, K, V> = implicit()): V { return G.get(m, k) ?? other; }
/** @extension */ function twice(n: number): number { return n * 2; }
/** @impl */ function boxAll<A>(): Ordered<Box<A>, A[]> { return { order: (c) => [c.value] }; }
/** @extension */ function opened<C, O>(c: C, O: Ordered<C, O> = implicit()): O { return O.order(c); }
const box = new Box(1), one = out(box), two = out(new Box(one));
export const more = [boxOut, listOut, boxAll, twice, opened, one, two, keyed, out, headOf];
`;
    it.each([
      "const a: number = headOf([out(box)]); a; push([out(box)], 1); pushAny([out(box)], 1);",
      "headOf([(1).twice()]).toFixed(); headOf([two]).toFixed();",
      "out([{ one, two }]).two.toFixed();",
      "const a: number = keyed(new Map([[one, two]]), 1, out(box)); a;",
      "put(new Set([two]), one);",
      "const a: number[][][] = new Box(new Box(new Box(1).opened()).opened()).opened(); a;",
      "const a: number[][][] = opened(new Box(opened(new Box(opened(new Box(1)))))); a;",
      `const a = new Box(1).opened(), b = new Box(a).opened(), c = new Box(b).opened(), d = new Box(c).opened();
const e: number[][][][][] = new Box(d).opened(); e;`,
    ])("isn't one: %s", (code) => {
      expect(errorsOf(BOX + code)).toEqual([]);
    });
    it.each([
      ["const a: string = headOf([(1).twice()]); a;", "is not assignable to type 'string'"],
      ["headOf([(1).twice()]).nope;", "Property 'nope' does not exist on type 'number'"],
      [`pushAny([out(box)], "text");`, "`string` where `listSink()` has `number`"],
      [`pushAny([(1).twice()], "text");`, "`string` where `listSink()` has `number`"],
      [`put(new Set([two]), "text");`, "`string` where `setSink()` has `number`"],
      [`keyed(new Map([[one, two]]), 1, "text");`, "'string' is not assignable to parameter"],
    ])("is an error: %s", (code, message) => {
      const errors = errorsOf(BOX + code);
      expect(errors, errors.join("\n")).toHaveLength(1);
      expect(errors[0]).toContain(message);
    });
  });

  // What a call asks for is what TypeScript says of it without the instance.
  describe("and more than one argument says something of its type", () => {
    const PICKS = `${SINKS}
/** @typeclass */ interface First<C, R> { first(c: C): R }
/** @impl */ function arrFirst<A>(): First<A[], A> { return { first: (c) => c[0] }; }
/** @impl */ function roSink<A>(): Sink<readonly A[], A> { return { add: () => {} }; }
function pick<T, R>(c: T[], x: T, F: First<T[], R> = implicit()): R { return F.first([x, ...c]); }
function firstTwo<T, R>(c: T[], d: T[], F: First<T[], R> = implicit()): R { return F.first([...d, ...c]); }
function first<C, R>(c: C, F: First<C, R> = implicit()): R { return F.first(c); }
function headOf<T, R>(c: T[], F: First<T[], R> = implicit()): R { return F.first(c); }
function pickMap<T, R, O>(c: T[], x: T, f: (r: R) => O, F: First<T[], R> = implicit()): O { return f(F.first([x, ...c])); }
function pickBy<T, R>(c: T[], x: T, o: { by(r: R): unknown }, F: First<T[], R> = implicit()): R { return F.first([x, ...c]); }
function pushR<T, A>(c: readonly T[], a: A, S: Sink<readonly T[], A> = implicit()): void { S.add(c, a); }
/** @impl */ function roFirst<A>(): First<readonly A[], A> { return { first: (c) => c[0] }; }
function mapR<T, A, B>(c: readonly T[], f: (a: A) => B, F: First<readonly T[], A> = implicit()): B { return f(F.first(c)); }
function pickR<T, R>(c: T[], x: T, F: First<readonly T[], R> = implicit()): R { return F.first([x, ...c]); }
class Held<A> { constructor(readonly v: A) {} }
/** @impl */ const ofNumber: First<Held<{ v: number }>, "number"> = { first: () => "number" };
/** @impl */ function ofAny<A>(): First<Held<A>, "any"> { return { first: () => "any" }; }
class My<T> extends Array<T> { z = 1 }
declare const wide: string | number, animal: Animal, dog: Dog, pair: [Set<number>, string];
export const usedToo = [arrFirst, roSink, pick, pickMap, pickBy, firstTwo, first, headOf, pushR, My, wide, animal, dog, pair];
export const usedAlso = [roFirst, mapR, pickR, ofNumber, ofAny];
`;
    it.each([
      ["const n: number = pick([1], null); n;", "Type 'number | null' is not assignable"],
      ["const n: number = pick([1], wide); n;", "Type 'string | number' is not assignable"],
      ["const n: number = firstTwo([1], [null]); n;", "Type 'number | null' is not assignable"],
      ["const n: null = firstTwo([null], [1]); n;", "Type 'number | null' is not assignable"],
      ["pick([dog], animal).bark;", "Property 'bark' does not exist on type 'Animal'"],
      [`pushR([1], "t");`, "`string` where `roSink()` has `number`"],
      [
        `push([1, "t"] as [number, string], true);`,
        "'boolean' is not assignable to parameter of type 'string | number'",
      ],
      [`push(new My<number>(), "t");`, "'string' is not assignable to parameter of type 'number'"],
      ["put(...pair);", "No instance found for `Sink<Set<number>, string>`"],
    ])("is an error: %s", (code, message) => {
      const errors = errorsOf(PICKS + code);
      expect(errors, errors.join("\n")).toHaveLength(1);
      expect(errors[0]).toContain(message);
    });
    it.each([
      "firstTwo([null], [1])?.toFixed();",
      "pick([1], 2).toFixed(); pick([animal], dog).name;",
      "const r: { a: number } = first([{ a: 1, b: 2 }]); r;",
      "const r: { a: number } = headOf([{ a: 1, b: 2 }]); r;",
      "const r: { a: number } | string = first([{ a: 1, b: 2 }]); r;",
      // What a callback is given is from the instance.
      "const xs: number[] = [1]; mapR(xs, (a) => a.toFixed()).length; mapR([[1]], ([a]) => a.toFixed()).length;",
      "mapR([[1]], (a) => pick(a, a[0])).toFixed(); mapR([[[1]]], (a) => mapR(a, (b) => pick(b, first(b)))).toFixed();",
      "pickMap([1], 2, (r) => r.toFixed()).length; pickMap([1], 2, (r) => ({ r })).r.toFixed();",
      "pickMap([1], 2, (r) => [r].map((n) => n.toFixed()))[0].length;",
      "pickBy([1], 2, { by: (r) => r.toFixed() }).toFixed(); pickBy([1], 2, { by(r) { return r.toFixed(); } });",
      // The instance of one call decides what another is given.
      "pick(first(pickR([[[1]]], [[1]])), pickR(first([[1]]), first([1]))).toFixed();",
      "const a = pick([1], 2), b = pick([a], a), c = pick([b], a), d = pick([c], b), e = pick([d], c); pick([d], e).toFixed();",
      "pick([first([1])], first([first([[1]])[0]])).toFixed(); pick([1], pick([1], pick([1], pick([1], 1)))).toFixed();",
      "const cfg = { v: first([1]) }; interface Row { v: typeof cfg.v } declare const held: Held<Row>; const r: 'number' = first(held); r;",
      "const cfg = { v: first([1]) }; type Row = typeof cfg; const make = (): Held<Row> => new Held(cfg); const r: 'number' = first(make()); r;",
      "class Row { v = first([1]) } const r: 'number' = first(new Held({ v: new Row().v })); r;",
      "function row() { return { v: first([1]) }; } const r: 'number' = first(new Held(row())); r;",
      "const o = first([{ pick, first }]); o.pick([1], 2).toFixed(); pick([o.first([1])], 1).toFixed();",
      "let late; late = first([1]); pick([late], late).toFixed(); late = pick([late], late); late.toFixed(); const all = []; all.push(first([1])); pick(all, 1).toFixed();",
      // A union is narrowed to what is assigned.
      "const got = first([1]); const a: string | number = got; pick([a], 2).toFixed(); let b: string | number | undefined; b = got; pick([b], 2).toFixed();",
      "const got = first([1]); const o: { v: string | number } = { v: 1 }; o.v = got; pick([o.v], 2).toFixed(); o['v'] = first([o.v]); pick([o['v']], 2).toFixed();",
      "const got = first([1]); let f = 'a' as string | number; f = got; pick([f], 2).toFixed(); let d; [d] = [got]; pick([d], 2).toFixed();",
      "let e; for (e of [first([1])]) pick([e], 2).toFixed(); { var x; } x = first([1]); pick([x], 2).toFixed(); let y; y ??= first([1]); pick([y], 2).toFixed();",
      "class Made { it; constructor() { this.it = first([1]); } } pick([new Made().it], 2).toFixed();",
      "const back = (n: number): number => pick([n], first([forth(n)])), forth = (n: number) => n > 3 ? first([n]) : back(n + 1); back(1).toFixed();",
      "for (const v of [first([1])]) { const { w } = { w: { v } }; const r: 'number' = first(new Held(w)); r; }",
      "const got = first([1]); pickMap([got], got, (r) => r.toFixed() + got.toFixed()).length;",
      "const box = { got: first([1]) }; class Has { it = box.got; two() { return pick([this.it], box.got).toFixed(); } } new Has();",
      "const got = first([1]); interface Row extends Array<typeof got> {} declare const row: Row; pick(row, 2).toFixed(); headOf(row).toFixed();",
    ])("isn't one: %s", (code) => {
      expect(errorsOf(PICKS + code)).toEqual([]);
    });
  });

  it("is TypeScript's own error where it has one", () => {
    for (const [code, message] of [
      [
        `both(set, new Set(["a"]), 1);`,
        "'Set<string>' is not assignable to parameter of type 'Set<number>'",
      ],
      ["const order: number = orderOf(set); order;", "is not assignable to type 'number'"],
      ["const order: Order<string> = orderOf(set); order;", "to type 'Order<string>'"],
      [`push([1], "text");`, "Argument of type 'string'"],
      [`putPart(rows, { a: "text" });`, "'string' is not assignable to type 'number'"],
    ]) {
      const errors = errorsOf(SINKS + code);
      expect(errors, errors.join("\n")).toHaveLength(1);
      expect(errors[0]).toContain(message);
    }
  });
});

// Only files that can have such a call are asked for one (deciding-files.ts).
describe("the function comes from another file", () => {
  it.each<[string, Record<string, string>, string]>([
    [
      "in an object that a third one exports under another name",
      {
        "ops.ts": `import { nodeList } from "./gl.js"; export const ops = { list: nodeList };`,
        "tools.ts": `export { ops as tools } from "./ops.js";`,
      },
      `import { tools } from "./tools.js"; export const out: number[] = tools.list(links);`,
    ],
    [
      "as what a call gives, and only its type is imported there",
      {
        "tools.ts": `export function toolsOf(): { list: typeof import("./gl.js").nodeList } { return null!; }`,
      },
      `import { toolsOf } from "./tools.js"; export const out: number[] = toolsOf().list(links);`,
    ],
    [
      "as a global",
      {
        "global.ts": `import type { nodeList } from "./gl.js"; declare global { var listOf: typeof nodeList }`,
      },
      `export const out: number[] = listOf(links);`,
    ],
    [
      "where implicit() has another name",
      {
        "sugar.ts": `export { implicit as auto } from "typesugar";`,
        "own.ts": `import { auto } from "./sugar.js";
/** @typeclass */ export interface Held<C, A> { held(c: C): A }
export function heldIn<C, A>(c: C, H: Held<C, A> = auto()): A { return H.held(c); }`,
      },
      `import { type Held, heldIn } from "./own.js";
/** @impl */ const heldSync: Held<Sync, string[]> = { held: (c) => c.rows };
export const out: string[] = heldIn(new Sync()); void heldSync;`,
    ],
  ])("%s", (_, others, main) => {
    expect(errorsOf(main, others)).toEqual([]);
  });
});

it("the import that a call gets offers no method to the others", () => {
  const errors = errorsOf("export const out = [nodeList(links), links.nodes()];");
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("Property 'nodes' does not exist on type 'Links'");
});

describe.skipIf(!hasBuild)("a project where", () => {
  const project = cliProjects();
  const checked = (name: string, texts: Record<string, string>, options: object) =>
    project(name, { "gl.ts": GL, "links.ts": LINKS, ...texts }, { options }).cli("check");

  it("JavaScript is checked", async () => {
    const js = `import { entries } from "./gl.js";
export const out = entries(new Map([["a", 1]]))[0][1].toFixed();
`;
    const { output, failed } = await checked("js", { "main.js": js }, { checkJs: true });
    expect(failed, output).toBe(false);
  });

  it("a call has another instance in the last round, and the first one's import is gone", async () => {
    const runs = `import type { Runs } from "./gl.js";
export interface Shape { size: number }
export class Round implements Shape { size = 1; r = 1 }
export class Node1 { round = new Round() }
export function pick<N>(n: N): N extends Round ? Round : Shape { return n as never; }
/** @impl */ export const nodeRuns: Runs<Node1, Round> = { run: (n) => n.round };
/** @impl */ export function shapeRuns<S extends Shape>(): Runs<S, number> { return { run: () => 1 }; }
/** @impl */ export const roundRuns: Runs<Round, number> = { run: () => 42 };
`;
    const main = `import { runOn } from "./gl.js";
import { Node1, pick } from "./runs.js";
const picked = pick(runOn(new Node1()));
export const out: number = runOn(picked);
`;
    const { output, failed } = await checked(
      "rounds",
      { "runs.ts": runs, "main.ts": main },
      { noUnusedLocals: true }
    );
    expect(failed, output).toBe(false);
  });

  // The guide says so: `setSink<Hidden>()` can't be written there, and JavaScript has no types to write.
  it("a call whose instance can't be given its types takes what TypeScript takes", async () => {
    const sink = `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface Sink<C, A> { add(c: C, a: A): void }
/** @impl */ export function setSink<A>(): Sink<Set<A>, A> { return { add: (c, a) => void c.add(a) }; }
export function put<C, A>(c: C, a: A, S: Implicit<Sink<C, A>> = implicit()): void { S.add(c, a); }
class Hidden { secret = 1 }
export const hidden = new Set([new Hidden()]);
`;
    const main = `import { hidden, put } from "./sink.js";
put(hidden, [...hidden][0]);
put(hidden, "text");
`;
    const js = `import { put } from "./sink.js"; put(new Set([1]), 2); put(new Set([1]), "text");`;
    const { output, failed } = await checked(
      "unnamed",
      { "sink.ts": sink, "main.ts": main, "script.js": js },
      { checkJs: true }
    );
    expect(failed, output).toBe(false);
  });

  it("the function may be undefined", async () => {
    const main = `import { nodeList } from "./gl.js";
import type { Links } from "./links.js";
export const f = (o: { cb?: typeof nodeList }, links: Links) => o.cb?.(links)[0]?.toFixed();
`;
    const { output, failed } = await checked("optional", { "main.ts": main }, {});
    expect(failed, output).toBe(false);
  });

  it("an argument is wrong: one error, TypeScript's or typesugar's", async () => {
    const main = `import { implicit } from "typesugar";
import { has } from "./gl.js";
import type { Links } from "./links.js";
/** @typeclass */ interface Config<C, R> { fallback?: R; go(c: C): void }
/** @impl */ const linksConfig: Config<Links, number> = { fallback: 1, go() {} };
function config<C, R>(c: C, r: R, C: Config<C, R> = implicit()): R { C.go(c); return r; }
export const f = (links: Links) => [
  has(links, { a: 1 }),
  config(links, "x"),
  linksConfig,
];
`;
    const { output } = await checked(
      "exact",
      { "main.ts": main },
      { exactOptionalPropertyTypes: true }
    );
    expect(output.match(/error TS\d+/g)).toEqual(["error TS2345", "error TS9014"]);
  });
});

describe("an argument of another type than the instance has", () => {
  const wrong: Record<string, readonly [main: string, said: string]> = {
    "a value": [`export const out = has(links, "one");`, "string"],
    "a value, with the instance's type annotated": [
      `export const out: boolean = has(links, new Date());`,
      "Date",
    ],
    "what a callback takes": ["export const out = total(links, (e: Date) => +e);", "Date"],
  };
  for (const [name, [main, said]] of Object.entries(wrong)) {
    it(`${name}: one error, about the argument`, () => {
      const errors = errorsOf(main);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`This call has \`${said}\` where \`linksGraph\` has`);
    });
  }

  it("is no error where TypeScript takes both", () => {
    const main = `
class Animal { name = "a" }
class Dog extends Animal { bark = 1 }
class Zoo { constructor(readonly all: Animal[]) {} }
/** @impl */ const zooRuns: Runs<Zoo, Animal> = { run: (z) => z.all[0] };
function runOr<C, R>(c: C, other: R, R: Runs<C, R> = implicit()): R { return R.run(c) ?? other; }
const animal: Animal = runOr(new Zoo([]), new Dog());
export const out = animal.name;`;
    expect(outOf(main)).toBe("a");
  });
});

describe("the only instance is used, whatever the call says of its other types", () => {
  it("TypeScript reports a result of another type", () => {
    const errors = errorsOf(`export const out: string[] = runOn(new Async());`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Promise<string[]>");
  });
  it("a default isn't what the call says", () => {
    const main = `
class Old { at = 0 }
/** @impl */ const oldRuns: Runs<Old, Date> = { run: (o) => new Date(o.at) };
function runTo<C, R = string>(c: C, R: Runs<C, R> = implicit()): R { return R.run(c); }
export const out: number = runTo(new Old()).getTime();`;
    expect(outOf(main)).toBe(0);
  });
});

describe("a lone instance for the first type goes in, and TypeScript says whether it fits", () => {
  const BOX = `class Box<A> { constructor(readonly value: A) {} }
type Listed<A, Name> = A[];
interface Fill<T, R> { fill(t: T): Partial<R> }
/** @impl */ function listed<A>(): Runs<Box<A>, Listed<A, "a">> { return { run: (b) => [b.value] }; }
/** @impl */ function filled<A>(): Fill<Box<A>, A> { return { fill: (b) => b.value as Partial<A> }; }
function runOr<C, R>(c: C, other: R, R: Runs<C, R> = implicit()): R { return R.run(c) ?? other; }
function fill<T, R>(t: T, full: R, F: Fill<T, R> = implicit()): Partial<R> { return { ...full, ...F.fill(t) }; }
function readonlyOf(b: Box<number>, R: Runs<Box<number>, readonly number[]> = implicit()) { return R.run(b); }
const box = new Box(1);
`;
  const USES = `const named = new Box<{ name: string }>({ name: "a" });
const full = { name: "b", age: 1 };
export const all = [readonlyOf, fill, runOr, named];
`;
  it.each([
    ["a null argument", "runOr(box, null)", [1]],
    ["an alias that ignores a parameter", 'runOn<Box<number>, Listed<number, "b">>(box)', [1]],
    ["a typeclass that gives a Partial", "fill(named, full)", { name: "a", age: 1 }],
    ["a wider type argument", "runOn<Box<number>, readonly number[]>(box)", [1]],
    ["a wider type in the parameter", "readonlyOf(box)", [1]],
  ])("%s", (_, call, out) => {
    expect(outOf(`${BOX}${USES}export const out = ${call};`)).toEqual(out);
  });
  it("a type argument that it isn't for", () => {
    const errors = errorsOf(`${BOX}export const out = runOn<Box<number>, Date>(box);`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('This call has `Date` where `listed()` has `Listed<A, "a">`');
  });
  /** What is said of `calls`, with an instance in each of two files that main.ts imports for something else. */
  const both = (...calls: string[]) => {
    const of = (
      name: string,
      result: string,
      value: string
    ) => `import type { Runs } from "./gl.js";
import type { Old } from "./old.js";
export const ${name}Name = "${name}";
/** @impl */
export const ${name}Runs: Runs<Old, ${result}> = { run: (o) => ${value} };
`;
    return errorsOf(
      `import { Old } from "./old.js";
import { textName } from "./text.js";
import { dateName } from "./date.js";
export const names = [textName, dateName];
${calls.map((call, i) => `export const out${i} = ${call};`).join("\n")}`,
      {
        "old.ts": "export class Old { at = 0 }",
        "text.ts": of("text", "string", '"" + o.at'),
        "date.ts": of("date", "Date", "new Date(o.at)"),
      }
    );
  };
  const TEXT = `${BOX}/** @impl */ function text<A>(): Runs<Box<A>, string> { return { run: () => "wrong" }; }
export const used = [runOr, readonlyOf];
`;
  it.each([
    'runOn<Box<number>, Listed<number, "b">>(box)',
    "runOn<Box<number>, readonly number[]>(box)",
  ])("never the wrong one of two: %s", (call) => {
    expect(outOf(`${TEXT}export const out = ${call};`)).toEqual([1]);
  });
  it("a null argument doesn't choose between two", () => {
    expect(errorsOf(`${TEXT}export const out = runOr(box, null);`).join()).toContain("TS9052");
  });
  it("two that fit as well as each other are an error, also with the types written", () => {
    const errors = both("runOn<Old, string | Date>(new Old())");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9052");
  });
  it("the import that typesugar writes for one call doesn't bring an instance nearer for another", () => {
    const errors = both("runOn<Old, Date>(new Old())", "runOn(new Old())");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("TS9052");
  });
});

describe("a type with a default that is worked out", () => {
  const SCHEMA = `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface Schema<S, A> { parse(schema: S, data: unknown): A }
export interface Standard<A> { readonly "~types"?: { readonly output: A }; validate(data: unknown): A }
export type Output<S> = S extends Standard<infer A> ? A : S extends (data: unknown) => data is infer A ? A : unknown;
/** @impl */ export function standard<S extends Standard<unknown>>(): Schema<S, Output<S>> { return { parse: (s, d) => s.validate(d) as Output<S> }; }
/** @impl */ export function guard<S extends (data: unknown) => data is unknown>(): Schema<S, Output<S>> { return { parse: (s, d) => { if (s(d)) return d as Output<S>; throw d; } }; }
export function parse<S, A = Output<S>>(schema: S, data: unknown, how: Implicit<Schema<S, A>> = implicit()): NoInfer<A> { return how.parse(schema, data); }
`;
  const USE = `import { type Output, parse, type Schema, type Standard } from "./schema.js";
class OneOf<A> { constructor(readonly all: readonly A[]) {} }
/** @impl */ function oneOf<A>(): Schema<OneOf<A>, A> { return { parse: (s, d) => { for (const a of s.all) if (a === d) return a; throw d; } }; }
const size = new OneOf(["s", "m"] as const);
const text: Standard<string> = { validate: (d) => "" + d };
const isNumber = (d: unknown): d is number => typeof d === "number";
`;
  const read = (main: string) => transformAll({ "schema.ts": SCHEMA, "main.ts": USE + main });
  it("is what the instance says, also where the default is unknown", () => {
    const t = read(`const one = parse(size, "s");
const exact: "s" | "m" = one;
const wide: string = parse(size, "m");
export const out = [exact, wide, parse(text, 1).length, parse(isNumber, 2).toFixed(1), parse(size, "m").toUpperCase()];`);
    expect(transformErrors(t)).toEqual({});
    expect(typecheck(t.code)).toEqual([]);
    expect(run(t.code, "main.ts").out).toEqual(["s", "m", 1, "2.0", "M"]);
  });
  it("isn't another type than that", () => {
    const { code } = read(`export const out: "l" = parse(size, "s");`);
    expect(typecheck(code).join()).toContain(`'"s" | "m"' is not assignable to type '"l"'`);
  });
});

describe("a copy of a function, made for one type", () => {
  it("has the instances of the calls in it", () => {
    const main = `
/** @typeclass */ interface Sized<A> { size(a: A): number }
/** @typeclass */ interface Item<C, A> { item(c: C): A }
class Dog { legs = 4 }
class Box<A> { constructor(readonly held: A) {} }
/** @impl */ const sizedDog: Sized<Dog> = { size: (d) => d.legs };
/** @impl */ function boxItem<T>(S: Sized<T>): Item<Box<T>, T> { return { item: (b) => (S.size(b.held), b.held) }; }
function sizeIn<C, A>(c: C, I: Item<C, A> = implicit(), S: Sized<A> = implicit()): number { return S.size(I.item(c)); }
const box = new Box(new Dog());
function withGeneric<K>(a: K, S: Sized<K> = implicit()): number { return S.size(a) + sizeIn(box); }
export const out = withGeneric(new Dog());`;
    expect(outOf(main)).toBe(8);
  });
});

describe("the order in which the calls get their instances doesn't matter", () => {
  it("a better match that only a later round can see", () => {
    const main = `
interface Shape { size: number }
class Round implements Shape { size = 1; r = 1 }
class Node1 { constructor(readonly round: Round) {} }
/** @impl */ function shapeRuns<S extends Shape>(): Runs<S, string> { return { run: () => "shape" }; }
/** @impl */ const roundRuns: Runs<Round, number> = { run: () => 42 };
/** @impl */ const nodeRuns: Runs<Node1, Round> = { run: (n) => n.round };
function pick<N>(n: N): N extends Round ? Round : Shape { return n as never; }
const picked = pick(runOn(new Node1(new Round())));
export const out: number = runOn(picked);`;
    expect(outOf(main)).toBe(42);
  });

  describe("where one that is asked for too early gets the instance for any type", () => {
    const KINDS = `
class Box<A> { constructor(readonly v: A) {} }
/** @typeclass */ interface Kind<A, R> { kind(a: A): R }
/** @impl */ const kindNum: Kind<Box<number>, "num"> = { kind: () => "num" };
/** @impl */ function kindAny<A>(): Kind<Box<A>, "any"> { return { kind: () => "any" }; }
function kind<A, R>(a: A, K: Kind<A, R> = implicit()): R { return K.kind(a); }
/** @typeclass */ interface First<C, R> { first(c: C): R }
/** @impl */ function arrFirst<A>(): First<A[], A> { return { first: (c) => c[0]! }; }
function first<C, R>(c: C, F: First<C, R> = implicit()): R { return F.first(c); }
function mapKind<T, A, R>(xs: T[], f: (t: T) => A, K: Kind<A, R> = implicit()): R { return K.kind(f(xs[0]!)); }
function mapFirst<T, C, R>(xs: T[], f: (t: T) => C, F: First<C, R> = implicit()): R { return F.first(f(xs[0]!)); }
function viaFirst<C, N, A, R>(c: C, f: (n: N) => A, F: First<C, N> = implicit(), K: Kind<A, R> = implicit()): R { return K.kind(f(F.first(c))); }
function pipe<A, B, C>(a: A, f: (a: A) => B, g: (b: B) => C): C { return g(f(a)); }
function using<A, B>(o: { value: A; on: (a: A) => B }): B { return o.on(o.value); }
class Kinds { kind<A, R>(a: A, K: Kind<A, R> = implicit()): R { return K.kind(a); } }
/** @typeclass */ interface Next<A, R> { next(a: A): R }
/** @impl */ const nextNum: Next<Box<number>, number> = { next: (b) => b.v + 1 };
/** @impl */ const nextSum: Next<Box<{ a: number; b: number; c: number; d: number; e: number }>, "num"> = { next: () => "num" };
/** @impl */ function nextAny<A>(): Next<Box<A>, string> { return { next: () => "any" }; }
function next<A, R>(ctx: unknown, a: A, N: Next<A, R> = implicit()): R { return N.next(a); }
function nextIn<A, R>(o: { ctx: unknown; a: A }, N: Next<A, R> = implicit()): R { return N.next(o.a); }
/** @extension */ function nextOf<A, R>(a: A, N: Next<A, R> = implicit()): R { return N.next(a); }
const box = <A>(a: A) => ({ ctx, a: new Box(a) });
function kindOf<A, R>(ctx: unknown, a: A[], f: (r: R) => void, K: Kind<Box<A>, R> = implicit()): R { return K.kind(new Box(a[0]!)); }
/** @impl */ const kindOfNum: Kind<Box<"num">, "num"> = { kind: () => "num" };
/** @typeclass */ interface One<A, R> { one(a: A): R }
/** @impl */ const oneNum: One<Box<1>, "num"> = { one: () => "num" };
/** @impl */ const oneFunction: One<Box<() => number>, "num"> = { one: () => "num" };
/** @impl */ function oneAny<A>(): One<Box<A>, "any"> { return { one: () => "any" }; }
function kindOne<A, R>(a: A, K: One<A, R> = implicit()): R { return K.one(a); }
const bx = <A>(a: A) => new Box(a);
function byId<T extends { id: number }>(x: T): T { return x; }
const hasId = (x: unknown): x is { id: number } => !!x;
function withFirst<C, A, B>(c: C, f: (a: A) => B, F: First<C, A> = implicit()): B { return f(F.first(c)); }
function kindBy<T, A, R>(t: T, f: (t: T) => A, K: Kind<A, R> = implicit()): R { return K.kind(f(t)); }
type Make<T, A> = (t: T) => A;
function kindMade<T, A, R>(t: T, f: Make<T, A>, K: Kind<A, R> = implicit()): R { return K.kind(f(t)); }
function kindIn<T, A, R>(t: T, o: { make(t: T): A }, K: Kind<A, R> = implicit()): R { return K.kind(o.make(t)); }
function kindBoxed<T, A = Box<T>, R = unknown>(t: T, K: Kind<A, R> = implicit()): R { return K.kind(new Box(t) as never); }
declare const ctx: any;
const nums: number[] = [1];
export const used = [kindNum, kindAny, arrFirst, nextNum, nextSum, nextAny, kindOfNum, oneNum, oneFunction, oneAny];
`;
    it.each([
      // What the callback of a call returns decides its instance, and rests on another call.
      "mapKind(nums, (x) => new Box(first([x])))",
      "[nums].map((xs) => mapKind(xs, (x) => new Box(first([x]))))[0]!",
      "mapKind(nums, (x) => new Box(mapFirst([x], (y) => [y])))",
      "mapKind([mapFirst(nums, (x) => [first([x])])], (x) => new Box(x))",
      // Or on an instance of the call itself.
      "viaFirst(nums, (n) => new Box(n))",
      "viaFirst(nums, (n) => new Box(first([n])))",
      // What another function gives its callback.
      "pipe(nums, (x) => first(x), (y) => kind(new Box(y)))",
      "using({ value: first(nums), on: (y) => kind(new Box(y)) })",
      // A class or object whose methods rest on each other.
      "new Tree().kind(); class Tree { kids: Tree[] = []; v = 1; head() { return first(this.kids); } kind() { return kind(new Box(this.head().v)); } }",
      "app.kind(); const app = { items: nums, kind: () => kind(new Box(head)) }; const head = first(app.items);",
      "new Own().kind(); class Own { #v = first(nums); kind() { return kind(new Box(this.#v)); } }",
      "own.kind(); const own = { v: first(nums), kind() { const { v } = this; return kind(new Box(v)); } };",
      "guarded(1); const one = first(nums); function isOne(u: unknown): u is typeof one { return u === one; } function guarded(u: unknown) { return isOne(u) ? kind(new Box(u)) : 'num'; }",
      "assigned(); function assigned() { let x; ({ x } = { x: first(nums) }); return kind(new Box(x)); }",
      "narrowed(''); function narrowed(x: string | number) { x = first(nums); return kind(new Box(x)); }",
      // An argument that TypeScript never knows, for a type that decides nothing, and in one that does.
      "last; const got = kindOf(ctx, [1], (r) => void r); const last = kindOf(ctx, [got], (r) => void r);",
      "next(ctx, new Box({ a, b, c, d, e })); const a = next(ctx, new Box(1)), b = next(ctx, new Box(a)), c = next(ctx, new Box(b)), d = next(ctx, new Box(c)), e = next(ctx, new Box(d));",
      "nextIn(box({ a, b, c, d, e })); const a = nextIn(box(1)), b = nextIn(box(a)), c = nextIn(box(b)), d = nextIn(box(c)), e = nextIn(box(d));",
      // An argument says the type that the instance is for by another parameter.
      "kindBy(first(nums), bx)",
      "kindBy(o.v, bx); const o = { v: first(nums) };",
      "kindMade(first(nums), bx)",
      "kindIn(first(nums), { make: bx })",
      "kindBoxed(first(nums))",
      // TypeScript says something else of these where it's asked about before what is pushed.
      "pushed(); function pushed() { const xs = []; xs.push(first(nums)); return kind(new Box(xs[0]!)); }",
      "two(); function two() { const xs = []; xs.push(first(nums)); xs.push(next(ctx, new Box(xs[0]!))); return kind(new Box(xs[1]!)); }",
      "late(); function late() { let xs; xs = []; xs[0] = first(nums); xs[1] = next(ctx, new Box(xs[0]!)); return kind(new Box(xs[1]!)); }",
      ...[
        "const xs = ([]);",
        "let xs = null; xs = [];",
        "let xs = undefined; xs = [];",
        "for (let xs = [], i = 0; ; i++)",
      ].map(
        (start) =>
          `two(); function two() { ${start} { xs.push(first(nums)); xs.push(next(ctx, new Box(xs[0]!))); return kind(new Box(xs[1]!)); } }`
      ),
      "nested(); function nested() { { var xs = []; } xs.push(first(nums)); { xs.push(next(ctx, new Box(xs[0]!))); } return kind(new Box(xs[1]!)); }",
      "byHand(); function byHand() { const xs = []; xs.push(first(nums, arrFirst())); xs.push(next(ctx, new Box(xs[0]!), nextNum)); return kind(new Box(xs[1]!)); }",
      // What a call in a loop gives is in its own argument at the next turn.
      ...[
        "const xs = []; for (const n of nums) { xs.push(n); xs.push(next(ctx, new Box(xs[0]!))); } return kind(new Box(xs[1]!));",
        "const xs = []; for (const n of nums) { xs.push(n); xs.push(1 + first([next(ctx, new Box(xs[0]!))])); } return kind(new Box(xs[1]!));",
        "const xs = []; for (const n of nums) { xs.push(n); xs.push(new Box(xs[0]!).nextOf()); } return kind(new Box(xs[1]!));",
        "let x = null; for (const n of nums) x = x === null ? n : next(ctx, new Box(x)); return x === null ? 'num' : kind(new Box(x));",
        "let x; do { x = x === undefined ? 1 : next(ctx, new Box(x)); } while (x < 5); return kind(new Box(x));",
        "const xs = []\nfor (const n of nums) { xs.push(n)\nnext(ctx, new Box(xs[0]!)).toFixed()\nxs.push(next(ctx, new Box(xs[0]!))) }\nreturn kind(new Box(xs[1]!))",
        // Or something that is read from it.
        "const xs = []; for (const n of nums) { xs.push(n); xs.push(next(ctx, new Box(xs[0]!)).valueOf()); } return kind(new Box(xs[1]!));",
        "const xs = []; for (const n of nums) { xs.push(n); xs.push(new Box(next(ctx, new Box(xs[0]!))).v); } return kind(new Box(xs[1]!));",
        "class Later<A, R> { r: R; constructor(a: A, N: Next<A, R> = implicit()) { this.r = N.next(a); } } const xs = []; for (const n of nums) { xs.push(n); xs.push(new Later(new Box(xs[0]!)).r); } return kind(new Box(xs[1]!));",
        "let x; x = nums[0]!; for (const n of nums) ({ v: x } = { v: n > 1 ? n : next(ctx, new Box(x)) }); return kind(new Box(x));",
        "const xs = []; for (const n of nums) { xs.push(n); xs.push(...[next(ctx, new Box(xs[0]!))]); } return kind(new Box(xs[1]!));",
        ...[
          "idOf(NEXT).valueOf()",
          "(n > 1 ? NEXT : NEXT).valueOf()",
          "(NEXT satisfies unknown).valueOf()",
          "[NEXT][0]!.valueOf()",
          "{ v: NEXT }.v.valueOf()",
          "...(n > 1 ? [NEXT] : [NEXT])",
        ].map(
          (value) =>
            `const idOf = <T>(x: T) => x; const xs = []; for (const n of nums) { xs.push(n); xs.push(${value.replaceAll("NEXT", "next(ctx, new Box(xs[0]!))")}); } return kind(new Box(xs[1]!));`
        ),
        // While another value has a variable in it, and says the type itself.
        "const xs = []; for (const n of nums) { xs.push({ at: xs.length, n }); xs.push({ at: n, n: next(ctx, new Box(xs[0]!.n)) }); } return kind(new Box(xs[1]!.n));",
        "const xs = []; for (const n of nums) { xs.push({ at: xs.length, n }.n); xs.push(next(ctx, new Box(xs[0]!))); } return kind(new Box(xs[1]!));",
        "const xs = []; let v; for (const n of nums) { xs.push(n); v = next(ctx, new Box(xs[0]!)); xs.push(v as NonNullable<typeof v>); } return kind(new Box(xs[1]!));",
        "let x; x = nums[0]!; for (const n of nums) ({ x = next(ctx, new Box(x)) } = n > 1 ? { x: n } : {}); return kind(new Box(x));",
        "const xs = []; let v; for (const n of nums) { xs.push({ v, n }); v = next(ctx, new Box(xs[0]!.n)); } return v === undefined ? 'num' : kind(new Box(v));",
        "const xs = [], ys = []; for (const n of nums) { xs.push(Math.max(n, ys.length).valueOf()); ys.push(next(ctx, new Box(xs[0]!))); } return kind(new Box(ys[0]!));",
        "const xs = []; let v; for (const n of nums) { xs.push({ v: n }.v); xs.push(n + (v ? 1 : 0)); v = next(ctx, new Box(xs[0]!)); } return v === undefined ? 'num' : kind(new Box(v));",
        // By way of another variable.
        "const xs = [], ys = []; xs.push(nums[0]!); for (const n of nums) { if (n > 5) break; ys.push({ v: next(ctx, new Box(xs[0]!)) }); xs.push(ys[0]!.v); } return kind(new Box(xs[1]!));",
        "let a, b = []; a = nums[0]!; for (const n of nums) { b.push(next(ctx, new Box(a))); a = b[0]! + n; b = []; } return kind(new Box(a));",
        "let level = []; level.push(nums[0]!); while (level.length < 3) { const deeper = []; for (const x of level) deeper.push(x, next(ctx, new Box(x))); level = deeper; } return kind(new Box(level[1]!));",
        "let x, y; x = nums[0]!; for (const n of nums) { y = next(ctx, new Box(x)); x = y === undefined ? n : y; } return kind(new Box(x));",
        ...["next(ctx, new Box(xs[0]!))", "Number(next(ctx, new Box(xs[0]!)))"].flatMap((call) =>
          [
            "xs.push(ys[0]!);",
            "for (const y of ys) xs.push(y);",
            "xs.push(new Box(ys[0]!).v);",
          ].map(
            (use) =>
              `const xs = [], ys = []; xs.push(nums[0]!); for (const n of nums) { if (n > 5) break; ys.push(${call}); ${use} } return kind(new Box(xs[1]!));`
          )
        ),
      ].map((code) => `looped(); function looped() { ${code} }`),
      // `unknown` without `null` and `undefined` is `{}`, and `object` where its `typeof` is.
      ...[
        "const a = first(first([[1]]))!; const b = first([a])!;",
        "const a = first(first([[1]])) ?? 0; const b = first([a]) ?? 0;",
      ].map((code) => `kind(new Box(b)); ${code}`),
      "ifThere(); function ifThere() { const a = first(first([[1]])); if (!a) return 'num'; const b = first([a]); if (!b) return 'num'; return kind(new Box(b)); }",
      "ofObject(); function ofObject() { const a = first(first([[{ a: 1, b: 1, c: 1, d: 1, e: 1 }]])); if (typeof a !== 'object') return 'num'; const b = first([a]); if (typeof b !== 'object') return 'num'; return next(ctx, new Box(b)); }",
      // A string or a function that a check makes of it looks like a real type.
      "ofString(); function ofString() { const a = first(first([[1 as 1 | 's']])); if (typeof a !== 'number') return 'num'; const b = first([a]); if (typeof b !== 'number') return 'num'; return kindOne(new Box(b)); }",
      "ofFunction(); function ofFunction() { const a = first(first([[(): number => 1]])); if (typeof a !== 'function') return 'num'; const b = first([a]); if (typeof b !== 'function') return 'num'; return kindOne(new Box(b)); }",
      // So does what a function with a constraint, or a type guard, makes of it.
      "kind(new Box(b.v)); const a = first(first([[{ id: 1, v: 1 }]])); const b = first([byId(first([byId(a)]))]);",
      "guarded(first(first([[{ id: 1, v: 1 }]]))); function guarded<T>(a: T) { if (!hasId(a)) return 'num'; const b = first([a]); return kind(new Box(b.id)); }",
      // And calls that wait for each other, where one still has the wrong instance when the other is asked again.
      "kind(new Box(first(first([[byId(b)]])).v)); const a = first(first([[{ id: 1, v: 1 }]])); const b = withFirst(first([[byId(a)]]), (x) => first([x]));",
      ...[2, 8].map((count) => {
        const all = (at: number) => Array.from({ length: at }, (_, i) => `p${i}: byId(d${i})`);
        const values = Array.from({ length: count }, (_, i) => i + 1).map(
          (at) => `const d${at} = first([{ v: byId(d${at - 1}), ${all(at - 1).join(", ")} }]).v;`
        );
        return `kind(new Box(byId(d${count}).v)); const d0 = first(first([[{ id: 1, v: 1 }]])); ${values.join(" ")}`;
      }),
      // The function is what another call gives.
      "o.pick(new Box(1)); const o = { pick: first([kind]) };",
      ...[
        "const f = first([kind])!;",
        "const f = first([kind]) ?? kind;",
        "const f = first([kind]); if (!f) return 'num';",
        "const f = first([kind]); if (typeof f !== 'function') return 'num';",
      ].map((code) => `narrowed(); function narrowed() { ${code} return f(new Box(1)); }`),
      "destructured(new Box(first(nums))); const { kind: destructured } = first([{ kind }]);",
      "first([new Kinds()]).kind(new Box(first(nums)))",
      "kind(new Box(new Made(1).v)); const Made = first([class { constructor(readonly v: number) {} }]);",
    ])("%s", (code) => {
      const [call, rest = ""] = code.split(/; (.*)/s);
      expect(
        errorsOf(`${KINDS}${rest}\nexport const r_ = ${call}; export const r: "num" = r_;`)
      ).toEqual([]);
    });
    it("in a loop, where what a call gives does change what it needs", () => {
      const main = `${KINDS}
/** @impl */ const kindEither: Kind<Box<number | "num">, "either"> = { kind: () => "either" };
/** @typeclass */ interface Turn<A, R> { turn(a: A): R }
/** @impl */ function turnAny<A>(): Turn<Box<A>, "num"> { return { turn: () => "num" }; }
function turn<A, R>(a: A, T: Turn<A, R> = implicit()): R { return T.turn(a); }
function looped() { let x; for (const n of nums) x = x === undefined ? n : turn(new Box(x)); return x!; }
export { turnAny }; export const r: "either" = kind(new Box(looped())); export { kindEither };`;
      expect(errorsOf(main)).toEqual([]);
    });
    it("an array in a file without such calls", () => {
      const plain = `interface Reader<C, R> { read(from: C): R }
function head<A>(): Reader<A[], A> { return { read: (xs) => xs[0]! }; }
function read<C, R>(from: C, by: Reader<C, R>): R { return by.read(from); }
export function last() { const xs = []; xs.push(1); xs.push(read([xs[0]!], head())); return xs[1]!; }`;
      const main = `import { last } from "./plain.js"; export const r: "num" = kind(new Box(last()));`;
      expect(errorsOf(main.replace(";", ";" + KINDS), { "plain.ts": plain })).toEqual([]);
    });
  });
});

it("the places of an argument that aren't known: each one of a type that it has twice", () => {
  const main = `interface Box<A> { v: A; inner?: Box<A> }
declare const f: any;
declare const o: { ctx: Box<unknown>; n: Box<number>; a: Box<unknown> };
f(o);`;
  const program = createProgram({ "main.ts": main });
  const last = program.getSourceFile(path.join(ROOT, "main.ts"))!.statements.at(-1);
  const { expression: call } = last as ts.ExpressionStatement;
  const places = unknownPlaces(program.getTypeChecker(), call as FillableCall);
  expect(places).toEqual(["0.0.0", "0.2.0"]);
});

describe("a type that stays unknown", () => {
  it("is reported where another variable has the instance's name", () => {
    const transformed = transformAll(
      files("export function f(syncRuns: string) { void syncRuns; return runOn(new Sync()); }")
    );
    expect(transformed.diagnostics["main.ts"].join()).toContain("couldn't pass `syncRuns` before");
  });
  it("is reported for a program that is made without the instances, as ts-patch's tsc does", () => {
    const sources = files("export const out = nodeList(links);");
    const program = createProgram(sources);
    const fileName = path.join(ROOT, "main.ts");
    const { code, diagnostics } = transformCode(sources["main.ts"], { fileName, program });
    expect(diagnostics.map((d) => d.message).join()).toContain("couldn't pass `linksGraph` before");
    expect(code).toContain("nodeList(links, linksGraph)");
  });
  it("is nothing to report where only the instance has it", () => {
    const main = `function count<G, N, E>(g: G, GL: GraphLike<G, N, E> = implicit()): number { return [...GL.nodes(g)].length; }
export function f(linksGraph: string) { void linksGraph; return count(links); }
export const out = f("");`;
    expect(outOf(main)).toBe(2);
  });
});

describe("an instance passed by hand", () => {
  it("whose types TypeScript works out from the place, for a subtype of what a function takes", () => {
    const main = `
class Entries<R> { constructor(readonly of: R) {} }
export interface EntriesLike<M, K, V> { list(m: M): [K, V][] }
/** @impl */
export function entriesLike<R extends { [key in PropertyKey]: unknown }>(): EntriesLike<Entries<R>, keyof R, R[keyof R]> {
  return { list: (m) => Object.entries(m.of) as never };
}
function filterEntries<M, K, V>(m: M, keep: (k: K, v: V) => boolean, EL: EntriesLike<M, K, V> = implicit()): [K, V][] {
  return EL.list(m).filter(([k, v]) => keep(k, v));
}
const m = new Entries({ a: 1, b: 2 });
const found: ["a" | "b", number][] = filterEntries(m, (k, v) => k === "b" && v > 1);
const byHand = filterEntries(m, (k, v) => k === "b" && v > 1, entriesLike());
export const out = [found, byHand];`;
    expect(outOf(main)).toEqual([[["b", 2]], [["b", 2]]]);
  });
});
