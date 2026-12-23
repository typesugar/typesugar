/**
 * Contract conditions are pure (PEP-069 Wave 1), through the real transformer.
 *
 * One file per case, all in one program: `reject` and `accept` each compile a
 * condition and look at the diagnostics; the staleness cases also run the
 * output with a value that breaks the condition.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as ts from "typescript";
import * as contracts from "@typesugar/contracts";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { old, requires as req, ensures as ens, invariant } from "@typesugar/contracts";
import { comptime } from "@typesugar/macros";
import { pure, unsafeRefine, type Positive, type Port, Positive as Pos } from "@typesugar/type-system";
import {
  tagged, untagged, isEven, hidden, memoized, Box, box, state, WORD, WORDS, Even, Clean, Dirty,
} from "./lib.js";
`;

/** Everything a condition below may refer to. */
const PARAMS =
  "x: number, xs: number[], s: string, o: { n: number }, it: Iterator<number> & Iterable<number>, any: any, " +
  "d: Date, m: Map<string, number>, set: Set<number>, big: bigint, either: Clean | Dirty, cmp: Clean['ok'] | Dirty['ok']";

const LIB = `import { pure } from "@typesugar/type-system";
import { pure as clean } from "@typesugar/type-system";
import * as TS from "@typesugar/type-system";
export const state = { n: 0 };
@pure
export function tagged(n: number): boolean { return n > 0; }
export function untagged(n: number): boolean { state.n++; return n > 0; }
/** Is n even? @pure */
export function prose(n: number): boolean { return n % 2 === 0; }
/**
 * Is n even?
 * @pure
 */
export const isEven = (n: number): boolean => n % 2 === 0;
/** Not a @pure function. */
export function hidden(n: number): boolean { state.n++; return n > 0; }
export class Box {
  constructor(public n: number) {}
  @clean isFull(): boolean { return this.n > 0; }
  @TS.pure() isOpen(): boolean { return this.n > 0; }
  grow(): boolean { return ++this.n > 0; }
  get size(): number { return this.n; }
  /** @pure */
  get level(): number { return this.n; }
  @pure get depth(): number { return this.n; }
}
export const box = new Box(1);
export class Clean {
  /** @pure */
  ok(): boolean { return true; }
}
export class Dirty { ok(): boolean { return ++state.n > 0; } }
const memo = <A, B>(f: (a: A) => B) => f;
/** @pure */
export const memoized = memo((n: number) => n > 0);
export const WORD = /^\\w+$/i;
export const WORDS = /\\w+/g;
export class Even { static [Symbol.hasInstance](n: unknown): boolean { return ++state.n > 0; } }
`;

