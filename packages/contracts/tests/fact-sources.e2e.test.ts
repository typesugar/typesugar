/**
 * Values that reach a refined parameter, or change after they were refined,
 * with no cast and no TypeScript error: the check must run (EXECUTED cases).
 *
 * `keeps proving` holds the nearest cases whose facts do hold, so that the
 * others don't pass because nothing is proven at all.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { trySimpleLinearProof } from "@typesugar/contracts";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { requires, ensures } from "@typesugar/contracts";
import { refinement } from "@typesugar/type-system";
import type { Refined, Positive } from "@typesugar/type-system";
`;

const project = new ContractProject({
  "frozen.ts": `${HEADER}
type Dates = { readonly start: Date; readonly end: Date };
/**
 * @refinement $.start < $.end
 * @frozen
 */
export type Range = Refined<Dates, "Range">;
const range = refinement<Dates, "Range">((r) => r.start < r.end, "Range");
export function days(r: Range): boolean { requires: { r.start < r.end; } return r.start < r.end; }
export function movedStart() {
  const r = range.refine(Object.freeze({ start: new Date(1), end: new Date(2) }));
  r.start.setTime(99);
  return days(r);
}
/**
 * @refinement $.size > 0
 * @frozen
 */
export type NonEmptyMap = Refined<Map<string, number>, "NonEmptyMap">;
const nonEmpty = refinement<Map<string, number>, "NonEmptyMap">((m) => m.size > 0, "NonEmptyMap");
export function count(m: NonEmptyMap): number { requires: { m.size > 0; } return m.size; }
export function cleared() {
  const m = nonEmpty.refine(Object.freeze(new Map([["a", 1]])));
  m.clear();
  return count(m);
}
class Box { #n = 1; get n(): number { return this.#n; } empty() { this.#n = 0; } }
/**
 * @refinement $.n > 0
 * @frozen
 */
export type Full = Refined<Box, "Full">;
const full = refinement<Box, "Full">((b) => b.n > 0, "Full");
export function peek(b: Full): number { requires: { b.n > 0; } return b.n; }
export function emptied() { const b = full.refine(Object.freeze(new Box())); b.empty(); return peek(b); }
class Cell { accessor n = 1; }
/**
 * @refinement $.n > 0
 * @frozen
 */
export type FullCell = Refined<Readonly<Cell>, "FullCell">;
const fullCell = refinement<Readonly<Cell>, "FullCell">((c) => c.n > 0, "FullCell");
export function look(c: FullCell): number { requires: { c.n > 0; } return c.n; }
export function reset() {
  const cell = new Cell();
  const c = fullCell.refine(Object.freeze(cell));
  cell.n = -5;
  return look(c);
}
`,
  "frozen-order.ts": `${HEADER}
type Texts = { readonly lo: string; readonly hi: string };
/**
 * @refinement $.lo < 3 && $.hi > 5
 * @frozen
 */
export type Apart = Refined<Texts, "Apart">;
export function inOrder(t: Apart): boolean { requires: { t.lo < t.hi; } return true; }
`,
  "receivers.ts": `${HEADER}
class Shape { scale(by: number): number { return by; } static make(n: number): number { return n; } }
class Square extends Shape {
  override scale(by: Positive): number { requires: { by > 0; } return by * by; }
  static override make(n: Positive): number { requires: { n > 0; } return n; }
}
class Tile extends Square { override scale(by: Positive): number { requires(by > 0); return by; } }
const scaled = (s: Shape) => s.scale(-5);
export const viaBase = () => scaled(new Square());
export const viaGrandparent = () => scaled(new Tile());
const maker: typeof Shape = Square;
export const viaStatic = () => maker.make(-5);

interface Sink { write(...ns: number[]): number }
interface Log extends Sink {}
class File implements Log { write(n: Positive): number { requires: { n > 0; } return n; } }
const sink: Sink = new File();
export const viaInterface = () => sink.write(-5);

const literal: Sink = { write(n: Positive): number { requires(n > 0); return n; } };
export const viaLiteral = () => literal.write(-5);

class Overloaded {
  f(n: number): number;
  f(n: Positive): number { requires: { n > 0; } return n; }
}
export const viaOverload = () => new Overloaded().f(-5);
`,
  // One object literal in each place where its type says that `write` takes any number.
  "literals.ts": `${HEADER}
interface Sink { write(n: number): number }
type Write = Sink["write"];
const open = (o: { sink?: Sink }) => o.sink!.write(-5);
export const optionalProperty = () =>
  open({ sink: { write(n: Positive): number { requires: { n > 0; } return n; } } });
const send = (s?: Sink) => s!.write(-5);
export const optionalParameter = () =>
  send({ write(n: Positive): number { requires: { n > 0; } return n; } });
export const nullable = () => {
  const s: { sink: Sink | null } = { sink: { write(n: Positive): number { requires: { n > 0; } return n; } } };
  return s.sink!.write(-5);
};
const either = (): Sink | string => ({ write(n: Positive): number { requires: { n > 0; } return n; } });
export const unionWithAPrimitive = () => (either() as Sink).write(-5);
const target = (t: Sink | { path: string }) => ("write" in t ? t.write(-5) : 0);
export const unionWithAnother = () =>
  target({ write(n: Positive): number { requires: { n > 0; } return n; } });
const register = <T extends Sink>(s: T): number => (s as Sink).write(-5);
export const generic = () =>
  register({ write(n: Positive): number { requires: { n > 0; } return n; } });
const registerAll = <T extends Record<string, Sink>>(s: T): number => (s as Record<string, Sink>).a.write(-5);
export const genericRecord = () =>
  registerAll({ a: { write(n: Positive): number { requires: { n > 0; } return n; } } });
const handle = (handlers: Record<string, Write>) => handlers.a(-5);
export const record = () =>
  handle({ a(n: Positive): number { requires: { n > 0; } return n; } });
`,
  "members.ts": `${HEADER}
interface Sink { write(n: number): number }
class Open { [key: string]: Sink["write"] }
class Closed extends Open { write(n: Positive): number { requires: { n > 0; } return n; } }
const key: string = "write";
export const inheritedIndex = () => new Closed()[key](-5);
class Own { [key: string]: Sink["write"]; write(n: Positive): number { requires: { n > 0; } return n; } }
export const ownIndex = () => new Own()[key](-5);
class Log { write(n: Positive): number { requires: { n > 0; } return n; } }
interface Log extends Sink {}
const log: Sink = new Log();
export const mergedInterface = () => log.write(-5);
const put: unique symbol = Symbol("put");
class Store { [put](n: number): number { return n; } }
class Strict extends Store { override [put](n: Positive): number { requires: { n > 0; } return n; } }
const store: Store = new Strict();
export const symbolNamed = () => store[put](-5);

const one = refinement<number, "Positive">((n) => n > 0, "Positive").refine(1) as Positive;
function defaulted(x: Positive = one): number { requires: { x > 0; } return x; }
const thunk: () => number = defaulted;
export const defaultedParameter = () => [-5].map(thunk)[0];
interface Repo { list(): number }
class Rows implements Repo { list(limit: Positive = one): number { requires: { limit > 0; } return limit; } }
const repo: Repo = new Rows();
export const defaultedMethod = () => [-5].map(repo.list)[0];
`,
  "result-name.ts": `${HEADER}
export const result = 200;
export function status(ok: boolean): number { ensures: { result >= 200; } return ok ? 200 : 0; }
export function never(): number { ensures: { result < 100; } return 7; }
`,
  "bigint.ts": `${HEADER}
/** @refinement $ >= 9007199254740994 */
export type Big = Refined<bigint, "Big">;
/** @refinement $ >= 1 */
export type One = Refined<bigint, "One">;
export function add(a: Big, b: One): bigint { requires: { a + b >= 9007199254740996; } return a + b; }
export function order(a: Big): bigint { requires: { a > 9007199254740000; } return a; }
`,
  "keeps-proving.ts": `${HEADER}
import { Positive as Checked } from "@typesugar/type-system";
type Bounds = { readonly lo: number; readonly hi: number; readonly tag?: "a" | "b" };
/**
 * @refinement $.lo <= $.hi && $.tag !== "b"
 * @frozen
 */
export type Interval = Refined<Bounds, "Interval">;
export function width(i: Interval): number { requires: { i.lo <= i.hi; } return i.hi - i.lo; }
class Shape { scale(by: Positive): number { return by; } other(n: number): number { return n; } }
interface Named { name(): string }
class Square extends Shape implements Named {
  override scale(by: Positive): number { requires: { by > 0; } return by * by; }
  grow(by: Positive): number { requires(by > 0); return by; }
  name(): string { return "square"; }
}
interface Grower { grow(by: Positive): number }
const growers: { first: Grower; second?: Grower | null; all: Record<string, Grower["grow"]> } = {
  first: { grow(by: Positive): number { requires: { by > 0; } return by; } },
  second: { grow(by: Positive): number { requires: { by > 0; } return by; } },
  all: { grow(by: Positive): number { requires: { by > 0; } return by; } },
};
export const plain = { grow(by: Positive): number { requires: { by > 0; } return by; } };
const LIMIT = 10;
export function constant(n: number): number { ensures: { LIMIT > 5; } return n; }
`,
});

const bivariant = new ContractProject(
  {
    "callback.ts": `${HEADER}
export function f(x: Positive): number { requires: { x > 0; } return x; }
const each = (g: (n: number) => number) => g(-5);
export const viaCallback = () => each(f);
`,
  },
  { strict: false, strictNullChecks: true }
);

beforeAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
});
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
  bivariant.dispose();
});

const { PreconditionError, PostconditionError } = contracts;

describe("@frozen gives facts only about properties that hold primitives", () => {
  it.each(["movedStart", "cleared", "emptied", "reset"])("%s: the check stays", (name) => {
    expect(() => project.load("frozen.ts")[name]()).toThrow(PreconditionError);
  });

  it("says which property can still change", () => {
    const { warnings } = project.transform("frozen.ts");
    expect(warnings.some((w) => /Range.*@frozen.*'start' can change/.test(w))).toBe(true);
    expect(warnings.some((w) => /NonEmptyMap.*@frozen.*'size' can change/.test(w))).toBe(true);
  });

  it("strings are not ordered as numbers", () => {
    const m = project.load("frozen-order.ts");
    expect(() => m.inOrder({ lo: "2", hi: "10" })).toThrow(PreconditionError);
  });
});

describe("a parameter that can be passed a value its type excludes", () => {
  it.each(["viaBase", "viaGrandparent", "viaStatic", "viaInterface", "viaLiteral", "viaOverload"])(
    "%s: the check stays",
    (name) => {
      expect(() => project.load("receivers.ts")[name]()).toThrow(PreconditionError);
    }
  );

  it.each([
    "optionalProperty",
    "optionalParameter",
    "nullable",
    "unionWithAPrimitive",
    "unionWithAnother",
    "generic",
    "genericRecord",
    "record",
  ])("an object literal's method, %s: the check stays", (name) => {
    expect(() => project.load("literals.ts")[name]()).toThrow(PreconditionError);
  });

  it.each([
    "inheritedIndex",
    "ownIndex",
    "mergedInterface",
    "symbolNamed",
    "defaultedParameter",
    "defaultedMethod",
  ])("%s: the check stays", (name) => {
    expect(() => project.load("members.ts")[name]()).toThrow(PreconditionError);
  });

  it("without strictFunctionTypes that is every parameter", () => {
    expect(() => bivariant.load("callback.ts").viaCallback()).toThrow(PreconditionError);
  });
});

describe("a module constant called `result`", () => {
  it("is not the `result` of an ensures block", () => {
    const m = project.load("result-name.ts");
    expect(m.status(true)).toBe(200);
    expect(() => m.status(false)).toThrow(PostconditionError);
    expect(m.never()).toBe(7);
    expect(project.transform("result-name.ts").errors).toEqual([]);
  });
});

describe("bigints", () => {
  it("sums are not proven by the rules for rounded sums", () => {
    const m = project.load("bigint.ts");
    expect(() => m.add(9007199254740994n, 1n)).toThrow(PreconditionError);
  });

  it("order still is", () => {
    expect(project.transform("bigint.ts").code).not.toMatch(/a > 9007199254740000/);
  });

  it("a fact given by hand says when a variable is not a number", () => {
    const facts = (valueTypes?: Record<string, "bigint">) => [
      { variable: "a", predicate: "a >= 2", valueTypes },
      { variable: "b", predicate: "b >= 1" },
    ];
    expect(trySimpleLinearProof("a + b >= 3", facts()).proven).toBe(true);
    expect(trySimpleLinearProof("a + b >= 3", facts({ a: "bigint" })).proven).toBe(false);
  });
});

describe("keeps proving", () => {
  it("conditions whose facts hold lose their checks, with no diagnostics", () => {
    const out = project.transform("keeps-proving.ts");
    expect(out.errors).toEqual([]);
    expect(out.warnings).toEqual([]);
    expect(out.code).not.toMatch(/PreconditionError|PostconditionError/);
  });
});
