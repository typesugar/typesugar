/**
 * Inlining an instance method keeps what the call does: each argument has the
 * value it had at the call, and the method is the one the instance has by
 * then. Every case is run as it is written and as it is transformed.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

interface Case {
  source: string;
  /** Another module it imports, `./other.js`. */
  other?: string;
  result: unknown;
  /** The source means something else until it is transformed (an operator). */
  onlyTransformed?: boolean;
  /** The output has no type error, as the source has none. */
  typed?: boolean;
  /** Texts the output has from `result` on, and texts it doesn't have. */
  has?: string[];
  hasNot?: string[];
}

const BOX = `interface Box { v: number }
const b: Box = { v: 1 };
const bump = (o: Box) => ++o.v;
`;
/** An instance of a class with the one method `f`. */
const instance = (type: string, body: string): string =>
  `interface Has { f${type} }
  /** @impl Has<number> */
  const has: Has = { f: ${body} };
`;

const POKE = `const poke = (o: Box): { a?: number } => { o.v = 9; return {}; };
`;
const LOG = `export type Level = "info" | "map";
export const log = (level: Level): string => level;`;

const readLate: Record<string, Case> = {
  "a property read after a call that writes it": {
    source: `${BOX}${instance("(x: number, o: Box): number[]", "(x, o) => [bump(o), x, o.v]")}
      export const result = has.f(b.v, b);`,
    result: [2, 1, 2],
    hasNot: ["has.f("],
  },
  "a property read after an assignment": {
    source: `${BOX}${instance("(x: number, o: Box): number[]", "(x, o) => [(o.v = 9), x]")}
      export const result = has.f(b.v, b);`,
    result: [9, 1],
  },
  "in a block body": {
    source: `${BOX}${instance("(x: number, o: Box): number[]", "(x, o) => { const n = ++o.v; return [n, x]; }")}
      export const result = has.f(b.v, b);`,
    result: [2, 1],
  },
  "in a branch": {
    source: `${BOX}${instance("(x: number, o: Box): number", "(x, o) => (++o.v > 1 ? x : 0)")}
      export const result = has.f(b.v, b);`,
    result: 1,
  },
  "a property of an object literal": {
    source: `${BOX}${instance("(p: { n: number; m: number }, o: Box): number[]", "(p, o) => [p.m, bump(o), p.n, p.m]")}
      export const result = has.f({ n: b.v + 1, m: b.v }, b);`,
    result: [1, 2, 2, 1],
  },
  "of an operator, bound before the statement": {
    source: `import type { Numeric } from "@typesugar/std";
      import "@typesugar/std/syntax/numeric/ops";
      ${BOX}const holder = { box: b, next: { v: 5 } };
      const replaceNext = () => { holder.next = { v: 9 }; return 2; };
      /** @impl Numeric<Box> */
      const numericBox = { add: (x, y) => ({ v: replaceNext() + y.v }) } as Numeric<Box>;
      export const result = holder.box + holder.next;`,
    result: { v: 7 },
    onlyTransformed: true,
    hasNot: ["numericBox.add(", "=>"],
  },
  "with an argument that has an effect": {
    source: `${BOX}${instance("(a: number, x: number, o: Box): number[]", "(a, x, o) => [a, bump(o), x]")}
      export const result = [has.f(bump(b), b.v, b), has.f(bump(b), b.v, b)];`,
    result: [
      [2, 3, 2],
      [4, 5, 4],
    ],
  },
  "written by an instance method the body calls": {
    source: `${BOX}interface Inc { inc(o: Box): number }
      /** @impl Inc<number> */
      const incBox: Inc = { inc: (o) => ++o.v };
      ${instance("(x: number, o: Box): number[]", "(x, o) => [incBox.inc(o), x]")}
      export const result = has.f(b.v, b);`,
    result: [2, 1],
  },
  "written by a method of an instance that is passed in": {
    source: `${BOX}interface Inc { inc(o: Box): number }
      /** @impl Inc<number> */
      const incBox: Inc = { inc: (o) => ++o.v };
      ${instance("(I: Inc, x: number, o: Box): number[]", "(I, x, o) => [I.inc(o), x]")}
      export const result = has.f(incBox, b.v, b);`,
    result: [2, 1],
  },
  "written by a function the body calls through another": {
    source: `${BOX}function twice(o: Box) { bump(o); return bump(o); }
      ${instance("(x: number, o: Box): number[]", "(x, o) => [twice(o), x]")}
      export const result = has.f(b.v, b);`,
    result: [3, 1],
  },
  "written by a built-in method": {
    source: `const xs = [1, 2];
      ${instance("(x: number, to: number[]): number[]", "(x, to) => [to.push(4), x]")}
      export const result = has.f(xs.length, xs);`,
    result: [3, 2],
  },
  "written by a callback": {
    source: `${BOX}${instance("(g: () => number, x: number): number[]", "(g, x) => [g(), x]")}
      const change = () => bump(b);
      export const result = [has.f(() => (b.v = 5), b.v), has.f(change, b.v)];`,
    result: [
      [5, 1],
      [6, 5],
    ],
  },
  "written by a callback that a built-in method runs": {
    source: `${BOX}${instance("(xs: number[], g: (a: number) => number, x: number): number[]", "(xs, g, x) => xs.map(g).concat(x)")}
      export const result = has.f([1, 2], (a) => (b.v += a), b.v);`,
    result: [2, 4, 1],
  },
  "written by a generator that the body spreads": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      ${instance("(x: number, g: Iterable<number>): unknown[]", "(x, g) => [...g, x]")}
      export const result = has.f(b.v, from);`,
    result: [1, 1],
  },
  "written by a generator that a function of the file loops over": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      const sum = (g: Iterable<number>) => { let t = 0; for (const n of g) t += n; return t; };
      ${instance("(x: number, g: Iterable<number>): unknown[]", "(x, g) => [sum(g), x]")}
      export const result = has.f(b.v, from);`,
    result: [1, 1],
  },
  "written by a generator that a function of the file destructures": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      const first = (g: Iterable<number>) => { const [n] = g; return n; };
      ${instance("(x: number, g: Iterable<number>): unknown[]", "(x, g) => [first(g), x]")}
      export const result = has.f(b.v, from);`,
    result: [1, 1],
  },
  "written by a generator given to a built-in function": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      ${instance("(x: number, g: Iterable<number>): unknown[]", "(x, g) => [new Set(g).size, x]")}
      export const result = has.f(b.v, from);`,
    result: [1, 1],
  },
  "a computed property of an object literal, after a generator": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      ${instance("(p: { n: number }, g: Iterable<number>): number[]", "(p, g) => [...g, p.n]")}
      export const result = has.f({ n: b.v + 1 }, from);`,
    result: [1, 2],
  },
  "a destructured property, after a generator": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      ${instance("(g: Iterable<number>, o: Box): number[]", "(g, { v }) => [...g, v]")}
      export const result = has.f(from, b);`,
    result: [1, 1],
  },
  "an argument with an effect, after a generator": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      ${instance("(g: Iterable<number>, x: number): number[]", "(g, x) => [...g, x]")}
      export const result = has.f(from, b.v++);`,
    result: [1, 1],
  },
  "written by a function named as an iterator": {
    source: `${BOX}const iterator = () => { b.v = 9; return [1][Symbol.iterator](); };
      ${instance("(x: number): unknown[]", "(x) => [Array.from({ length: 1, [Symbol.iterator]: iterator }), x]")}
      export const result = has.f(b.v);`,
    result: [[1], 1],
  },
  "written by a generator that a loop assigns from": {
    source: `${BOX}function* write() { b.v = 9; yield 1; }
      const all = [write()];
      const first = (xs: Iterable<number>[]) => { let a: number | undefined; for ([a] of xs); return a; };
      ${instance("(x: number, xs: Iterable<number>[]): unknown[]", "(x, xs) => [first(xs), x]")}
      export const result = has.f(b.v, all);`,
    result: [1, 1],
  },
  "written by a generator in a nested pattern": {
    source: `${BOX}function* writer() { b.v = 9; yield 1; }
      const from = writer();
      const first = (o: { p: Iterable<number> }) => { let n = 0; ({ p: [n] } = o); return n; };
      ${instance("(o: { p: Iterable<number> }, x: number): number[]", "(o, x) => [first(o), x]")}
      export const result = has.f({ p: from }, b.v);`,
    result: [1, 1],
  },
  "a loop in a block": {
    source: `${BOX}${instance("(x: number, o: Box): number[]", "(x, o) => { const r: number[] = []; { while (r.length < 2) { r[r.length] = x; o.v++; } } return r; }")}
      export const result = [has.f(b.v, b), has.f(bump(b), b)];`,
    result: [
      [1, 1],
      [4, 4],
    ],
  },
  "a loop with a label, and one in a switch": {
    source: `${BOX}${instance("(x: number, o: Box): number[]", "(x, o) => { const r: number[] = []; all: while (r.length < 2) { r[r.length] = x; o.v++; } return r; }")}
      /** @impl Has<string> */
      const other: Has = { f: (x, o) => { const r: number[] = []; switch (o.v) { default: while (r.length < 2) { r[r.length] = x; o.v++; } } return r; } };
      export const result = [has.f(b.v, b), other.f(b.v, b)];`,
    result: [
      [1, 1],
      [3, 3],
    ],
  },
  "written before a throw that a block catches": {
    source: `${BOX}${instance("(x: number, o: Box): number", "(x, o) => { { try { if (o.v > 0) { o.v = 9; throw 0; } } catch {} } return x; }")}
      export const result = has.f(b.v, b);`,
    result: 1,
  },
  "an argument with an effect, in a switch and after it": {
    source: `${BOX}${instance("(x: number, n: number): number", "(x, n) => { switch (n) { case 1: return 0; } return x; }")}
      /** @impl Has<string> */
      const other: Has = { f: (x, n) => { switch (n) { case 1: return x; } return 0; } };
      export const result = [has.f(bump(b), 1), b.v, other.f(bump(b), 2), b.v];`,
    result: [0, 2, 0, 3],
  },
  "written before a break that leaves only the switch": {
    source: `${BOX}${instance("(x: number, o: Box, k: number): number[]", "(x, o, k) => { switch (k) { case 1: if (o.v > 0) { o.v += 10; if (o.v > 5) break; return [0]; } } return [x, o.v]; }")}
      export const result = has.f(b.v, b, 1);`,
    result: [1, 11],
  },
  "written by a case that is compared before the default runs": {
    source: `${BOX}${instance("(x: number, o: Box, k: number): number", "(x, o, k) => { const r = [0]; switch (k) { default: r[0] = x; break; case bump(o): r[0] = 0; } return r[0]; }")}
      export const result = has.f(b.v, b, 77);`,
    result: 1,
  },
  "written when a block in a switch disposes of what it holds": {
    source: `const b = { v: 1, [Symbol.dispose]() { this.v++; } };
      ${instance("(x: number, o: typeof b, k: number): number", "(x, o, k) => { switch (k) { case 1: { using _held = o; } } return x; }")}
      export const result = has.f(b.v, b, 1);`,
    result: 1,
  },
  // TypeScript 6 allows `using` in a `case` only inside a block (TS1547).
  ...(ts.versionMajorMinor.startsWith("5.") && {
    "written when a switch disposes of what it holds": {
      source: `const b = { v: 1, [Symbol.dispose]() { this.v++; } };
        ${instance("(x: number, o: typeof b, k: number): number", "(x, o, k) => { switch (k) { case 1: using _held = o; } return x; }")}
        export const result = has.f(b.v, b, 1);`,
      result: 1,
    },
  }),
  "written in one branch, read after both": {
    source: `${BOX}${instance("(c: boolean, x: number, o: Box): number", "(c, x, o) => { if (c) { if (++o.v > 100) return 5; } else return 7; return x; }")}
      export const result = [has.f(true, b.v, b), has.f(false, b.v, b)];`,
    result: [1, 7],
  },
  "written by a function with a built-in's type": {
    source: `${BOX}${instance("(g: typeof Math.abs, x: number): number[]", "(g, x) => [g(1), x]")}
      export const result = has.f((n) => (b.v = n + 7), b.v);`,
    result: [8, 1],
  },
  "written by a function that replaced a parameter": {
    source: `${BOX}const other = () => bump(b);
      const call = (g: () => number) => { g = other; return g(); };
      ${instance("(x: number): number[]", "(x) => [call(() => 0), x]")}
      export const result = has.f(b.v);`,
    result: [2, 1],
  },
  "written by a callback's default": {
    source: `${BOX}${instance("(g: (a?: number) => number, x: number): number[]", "(g, x) => [g(), x]")}
      export const result = has.f((a = (b.v = 5)) => a, b.v);`,
    result: [5, 1],
  },
  "written by one member of a union": {
    source: `${BOX}interface Counter { has(k: string): boolean }
      ${instance("(m: Set<string> | Counter, x: number): unknown[]", '(m, x) => [m.has("a"), x]')}
      export const result = has.f({ has: () => bump(b) > 0 } as Set<string> | Counter, b.v);`,
    result: [true, 1],
  },
  "a global that nothing in the file assigns": {
    source: `declare var inliningOrderGlobal: number;
      const shared = globalThis as unknown as { inliningOrderGlobal: number };
      shared.inliningOrderGlobal = 1;
      const change = () => { shared.inliningOrderGlobal = 5; return 0; };
      ${instance("(x: number): number[]", "(x) => [change(), x]")}
      export const result = has.f(inliningOrderGlobal);`,
    result: [0, 1],
  },
  "a variable that a callback assigns": {
    source: `let n = 1;
      ${instance("(g: () => number, x: number): number[]", "(g, x) => [g(), x]")}
      export const result = has.f(() => (n = 5), n);`,
    result: [5, 1],
  },
  "a variable that the body assigns": {
    source: `let n = 1;
      ${instance("(x: number): number[]", "(x) => [++n, x]")}
      export const result = has.f(n);`,
    result: [2, 1],
  },
  "a variable passed on to another instance's method": {
    source: `let n = 1;
      interface In { g(x: number, h: () => number): number[] }
      /** @impl In<number> */
      const inner: In = { g: (x, h) => [h(), x] };
      ${instance("(x: number, h: () => number): number[]", "(x, h) => inner.g(x, h)")}
      export const result = has.f(n, () => ++n);`,
    result: [2, 1],
  },
  "a variable that one method's body passes to another's": {
    source: `let n = 1;
      interface In { g(h: () => number, x: number, p: { x: number }): number[] }
      /** @impl In<number> */
      const inner: In = { g: (h, x, p) => [h(), x, p.x] };
      ${instance("(): number[]", "() => inner.g(() => ++n, n, { x: n })")}
      export const result = has.f();`,
    result: [2, 1, 1],
  },
  "a variable of another module, read in a function": {
    source: `import { n, change } from "./other.js";
      ${instance("(x: number): () => number", "(x) => () => x")}
      const read = has.f(n);
      change();
      export const result = [read(), n];`,
    other: `export let n = 1;
      export const change = () => { n = 2; };`,
    result: [1, 2],
  },
  "in the right operand of an operator, after the left one's method": {
    source: `import type { Numeric } from "@typesugar/std";
      import "@typesugar/std/syntax/numeric/ops";
      interface Box { v: number }
      const one: Box = { v: 1 };
      const holder = { box: { v: 4 } };
      const load = () => { holder.box = { v: 100 }; return 0; };
      /** @impl Numeric<Box> */
      const numericBox = { add: (x, y) => ({ v: load() + x.v + y.v }) } as Numeric<Box>;
      export const result = (one + one) + (one + holder.box);`,
    result: { v: 103 },
    onlyTransformed: true,
    hasNot: ["numericBox.add("],
  },
  "as the default of a destructured property": {
    source: `${BOX}${POKE}${instance("(x: number, o: Box): number", "(x, o) => { const { a = x } = poke(o); return a; }")}
      export const result = has.f(b.v, b);`,
    result: 1,
  },
  "as a default in a nested pattern with its own default": {
    source: `${BOX}${POKE}${instance("(x: number, o: Box): number", "(x, o) => { const { p: { a = x } = poke(o) } = {} as { p?: { a?: number } }; return a; }")}
      export const result = has.f(b.v, b);`,
    result: 1,
  },
  "as the default of an array's element": {
    source: `${BOX}function* writer(): Generator<number> { b.v = 9; }
      const from = writer();
      ${instance("(x: number, g: Iterable<number>): number", "(x, g) => { const [a = x] = g; return a; }")}
      export const result = has.f(b.v, from);`,
    result: 1,
  },
  "as a computed key of a pattern": {
    source: `${BOX}const poke = (o: Box): Record<number, string> => { o.v = 9; return { 1: "one", 9: "nine" }; };
      ${instance("(x: number, o: Box): string", "(x, o) => { const { [x]: a } = poke(o); return a; }")}
      export const result = has.f(b.v, b);`,
    result: "one",
  },
  "with an effect, as a computed key of a pattern": {
    source: `${BOX}const poke = (o: Box): Record<number, string> => { o.v *= 10; return { 2: "two", 11: "eleven" }; };
      ${instance("(x: number, o: Box): string", "(x, o) => { const { [x]: a } = poke(o); return a; }")}
      export const result = has.f(bump(b), b);`,
    result: "two",
  },
  "a property of an object literal, as a default": {
    source: `${BOX}${POKE}${instance("(p: { n: number }, o: Box): number", "(p, o) => { const { a = p.n } = poke(o); return a; }")}
      export const result = has.f({ n: b.v }, b);`,
    result: 1,
  },
  "as a default in a pattern that is assigned": {
    source: `${BOX}${POKE}const to: Box = { v: 0 };
      ${instance("(x: number, o: Box, t: Box): number", "(x, o, t) => (({ a: t.v = x } = poke(o)), t.v)")}
      export const result = has.f(b.v, b, to);`,
    result: 1,
  },
  "a global of the standard library": {
    source: `const page = globalThis as unknown as { scrollY: number };
      page.scrollY = 1;
      const down = () => { page.scrollY = 5; return 0; };
      ${instance("(x: number): number[]", "(x) => [down(), x]")}
      export const result = has.f(scrollY);`,
    result: [0, 1],
  },
  "written by a setter in the body": {
    source: `${BOX}${instance("(x: number, o: Box): number", "(x, o) => { const view = { set v(n: number) { o.v = n; } }; view.v = 7; return x; }")}
      export const result = has.f(b.v, b);`,
    result: 1,
  },
  "beside a callback, which keeps its parameter's type": {
    source: `import { log } from "./other.js";
      interface Mapper<F> { map<A, B>(xs: A[], f: (a: A) => B): B[] }
      /** @impl Mapper<Array> */
      const arr: Mapper<unknown> = { map: (xs, f) => { log("map"); return xs.map(f); } };
      const state = { items: [1, 2] };
      export const result = arr.map(state.items, (n) => n + 1);`,
    other: LOG,
    result: [2, 3],
    typed: true,
    hasNot: ["arr.map("],
  },
  "beside a literal, which keeps its type": {
    source: `import { log, type Level } from "./other.js";
      ${BOX}${instance("(level: Level, x: number): unknown[]", "(level, x) => [log(level), x]")}
      export const result = has.f("info", b.v);`,
    other: LOG,
    result: ["info", 1],
    typed: true,
    hasNot: ["has.f("],
  },
  "beside a literal that the body compares, with an effect of its own": {
    source: `${instance("(x: number, base: number): number", "(x, base) => (base === 10 ? x + x : x * base)")}
      const three = () => 3;
      export const result = [has.f(three(), 2)];`,
    result: [6],
    typed: true,
  },
  "beside a callback, in an object literal": {
    source: `import { log } from "./other.js";
      ${BOX}${instance("(p: { n: number }, g: (n: number) => number): unknown[]", '(p, g) => [log("info"), g(p.n)]')}
      export const result = has.f({ n: b.v + 1 }, (n) => n * 2);`,
    other: LOG,
    result: ["info", 4],
    typed: true,
    hasNot: ["has.f("],
  },
};

const keptDirect: Record<string, Case> = {
  "calls of other instances that only read": {
    source: `interface Point { x: number; y: number }
      interface Eq<A> { eq(a: A, b: A): boolean }
      /** @impl Eq<number> */
      const eqN: Eq<number> = { eq: (a, b) => a === b };
      /** @impl Eq<Point> */
      const eqP: Eq<Point> = { eq: (a, b) => eqN.eq(a.x, b.x) && eqN.eq(a.y, b.y) };
      const one = { at: { x: 1, y: 2 } }, two = { at: { x: 1, y: 2 } };
      export const result = eqP.eq(one.at, two.at);`,
    result: true,
    has: ["one.at.x === two.at.x && one.at.y === two.at.y"],
  },
  "a constant and a callback in a nested function, beside a value read late": {
    source: `${BOX}interface Has { f(y: number, w: (q: number) => number, p: { n: number }): unknown[] }
      /** @impl Has<number> */
      const has: Has = { f: (y, w, p) => [String("f"), p.n, [1, 2].map((r) => w(r) + y)] };
      const c = 8;
      export const result = [has.f(c, (q) => q + 1, { n: b.v + 1 })];`,
    result: [["f", 2, [10, 11]]],
    typed: true,
  },
  "a literal that a switch in a returning branch compares": {
    source: `${BOX}${instance("(x: number, o: Box, k: number): number", "(x, o, k) => { if (k > 0) { switch (k) { case 1: o.v = 7; break; } return o.v; } return x; }")}
      export const result = [has.f(b.v, b, 0), has.f(b.v, b, 1)];`,
    result: [1, 7],
    typed: true,
  },
  "a literal beside a value that is read twice": {
    source: `${BOX}interface Has { f(p: { n: number }, m: "a" | "b", o: Box): unknown[] }
      /** @impl Has<number> */
      const has: Has = { f: (p, m, o) => [++o.v, p.n, p.n, m === "a"] };
      export const result = [has.f({ n: b.v * 2 }, "b", b)];`,
    result: [[2, 2, 2, false]],
    typed: true,
  },
  "a read in one branch, and a call in the other": {
    source: `type Opt = { some: true; value: number } | { some: false };
      interface Has { fold(o: Opt, f: () => string, g: (n: number) => string): string; or(o: Opt, d: () => number): number }
      /** @impl Has<number> */
      const has: Has = {
        fold: (o, f, g) => (!o.some ? f() : g(o.value)),
        or: (o, d) => { if (!o.some) return d(); return o.value; },
      };
      const state: { opt: Opt } = { opt: { some: true, value: 3 } };
      export const result = [has.fold(state.opt, () => "none", (n) => n.toFixed(1)), has.or(state.opt, () => 0)];`,
    result: ["3.0", 3],
    typed: true,
    has: ["!state.opt.some ?"],
    hasNot: ["(state.opt)", "has."],
  },
  "arrays that the body spreads": {
    source: `${instance("(xs: number[], ys: number[]): number[]", "(xs, ys) => [...xs, ...ys]")}
      const make = () => [3];
      const holder = { xs: [1, 2] };
      export const result = [has.f(holder.xs, holder.xs), has.f(holder.xs, make())];`,
    result: [
      [1, 2, 1, 2],
      [1, 2, 3],
    ],
    has: ["[...holder.xs, ...holder.xs]", "[...holder.xs, ...make()]"],
  },
};

const functionArgument: Record<string, Case> = {
  "keeps its `this` in a method of the body's object": {
    source: `${instance("(x: number, g: () => number): number", "(x, g) => ({ q: 100, run() { return g(); } }).run() + x")}
      class Holder { q = 5; one() { return 1; } go() { return [has.f(this.one(), () => this.q), has.f(1, () => this.q)]; } }
      export const result = new Holder().go();`,
    result: [6, 6],
  },
  "keeps its `arguments` in a function of the body": {
    source: `${instance("(g: (n: number) => number): number[]", "(g) => [1].map(function (k) { return g(k); })")}
      function go(..._all: number[]) { return has.f((n) => arguments.length + n); }
      export const result = go(1, 2, 3, 4, 5);`,
    result: [6],
  },
  "keeps its parameter's type where a nested function passes it on": {
    source: `const run = <A, B>(o: { f: (a: A) => B }, x: A) => o.f(x);
      interface Has { map<A, B>(xs: A[][], g?: (a: A) => B): B[][]; late<A>(xs: A[], g: (a: A) => boolean): () => A[] }
      /** @impl Has<number> */
      const has: Has = { map: (xs, g) => xs.map((ys) => ys.map(g!)), late: (xs, g) => () => xs.filter((x) => run({ f: g }, x)) };
      const all = [[1, 2], [3]];
      export const result = [has.map(all, (n) => n + 1), has.late(all, (ns) => ns.length > 1)()];`,
    result: [[[2, 3], [4]], [[1, 2]]],
    typed: true,
  },
};

const SHOW = `interface Show<A> { show(a: A): string }
`;
const changedInstance: Record<string, Case> = {
  "a variable given another instance": {
    source: `${SHOW}/** @impl Show<number> */
      let showN: Show<number> = { show: (n) => "a" + n };
      showN = { show: (n) => "b" + n };
      interface W { n: number }
      /** @impl Show<W> */
      const showW: Show<W> = { show: (w) => showN.show(w.n) };
      export const result = [showN.show(1), showW.show({ n: 1 })];`,
    result: ["b1", "b1"],
  },
  "a method replaced": {
    source: `${SHOW}/** @impl Show<number> */
      const showN: Show<number> = { show: (n) => "a" + n };
      showN.show = (n) => "b" + n;
      export const result = showN.show(1);`,
    result: "b1",
  },
  "a method replaced by Object.assign": {
    source: `${SHOW}/** @impl Show<number> */
      const showN: Show<number> = { show: (n) => "a" + n };
      Object.assign(showN, { show: (n: number) => "b" + n });
      export const result = showN.show(1);`,
    result: "b1",
  },
  "a method another module's instance only names, assigned there": {
    source: `import { showN, unit } from "./other.js";
      export const result = [showN.show(1), unit];`,
    other: `${SHOW}export const unit = "u";
      let format = (n: number) => "a" + n + unit;
      format = (n: number) => "b" + n + unit;
      /** @impl Show<number> */
      export const showN: Show<number> = { show: format };`,
    result: ["b1u", "u"],
  },
  "an instance never changed": {
    source: `${SHOW}/** @impl Show<number> */
      const showN: Show<number> = { show: (n) => "a" + n };
      export const result = showN.show(1);`,
    result: "a1",
    hasNot: ["showN.show("],
  },
};

/** The body needs a function around it: it has a statement before its `return`. */
const TWO_STATEMENTS = "(x) => { const y = x; return [y]; }";
const awaiting = (type: string, arg: string, body = TWO_STATEMENTS): string =>
  `const id = async <A>(a: A): Promise<A> => a;
  ${instance(`(x: ${type}): unknown[]`, body)}
  export const result = (async () => has.f(${arg}))();`;
/** `result` is what the generator `body` returns when each `yield` is given ten times its operand. */
const generated = (body: string, type = "(x: number): unknown[]", f = TWO_STATEMENTS): string =>
  `${instance(type, f)}
  const drive = (g: Generator<number, unknown, number>): unknown => {
    let step = g.next();
    while (!step.done) step = g.next(step.value * 10);
    return step.value;
  };
  export const result = drive((function* (): Generator<number, unknown, number> { ${body} })());`;
const PAIR = `import type { Numeric } from "@typesugar/std";
  import "@typesugar/std/syntax/numeric/ops";
  interface Box { v: number }
  const box = async (v: number): Promise<Box> => ({ v });