const REJECTED: Record<string, [condition: string, message: RegExp]> = {
  "a namespace decorator, which does not expand": ["box.isOpen()", /calls box\.isOpen/],
  assignment: ["(x = 1) > 0", /assigns to x/],
  "compound assignment": ["(o.n += 1) > 0", /assigns to o\.n/],
  increment: ["x++ > 0", /assigns to x/],
  decrement: ["--o.n > 0", /assigns to o\.n/],
  delete: ["delete any.n", /deletes any\.n/],
  "new, of a class of the user's": ["new Box(1).n === 1", /runs a constructor/],
  "new Date(), which reads the clock": ["new Date() > d", /runs a constructor/],
  "new Set of an iterator": ["new Set(it).size === 1", /runs a constructor/],
  "tagged template": ["any`a`", /template tag any/],
  "dynamic import": ["!!import('./lib.js')", /calls import/],
  "a mutating method": ["xs.pop() !== undefined", /calls xs\.pop/],
  "a mutating method, optional call": ["xs?.push(1) > 0", /calls xs\?\.push/],
  sort: ["xs.sort()[0] > 0", /calls xs\.sort/],
  "an unmarked function": ["untagged(x)", /calls untagged, which is not declared @pure/],
  "the word pure in prose": ["hidden(x)", /calls hidden/],
  "an unmarked method": ["box.grow()", /calls box\.grow/],
  "an unmarked local function": ["((n: number) => state.n++)(x) > 0", /assigns to state\.n/],
  "a call through any": ["any.check()", /calls any\.check/],
  "a method the checker cannot resolve": ["(x as any as { n: 1 }).isShort()", /calls .*isShort/],
  random: ["Math.random() < 1", /calls Math\.random/],
  "the clock": ["Date.now() > 0", /calls Date\.now/],
  "a stateful regular expression": ["/a/g.test(s)", /calls \/a\/g\.test/],
  "a sticky regular expression": ["/a/iy.test(s)", /calls \/a\/iy\.test/],
  "a regular expression held elsewhere": ["any.re.test(s)", /calls any\.re\.test/],
  "an impure inline callback": ["xs.every((n) => (state.n = n) > 0)", /assigns to state\.n/],
  "an impure call in a callback": ["xs.some((n) => untagged(n))", /calls untagged/],
  "an impure callback by name": ["xs.every(untagged)", /passes untagged/],
  "an any callback": ["xs.every(any)", /passes any/],
  "using up an iterator": ["Math.max(...it) > 0", /iterates it/],
  "a loop over an iterator": [
    "xs.every((n) => { for (const i of it) if (i === n) return false; return true; })",
    /iterates it/,
  ],
  "one member of a union is not @pure": ["either.ok()", /calls either\.ok/],
  "a function that may be one of two": ["cmp()", /calls cmp/],
  "a choice of two functions": ["(x > 0 ? tagged : untagged)(x)", /calls \(x > 0/],
  "destructuring an iterator parameter": ["[it].every(([first]) => first === 1)", /may use it up/],
  "destructuring an iterator": [
    "xs.every((n) => { const [first] = it; return first === n; })",
    /iterates it/,
  ],
  "assigning from an iterator": [
    "xs.every((n) => { let first = 0; [first] = it; return first === n; })",
    /iterates it/,
  ],
  "Array.from of an iterator": ["Array.from(it).length > 0", /calls Array\.from/],
  "a named regular expression with a position": ["WORDS.test(s)", /calls WORDS\.test/],
  "replace with a shared position": ["s.replace(WORDS, '') === s", /calls s\.replace/],
  "its own instanceof": ["o instanceof (Even as any as typeof Even)", /Symbol\.hasInstance/],
  using: [
    "xs.every((n) => { using r = any as Disposable; return n > 0; })",
    /disposes of a resource/,
  ],
  "a callback that writes outside itself": [
    "xs.every((n) => { let c = 0; c++; o.n = c; return true; })",
    /assigns to o\.n/,
  ],
  "an iterator helper on an iterator": [
    "(any as IteratorObject<number>).every((n) => n > 0)",
    /calls \(any as/,
  ],
  "an iterator helper's callback": ["xs.values().every(untagged)", /passes untagged/],
  "an iterator's flatMap, which uses up what its function returns": [
    "m.values().flatMap(() => (any as IteratorObject<number>)) !== null",
    /calls m\.values\(\)\.flatMap/,
  ],
  "structuredClone that takes a buffer": [
    "structuredClone(o, { transfer: any }).n > 0",
    /calls structuredClone/,
  ],
  "an effect inside old()": ["old(xs.pop()) !== 1", /calls xs\.pop/],
};

const ACCEPTED: Record<string, string> = {
  "arithmetic and logic": "x > 0 && !(x % 2 === 1 || o.n < -x) && typeof s === 'string'",
  "a @pure function": "tagged(x)",
  "a const arrow documented @pure": "isEven(x)",
  "a @pure method, by a renamed decorator": "box.isFull()",
  "a @pure getter": "box.level > 0 && box.depth > 0",
  "array readers":
    "xs.includes(x) && xs.every((n) => n > 0) && xs.at(-1) === x && xs.slice(1).length > 0",
  "string readers": "s.trim() === s && s.toLowerCase().startsWith('a') && s.charCodeAt(0) > 1",
  "number and math":
    "Number.isFinite(x) && Math.max(x, Math.abs(o.n)) > 0 && isFinite(x) && Number(s) > 0",
  "Array.isArray and Object.keys": "Array.isArray(any) && Object.keys(o).length === 1",
  "a stateless regular expression": "/^[a-z]+$/i.test(s)",
  "a @pure callback by name": "xs.every(isEven) && xs.every(Number.isFinite)",
  "spreading an array": "Math.max(...xs) > 0 && [...s].length > 0",
  "a refinement's is()": "Pos.is(x)",
  "comptime, whatever it does":
    "x < comptime(() => { let n = 0; for (let i = 0; i < 4; i++) n += i; return n; })",
  "a local loop variable is not needed": "xs.filter((n) => n > 0).length === xs.length",
  "a callback's own variables":
    "xs.every((n) => { let c = 0; const seen: boolean[] = []; for (let j = 0; j < 3; j++) { c += n; seen[j] = true; } return c > 0; })",
  "a tagged const that holds a call's result": "memoized(x)",
  "building a collection":
    "new Set(xs).size === xs.length && new Map(Object.entries(o)).has('n') && new Date(x) < d",
  "copies and iterators made here":
    "Array.from(m).length > 0 && [...m.keys()].length > 0 && [...xs.entries()].every(([i, n]) => i < n) && Array.from({ length: 2 }, (_, i) => i).includes(1)",
  "iterator helpers":
    "xs.values().every((n) => n > 0) && m.keys().map((k) => k + s).filter(Boolean).toArray().length > 0",
  structuredClone: "structuredClone(o).n === o.n",
  dates: "d.getTime() > 0 && d.toISOString() !== '' && Date.UTC(x) > 0",
  "more string readers":
    "s.match(/a/g) !== null && s.search('a') >= 0 && s.replace(/ /g, '') === s && s.localeCompare('a') < 0 && s.toLocaleLowerCase() === s && [...s.matchAll(/a/g)].length > 0",
  "a named regular expression":
    "WORD.test(s) && s.replace(WORD, '') === '' && WORD.exec(s) !== null",
  "more numbers": "Number.parseFloat(s) > 0 && Number.parseInt(s, 10) > 0 && big.toString() !== ''",
  objects:
    "JSON.stringify(o) !== '' && o.hasOwnProperty('n') && Object.getOwnPropertyNames(o).length > 0 && Object.fromEntries(m) !== null && Object.getPrototypeOf(o) !== null",
  "an ordinary instanceof": "d instanceof Date && box instanceof Box",
};

const slug = (name: string) => name.replace(/[^a-z]+/gi, "-");
const files: Record<string, string> = { "lib.ts": LIB };
for (const [name, [condition]] of Object.entries(REJECTED)) {
  files[`reject-${slug(name)}.ts`] = `${HEADER}
export function f(${PARAMS}): number { ${name.includes("old()") ? "ensures" : "requires"}: { ${condition}; } return 0; }
`;
}
for (const [name, condition] of Object.entries(ACCEPTED)) {
  files[`accept-${slug(name)}.ts`] = `${HEADER}
export function f(${PARAMS}): number { requires: { ${condition}; } return 0; }
`;
}

const sources: Record<string, string> = {
  ...files,
  "forms.ts": `${HEADER}
export function post(x: number): number { ensures: (r) => { untagged(r); } return x; }
export function inline(x: number): number { req(untagged(x)); return x; }
export function inlinePost(x: number): number { ens(untagged(x)); return x; }
@invariant((self) => untagged(self.n))
export class C { n = 1; }
`,
  // The value a postcondition or an invariant is about has no type of its own.
  "result-pure.ts": `${HEADER}
export function listed(xs: number[]): number[] {
  ensures: (r) => { r.includes(1); xs.every((x) => r.includes(x)); r.every((x) => r.includes(x)); r.slice(1).length < r.length; [...r].length > 0; }
  return xs;
}
export function implicit(s: string): string { ensures: { result.trim() === result; result.startsWith("a"); } return s; }
export async function later(s: string): Promise<string> { ensures: (r) => { r.trim() === r; } return s; }
export function boxed(b: Box): Box { ensures: (r) => { r.isFull(); r.level > 0; } return b; }
export function trimmed(xs: string[]): string[] {
  ensures: (r) => { r.every((s) => s.trim() === s); r.filter((s) => s !== "").every((s) => s.trim() === s); r.map((s) => s.trim()).includes("a"); }
  return xs;
}
interface Named { readonly names: string[]; readonly boxes: Box[] }
export function nested(x: Named): Named {
  ensures: { result.names.every((s) => s.startsWith("a")); result.boxes.every(({ n }, i) => result.boxes[i].isFull() && n > 0); result.boxes.every((b) => { const c = b; return c.isFull(); }); }
  return x;
}
export function pairs(x: Map<string, number>): Map<string, number> { ensures: { [...result].every(([k, v]) => k.trim() === k && v.toFixed(0) !== ""); } return x; }
export function dated(x: Date): Date { ensures: { result.getTime() > 0; } return x; }
@invariant((self) => self.items.includes(1) && self.ok() && self.items.every((n) => n.toFixed(0) !== ""))
export class Holds { items = [1]; @pure ok(): boolean { return true; } }
`,
  // \`result\` is what the function returns, whatever else has the name.
  "result-shadows.ts": `${HEADER}
const result = new Map<number, number>();
class Counts { n = 0; get(_: number): number { return ++this.n; } }
export function f(): Counts { ensures: { result.get(1) > 0; } return new Counts(); }
export const size = result.size;
`,
  "old-late.ts": `${HEADER}
type N = { n: number };
export function late(xs: number[]): void { ensures: { xs.every((v, i) => v === old(xs[i])); } }
export function returned(x: N): N { ensures: { result.n > old(result.n); } return x; }
export class C { n = 1; f(xs: number[]): void { ensures: { xs.every(function (this: C) { return old(this.n) === 1; }, this); } } }
`,
  // Each is an error, and the output still has to parse.
  "old-await.ts": `${HEADER}
type Later = Promise<number>;
const twice = async (p: Later): Later => 2 * (await p);
export async function direct(o: { n: Later }): Later { ensures: { old(await o.n) === 1; } o.n = twice(o.n); return o.n; }
export async function deeper(o: { n: Later }): Later { ensures: { o !== null && old([(await o.n) + 1, 0])[0] === 2; } o.n = twice(o.n); return o.n; }
export async function called(o: { n: Later }): Later { ensures: { old(String(await twice(o.n))).length === 1; } return o.n; }
export async function computed(o: { n: Later }): Later { ensures: { "1" in old({ [await o.n]() {} }); } return o.n; }
export async function inCallback(xs: Later[]): Later { ensures: { xs.map(async (x) => old(await xs[0]) === (await x)).length === 1; } return 1; }
export function inAsyncCallback(xs: Later[]): number { ensures: { xs.map(async () => old(await xs[0])).length === 1; } return 1; }
export class Box2 { n: Later = Promise.resolve(1); async f(): Later { ensures: { old(await this.n) === 1; } this.n = twice(this.n); return this.n; } }
`,
  // Its own function awaits, not the condition.
  "old-async-callback.ts": `${HEADER}
export function f(xs: Promise<number>[]): number { ensures: { old(xs.map(async (x) => await x)).length === 1; } return 1; }
`,
  // What the guard keeps the condition from reading, old() must not read out loud.
  "old-guarded.ts": `${HEADER}
type N = { n: number; next?: N };
/** @pure */
function head(xs: number[]): number { if (xs.length === 0) throw new Error("empty"); return xs[0]; }
export function byNull(x: N | null): number { ensures: { x === null || x.n >= old(x.n); } return 1; }
export function byTernary(x?: N): number { ensures: { x ? x.n >= old(x.n) : true; } return 1; }
export function byLength(xs: N[]): number { ensures: { xs.length === 0 || xs[0].n >= old(xs[0].n); } return 1; }
export function byKey(m: Map<string, N>, k: string): number { ensures: { !m.has(k) || m.get(k)!.n >= old(m.get(k)!.n); } return 1; }
export function byZero(a: bigint, d: bigint): number { ensures: { d === 0n || old(a / d) >= 0n; } return 1; }
export function byTest(s: string): number { ensures: { !/^[0-9]+$/.test(s) || old(BigInt(s)) >= 0n; } return 1; }
export function byHelper(xs: number[]): number { ensures: { xs.length === 0 || head(xs) === old(head(xs)); } return 1; }
export function byCallback(xs: number[], x: N | null): number { ensures: { xs.every((v) => { if (x === null) return true; return v >= old(x.n); }); } return 1; }
export function byChain(xs: number[] | undefined, x: N | undefined): number { ensures: { xs?.every((v) => v >= old(x!.n)) ?? true; } return 1; }
export function byAny(x: any): number { ensures: { !x || old(x.n) >= 0; } return 1; }
export class List { head: N | null = null; check(): number { ensures: { this.head === null || this.head.n >= old(this.head.n); } return 1; } }
// The guard is true at exit, so the condition reads what threw at entry.
export function filled(xs: N[]): void { ensures: { xs.length === 0 || old(xs[0].n) >= 0; } xs.push({ n: 1 }); }
// old() must not hide the function's own error, nor lose the value it read.
export function own(xs: N[]): number { ensures: { old(xs[0].n) === 1; } if (xs.length === 0) throw new RangeError("no items"); return xs[0].n++; }
export function changed(xs: N[], up: boolean): void { ensures: { !up || xs[0].n === old(xs[0].n) + 1; } xs[0].n += 2; }
export class Account {
  balance = 5; closed = false;
  close(x: number): void { ensures: { this.closed || this.balance === old(this.balance) - x; } this.balance -= x; }
}
`,
  "old-fine.ts": `${HEADER}
type N = { n: number };
@pure
function positive(n: number): boolean { return n > 0; }
export function guarded(x: N, done: boolean): void { ensures: { done || x.n === old(x.n) + 1; } if (!done) x.n++; }
export function moved(x: N | null): void { ensures: { x === null || x.n === old(x === null ? null : x.n); } }
export function called(xs: number[], flag: boolean, by = 1): void { ensures: { flag || old(positive(xs.length + by)) || xs.length > 0; flag || old(String(flag)) === "false"; } }
export function each(xs: number[]): void { ensures: { xs.every((v, i) => v === old(xs.slice())[i]); } }
export function own(xs: number[]): void { ensures: { old(xs.map((v) => v + 1)).length === xs.length; } }
export function renamedField(xs: { result: number }[]): number { ensures: { old(xs.map(({ result: r }) => r)).length === xs.length; } return 1; }
`,
  "invariant-impure-method.ts": `${HEADER}
@invariant((self) => self.n >= 0)
export class Counter { n = 0; @pure bump(): number { let m = 1; m += 1; return (this.n = m); } }
`,
  "result-impure.ts": `${HEADER}
export function popped(xs: number[]): number[] { ensures: (r) => { r.pop() === 1; } return xs; }
export function callback(xs: number[]): number[] { ensures: (r) => { r.every(untagged); } return xs; }
export function grows(b: Box): Box { ensures: (r) => { r.grow(); } return b; }
export function shadowed(xs: any[]): number[] { ensures: (r) => { xs.every((r) => r.trim()); } return xs; }
export function inner(b: Box[]): Box[] { ensures: { result.every((b) => b.grow()); } return b; }
export function unknown(xs: any): any { ensures: (r) => { r.includes(1); } return xs; }
export function used(xs: Set<number>): IterableIterator<number> { ensures: (r) => { [...r].length > 0; } return xs.values(); }
@invariant((self) => self.items.pop() === 1)
export class Pops { items = [1]; }
`,
  "tagged-let.ts": `${HEADER}
/** @pure */
let check = (n: number): boolean => n > 0;
check = untagged;
export function f(x: number): number { requires: { check(x); } return x; }
`,
  "getter.ts": `${HEADER}
export function f(b: Box): number { requires: { b.size > 0; [b].every(({ size }) => size > 0); } return b.n; }
`,
  // contracts-3: a condition, a default or an earlier call changes the value.
  "impure-first.ts": `${HEADER}
export function f(x: Positive): number { requires: { (x = unsafeRefine<Positive>(-5)) < 0; x > 0; } return x; }
`,
  "defaults.ts": `${HEADER}
export function block(x: Positive, y = (x = unsafeRefine<Positive>(-5))): number { requires: { x > 0; } return x + y; }
export function inline(x: Positive, y = (x = unsafeRefine<Positive>(-5))): number { req(x > 0); return x + y; }
export function pattern(x: Positive, { y = (x = unsafeRefine<Positive>(-5)) } = {}): number { requires: { x > 0; } return x + y; }
export function closure(x: Positive, set = () => { x = unsafeRefine<Positive>(-5); }, y = set()): number { requires: { x > 0; } return x; }
export function exit(x: Positive, y = (x = unsafeRefine<Positive>(-5))): number { ensures: { x > 0; } return x + y; }
`,
  "earlier-call.ts": `${HEADER}
import { requires } from "./own-requires.js";
export function own(x: Positive): number { requires(() => { x = unsafeRefine<Positive>(-5); }); req(x > 0); return x; }
export function real(x: Positive): number { req(x < 100); req(x > 0); return x; }
`,
  "own-requires.ts": `export function requires(f: () => void): void { f(); }
`,
  "eval.ts": `${HEADER}
export function f(x: Positive): number { ensures: { x > 0; } eval("x = -5"); return x; }
`,
  // contracts-6: old is what the file imports, not what is spelled "old".
  "old.ts": `import "@typesugar/contracts/syntax";
import { old as prev } from "@typesugar/contracts";
import { pure } from "@typesugar/type-system";
@pure
function old(p: { age: number }): boolean { return p.age > 60; }
export function renamed(c: { n: number }): void { ensures: { c.n === prev(c.n) + 1; } c.n++; }
export function own(p: { age: number }): void { ensures: { old(p); } p.age = 61; }
`,
  "refinements.ts": `import "@typesugar/contracts/syntax";
import type { Refined, Url } from "@typesugar/type-system";
/** @refinement $ > Math.random() */
export type Lucky = Refined<number, "Lucky">;
export function lucky(x: Lucky): number { requires: { x > 0; } return x; }
export function url(u: Url): string { requires: { u.length > 0; } return u; }
`,
  // A frozen object's getter can return something new each time.
  "frozen-getter.ts": `import "@typesugar/contracts/syntax";
import type { Refined } from "@typesugar/type-system";
export class Clock {
  /** @pure */
  get now(): number { return -1; }
  readonly start: number = 1;
}
/**
 * @refinement $.now > 0
 * @frozen
 */
export type Ticking = Refined<Clock, "Ticking">;
/**
 * @refinement $.start > 0
 * @frozen
 */
export type Started = Refined<Clock, "Started">;
export function ticking(c: Ticking): number { requires: { c.now > 0; } return c.now; }
export function started(c: Started): number { requires: { c.start > 0; } return c.start; }
`,
};
const project = new ContractProject(sources, { lib: ["lib.esnext.full.d.ts"] });

beforeAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
});
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