`;

const suspendingArgument: Record<string, Case> = {
  "`await`": {
    source: awaiting("number", "await id(5)"),
    result: [5],
    typed: true,
    hasNot: ["has.f("],
  },
  "`await` where the body needs no function": {
    source: awaiting("number", "await id(5)", "(x) => [x]"),
    result: [5],
    has: ["async () => [(await id(5))]"],
  },
  "`await` where the body returns early": {
    source: awaiting(
      "number",
      "await id(5)",
      "(x) => { const y = x; if (y === 0) return []; return [y]; }"
    ),
    result: [5],
    hasNot: ["has.f("],
  },
  "`await` in the condition of an early return": {
    source: awaiting(
      "number",
      "await id(5)",
      "(x) => { if (x === 0) return []; const y = 1; return [y]; }"
    ),
    result: [1],
    has: ["(await id(5)) === 0 ?"],
  },
  "`await` in a value with type arguments": {
    source: awaiting(
      "(n: number) => number",
      "(await id(<T,>(n: T): T => n))<number>",
      "(x) => { const y = x; return [y(5)]; }"
    ),
    result: [5],
    typed: true,
    hasNot: ["has.f("],
  },
  "a parameter the body gives type arguments": {
    source: `const same = <T,>(n: T): T => n;
      ${instance("(g: <T>(n: T) => T): unknown[]", "(g) => { const y = g<number>; return [y(5)]; }")}
      export const result = has.f(same);`,
    result: [5],
  },
  "`await` in an object literal": {
    source: awaiting("{ a: number }", "{ a: await id(5) }"),
    result: [{ a: 5 }],
  },
  "`await` in an object literal the body reads by property": {
    source: awaiting(
      "{ a: number; b: number }",
      "{ a: await id(5), b: 1 }",
      "(x) => { const y = x.b; return [x.a, y]; }"
    ),
    result: [5, 1],
  },
  "`await` in a computed key": {
    source: awaiting("Record<string, unknown>", '{ [await id("k")]: 1 }'),
    result: [{ k: 1 }],
  },
  "`await` in an array": {
    source: awaiting("number[]", "[await id(5)]"),
    result: [[5]],
  },
  "a property of an awaited value": {
    source: awaiting("number", "(await id({ a: 5 })).a"),
    result: [5],
  },
  "`await` in a template": {
    source: awaiting("string", "`n${await id(5)}`"),
    result: ["n5"],
  },
  "`await` in a branch": {
    source: awaiting("number", "id.length > 0 ? await id(5) : 0"),
    result: [5],
  },
  "`await` in the `extends` of a class": {
    source: awaiting(
      "new () => { v: number }",
      "class extends (await id(class { v = 5 })) {}",
      "(x) => { const y = new x(); return [y.v]; }"
    ),
    result: [5],
  },
  "a body that can't be flattened stays a call, whose arguments keep their types": {
    source: `const use = (k: "a" | "b"): number => k.length;
      ${instance('(x: number, g: (n: number) => number, k: "a" | "b"): number', "(x, g, k) => { if (x > 0) { const y = g(x); if (y > 9) return y; } return use(k); }")}
      export const result = has.f(10, (n) => n + 1, "a");`,
    result: 11,
    typed: true,
    has: ["has.f("],
  },
  "an interface in the body that extends a type with a parameter's name": {
    source: `interface x { a: number }
      ${instance("(x: number): number", "(x) => { interface Q extends x { b: number } const y: Q = { a: x, b: 1 }; return y.a + y.b; }")}
      export const result = has.f(5);`,
    result: 6,
    typed: true,
  },
  "`await` in the name of a class member": {
    source: awaiting(
      "new () => Record<string, number>",
      'class { [k: string]: number; [await id("k")] = 5; }',
      "(x) => { const y = new x(); return [y.k]; }"
    ),
    result: [5],
  },
  "a class without one, beside a function whose parameter keeps its type": {
    source: `interface Parts { c: new () => { v: number }; g: (n: number) => number; k: "a" }
      const use = (p: Parts): number => p.g(new p.c().v);
      ${instance("(x: Parts): number", "(x) => { const y = use(x); return y; }")}
      export const result = has.f({ c: class { v = 5; }, g: (n) => n + 1, k: "a" });`,
    result: 6,
    typed: true,
    hasNot: ["has.f("],
  },
  "`await` in the argument of an inlined call that is an argument": {
    source: awaiting("unknown", "has.f(await id(5))"),
    result: [[5]],
    hasNot: ["has.f("],
  },
  "`await` beside a function, whose parameter keeps its type": {
    source: `const id = async <A>(a: A): Promise<A> => a;
      ${instance("(x: number, g: (n: number) => number): number", "(x, g) => { const y = x; return g(y); }")}
      export const result = (async () => has.f(await id(5), (n) => n + 1))();`,
    result: 6,
    typed: true,
    hasNot: ["has.f("],
  },
  "`await` beside a function with a class in it": {
    source: `const id = async <A>(a: A): Promise<A> => a;
      ${instance("(x: number, g: () => { v: number }): number", "(x, g) => { const y = x; return y + g().v; }")}
      export const result = (async () => has.f(await id(5), () => new (class { v = 1; })()))();`,
    result: 6,
    hasNot: ["has.f("],
  },
  "two of them, in order": {
    source: `const log: number[] = [];
      const id = async (n: number): Promise<number> => (log.push(n), n);
      ${instance("(x: number, y: number): unknown[]", "(x, y) => { const z = [y, x]; return [...z, ...log]; }")}
      export const result = (async () => has.f(await id(1), await id(2)))();`,
    result: [2, 1, 1, 2],
    hasNot: ["has.f("],
  },
  "`await` after a property that changes while it waits": {
    source: `${BOX}const later = async (): Promise<number> => bump(b);
      ${instance("(x: number, y: number): unknown[]", "(x, y) => { const z = y; return [x, z]; }")}
      export const result = (async () => [...has.f(b.v, await later()), b.v])();`,
    result: [1, 2, 2],
  },
  "`await` that the body reads after it writes": {
    source: `${BOX}const id = async <A>(a: A): Promise<A> => a;
      ${instance("(x: number, y: number, o: Box): number[]", "(x, y, o) => [bump(o), x, y]")}
      export const result = (async () => [0, has.f(b.v, await id(5), b)])();`,
    result: [0, [2, 1, 5]],
    hasNot: ["has.f("],
  },
  "`await` of a nested function stays with it": {
    source: `const id = async (n: number): Promise<number> => n;
      interface Has { f(x: () => Promise<number>): () => Promise<number> }
      /** @impl Has<number> */
      const has: Has = { f: (x) => { const y = x; return y; } };
      export const result = has.f(async () => await id(5))();`,
    result: 5,
    has: ["const y = (async () => await id(5));"],
  },
  "`yield`": {
    source: generated("return has.f(yield 1);"),
    result: [10],
    hasNot: ["has.f("],
  },
  "`yield` deeper in the argument": {
    source: generated("return has.f(1 + (yield 1));"),
    result: [11],
    hasNot: ["has.f("],
  },
  "`yield*`": {
    source: `function* two(): Generator<number, number, number> { return (yield 1) + (yield 2); }
      ${generated("return has.f(yield* two());")}`,
    result: [30],
    hasNot: ["has.f("],
  },
  "`yield` of a nested generator stays with it": {
    source: generated(
      "return has.f(function* () { yield 1; });",
      "(x: () => Iterable<number>): unknown[]",
      "(x) => { const y = x; return [...y()]; }"
    ),
    result: [1],
    has: ["const y = (function* () {"],
  },
  "`await` and `yield` in an async generator": {
    source: `const id = async <A>(a: A): Promise<A> => a;
      ${instance("(x: number, y: number): unknown[]", "(x, y) => { const z = x + y; return [z]; }")}
      export const result = (async () => {
        const g = (async function* (): AsyncGenerator<number, unknown, number> {
          return has.f(await id(5), yield 1);
        })();
        await g.next();
        return (await g.next(7)).value;
      })();`,
    result: [12],
    hasNot: ["has.f("],
  },
  "in a function specialized for an instance": {
    source: `const id = async <A>(a: A): Promise<A> => a;
      ${instance("(x: number): unknown[]", TWO_STATEMENTS)}
      async function twice(n: number, h: Has): Promise<unknown[]> {
        return [...h.f(await id(n)), ...h.f(await id(n + 1))];
      }
      export const result = twice(5, has);`,
    result: [5, 6],
  },
  "in the loop of a `for await`": {
    source: `async function* two(): AsyncGenerator<number> { yield 1; yield 2; }
      const id = async <A>(a: A): Promise<A> => a;
      ${instance("(x: number): unknown[]", TWO_STATEMENTS)}
      export const result = (async () => {
        const all: unknown[] = [];
        for await (const n of two()) all.push(has.f(await id(n)));
        return all;
      })();`,
    result: [[1], [2]],
    hasNot: ["has.f("],
  },
  "the operands of an operator": {
    source: `${PAIR}/** @impl Numeric<Box> */
      const numericBox = { add: (x, y) => { const v = x.v + y.v; return { v }; } } as Numeric<Box>;
      export const result = (async () => (await box(1)) + (await box(2)))();`,
    result: { v: 3 },
    onlyTransformed: true,
    hasNot: ["numericBox.add("],
  },
  "the operands of an operator that reads each twice": {
    source: `${PAIR}/** @impl Numeric<Box> */
      const numericBox = { add: (x, y) => ({ v: x.v * x.v + y.v * y.v }) } as Numeric<Box>;
      export const result = (async () => [(await box(1)) + (await box(2))])();`,
    result: [{ v: 5 }],
    onlyTransformed: true,
    hasNot: ["numericBox.add("],
  },
};

const groups: Record<string, Record<string, Case>> = {
  "an argument the body reads after it is written": readLate,
  "an ordinary call is substituted as it was": keptDirect,
  "a function given as an argument": functionArgument,
  "an instance that changes": changedInstance,
  "an argument with `await` or `yield` of the caller's": suspendingArgument,
};
const cases = Object.values(groups).flatMap((group) => Object.values(group));

let dir: string;
let program: ts.Program;
const fileOf = (c: Case, name: string): string => path.join(dir, `c${cases.indexOf(c)}`, name);

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "inlining-order-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const c of cases) {
    fs.mkdirSync(path.dirname(fileOf(c, "main.ts")));
    fs.writeFileSync(fileOf(c, "main.ts"), c.source);
    if (c.other) fs.writeFileSync(fileOf(c, "other.ts"), c.other);
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  program = ts.createProgram(
    cases.map((c) => fileOf(c, "main.ts")),
    options,
    ts.createCompilerHost(options, true)
  );
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** `result`, from running `main` and the module it imports. */
function run(main: string, other: string | undefined): unknown {
  const load = (source: string): Record<string, unknown> => {
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    new Function("exports", "require", outputText)(exports, () => load(other ?? ""));
    return exports;
  };
  return load(main).result;
}

function typeErrors(code: string, fileName: string): string[] {
  fs.writeFileSync(fileName, code);
  const output = ts.createProgram([fileName], program.getCompilerOptions(), undefined, program);
  return output
    .getSemanticDiagnostics(output.getSourceFile(fileName))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
}

describe.each(Object.keys(groups))("%s", (group) => {
  it.each(Object.keys(groups[group]))("%s", async (name) => {
    const c = groups[group][name];
    const other =
      c.other && transformCode(c.other, { program, fileName: fileOf(c, "other.ts") }).code;
    const { code, diagnostics } = transformCode(c.source, {
      program,
      fileName: fileOf(c, "main.ts"),
    });
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    if (!c.onlyTransformed) expect(await run(c.source, c.other)).toEqual(c.result);
    expect(await run(code, other), code).toEqual(c.result);
    const use = code.slice(code.indexOf("const result"));
    for (const text of c.has ?? []) expect(use).toContain(text);
    for (const text of c.hasNot ?? []) expect(use).not.toContain(text);
    if (c.typed) expect(typeErrors(code, fileOf(c, "output.ts"))).toEqual([]);
  });
});