const { PreconditionError, PostconditionError } = contracts;

describe("an impure condition is an error", () => {
  it.each(Object.entries(REJECTED))("%s", (name, [, message]) => {
    const { errors } = project.transform(`reject-${slug(name)}.ts`);
    expect(errors.filter((e) => message.test(e) && /must be pure/.test(e))).toHaveLength(1);
  });

  it("in ensures:, requires(), ensures() and @invariant too, stripped or not", () => {
    for (const mode of ["full", "none"] as const) {
      contracts.setContractConfig({ mode, proveAtCompileTime: true });
      try {
        const { errors } = project.transform("forms.ts");
        expect(errors.filter((e) => /calls untagged/.test(e))).toHaveLength(4);
      } finally {
        contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
      }
    }
  });
});

describe("a pure condition is accepted, with no diagnostics", () => {
  it.each(Object.keys(ACCEPTED))("%s", (name) => {
    const { errors, warnings } = project.transform(`accept-${slug(name)}.ts`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe("the value a postcondition or an invariant is about", () => {
  it("has the type the function returns, or the class", () => {
    const { errors, warnings } = project.transform("result-pure.ts");
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    const m = project.load("result-pure.ts");
    expect(m.listed([1, 2])).toEqual([1, 2]);
    expect(() => m.listed([2])).toThrow(PostconditionError);
    expect(() => m.implicit(" a")).toThrow(PostconditionError);
  });

  it("a @pure method of an @invariant class is still checked, as written", () => {
    const { errors } = project.transform("invariant-impure-method.ts");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/@pure function 'bump' writes to this\.n/);
  });

  it("is the returned value, not a variable of that name in the file", () => {
    expect(project.transform("result-shadows.ts").errors.join()).toMatch(/calls result\.get/);
  });

  it("is checked like any other", () => {
    const { errors } = project.transform("result-impure.ts");
    const impure = errors.filter((e) => /must be pure/.test(e));
    expect(impure).toHaveLength(8);
    for (const what of [
      "calls r.pop",
      "passes untagged",
      "calls r.grow",
      "calls b.grow",
      "calls r.trim",
      "calls r.includes",
      "iterates r",
      "calls self.items.pop",
    ]) {
      expect(impure.filter((e) => e.includes(what))).toHaveLength(1);
    }
  });
});

describe("a @pure tag on a let", () => {
  it("is an error, and does not make a call of it pure", () => {
    const { errors } = project.transform("tagged-let.ts");
    expect(errors.filter((e) => /only be applied to .*const variables/.test(e))).toHaveLength(1);
    expect(errors.filter((e) => /calls check, which is not declared @pure/.test(e))).toHaveLength(
      1
    );
  });
});

describe("old() runs at entry", () => {
  it("so one that reads a later value is an error", () => {
    const { errors } = project.transform("old-late.ts");
    expect(errors).toHaveLength(3);
    expect(errors.filter((e) => /`this` does not exist yet/.test(e))).toHaveLength(1);
    expect(errors.filter((e) => /`i` does not exist yet/.test(e))).toHaveLength(1);
    expect(errors.filter((e) => /`result` does not exist yet/.test(e))).toHaveLength(1);
  });

  it("and one that can run there is not", () => {
    expect(project.transform("old-fine.ts").errors).toEqual([]);
    const m = project.load("old-fine.ts");
    expect(() => m.guarded({ n: 1 }, false)).not.toThrow();
    expect(() => m.moved(null)).not.toThrow();
    expect(() => m.each([1, 2])).not.toThrow();
    expect(() => m.own([1])).not.toThrow();
  });

  it("but what it throws there appears only where the condition reads it", () => {
    expect(project.transform("old-guarded.ts").errors).toEqual([]);
    const m = project.load("old-guarded.ts");
    const guarded: Record<string, () => number> = {
      null: () => m.byNull(null),
      ternary: () => m.byTernary(),
      length: () => m.byLength([]),
      key: () => m.byKey(new Map(), "a"),
      zero: () => m.byZero(1n, 0n),
      test: () => m.byTest("abc"),
      helper: () => m.byHelper([]),
      callback: () => m.byCallback([1], null),
      chain: () => m.byChain(undefined, undefined),
      any: () => m.byAny(null),
      field: () => new m.List().check(),
    };
    for (const [name, run] of Object.entries(guarded)) expect(run(), name).toBe(1);
    expect(() => m.filled([])).toThrow(TypeError);
    expect(() => m.own([])).toThrow(RangeError);
    expect(m.own([{ n: 1 }])).toBe(1);
  });

  it("and one that awaits is an error whose output parses", async () => {
    const parse = (file: string) => {
      const out = project.transform(file);
      const { diagnostics } = ts.transpileModule(out.code, {
        reportDiagnostics: true,
        compilerOptions: project.options,
      });
      expect(diagnostics!.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))).toEqual(
        []
      );
      return out;
    };
    const { errors } = parse("old-await.ts");
    expect(errors.filter((e) => /must be pure: this one awaits/.test(e))).toHaveLength(8);
    const m = project.load("old-await.ts");
    const box = (): object => ({ n: Promise.resolve(1) });
    // The value is still the one at entry.
    expect(await m.direct(box())).toBe(2);
    expect(await m.deeper(box())).toBe(2);
    expect(await new m.Box2().f()).toBe(2);
    expect(await m.computed(box())).toBe(1);
    expect(parse("old-async-callback.ts").code).toMatch(/captureOld\(/);
  });

  it("and the value is the one at entry", () => {
    const m = project.load("old-guarded.ts");
    expect(() => m.changed([{ n: 1 }], false)).not.toThrow();
    expect(() => m.changed([{ n: 1 }], true)).toThrow(PostconditionError);
    expect(() => new m.Account().close(2)).not.toThrow();
  });
});

describe("a getter", () => {
  it("not marked @pure is a warning", () => {
    const { errors, warnings } = project.transform("getter.ts");
    expect(errors).toEqual([]);
    expect(warnings.filter((w) => /reads b\.size, a getter/.test(w))).toHaveLength(1);
    expect(warnings.filter((w) => /reads size, a getter/.test(w))).toHaveLength(1);
  });

  it("gives no facts about a @frozen value", () => {
    const m = project.load("frozen-getter.ts");
    expect(() => m.ticking(new m.Clock())).toThrow(PreconditionError);
    expect(m.started({ start: 0 })).toBe(0); // proven from the tag's promise
  });
});

describe("facts hold where a condition is checked", () => {
  it("an impure condition in the function proves nothing after it", () => {
    expect(project.transform("impure-first.ts").errors).toHaveLength(1);
    expect(() => project.load("impure-first.ts").f(5)).toThrow(PreconditionError);
  });

  it("a later parameter's default may assign the parameter", () => {
    const m = project.load("defaults.ts");
    expect(project.transform("defaults.ts").errors).toEqual([]);
    for (const name of ["block", "inline", "pattern", "closure"]) {
      expect(() => m[name](5), name).toThrow(PreconditionError);
    }
    expect(() => m.exit(5)).toThrow(PostconditionError);
  });

  it("only this package's requires(), by identity, may come before one that is proven", () => {
    const m = project.load("earlier-call.ts");
    expect(() => m.own(5)).toThrow(PreconditionError);
    expect(m.real(-1)).toBe(-1); // proven from Positive
  });

  it("eval may assign anything", () => {
    expect(project.transform("eval.ts").code).toMatch(/new \w*PostconditionError/);
  });
});

describe("old() is recognised by its import", () => {
  it("under another name", () => {
    expect(project.transform("old.ts").errors).toEqual([]);
    expect(() => project.load("old.ts").renamed({ n: 1 })).not.toThrow();
  });

  it("and not a function of the file's own called old", () => {
    // Taken for the macro, old(p) was p.age > 60 before the body ran.
    expect(() => project.load("old.ts").own({ age: 1 })).not.toThrow();
  });
});

describe("@refinement predicates", () => {
  it("are pure too: an impure one is reported and gives no facts", () => {
    const { warnings, code } = project.transform("refinements.ts");
    expect(warnings.some((w) => /Lucky/.test(w) && /must be pure.*Math\.random/.test(w))).toBe(
      true
    );
    expect(code.match(/new \w*PreconditionError/g)).toHaveLength(2);
  });

  it("are left alone when the prover cannot read them anyway", () => {
    // Url's runs `new URL($)`.
    expect(project.transform("refinements.ts").warnings.filter((w) => /Url/.test(w))).toEqual([]);
  });
});

describe("@pure leaves its mark in a .d.ts", () => {
  it("as the JSDoc tag, merged into the function's own JSDoc", () => {
    const out = project.transform("lib.ts");
    expect(out.errors).toEqual([]);
    const file = "expanded.ts";
    const host = ts.createCompilerHost(project.options);
    const read = host.getSourceFile.bind(host);
    let dts = "";
    host.getSourceFile = (name, target) =>
      name === file ? ts.createSourceFile(name, out.code, target, true) : read(name, target);
    host.writeFile = (name, text) => {
      if (name.endsWith("expanded.d.ts")) dts = text;
    };
    ts.createProgram([file], { ...project.options, declaration: true, noResolve: true }, host).emit(
      undefined,
      undefined,
      undefined,
      true
    );
    const parsed = ts.createSourceFile("expanded.d.ts", dts, ts.ScriptTarget.Latest, true);
    const pure: string[] = [];
    const visit = (node: ts.Node): void => {
      const name = ts.getNameOfDeclaration(node as ts.Declaration);
      if (
        name &&
        !ts.isVariableDeclaration(node) &&
        ts.getJSDocTags(node).some((t) => t.tagName.text === "pure")
      ) {
        pure.push(name.getText());
      }
      ts.forEachChild(node, visit);
    };
    visit(parsed);
    expect(pure).toEqual(expect.arrayContaining(["tagged", "isFull", "depth"]));
    expect(pure).not.toContain("untagged");
    expect(pure).not.toContain("grow");
  });
});
