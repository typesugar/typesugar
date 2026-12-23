/**
 * A call that breaks a `requires` is an error (PEP-069 Wave 6), through the real
 * transformer.
 *
 * Each case has a function `f` with one call to look at. A `BROKEN` one is an
 * error, and `f(...args)` throws. A `QUIET` one is not: the code is right, or
 * whether it is can't be told. The fault to avoid is an error on correct code.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import {
  contractsReportFor,
  defineTaggedTemplateMacro,
  globalRegistry,
  type CallSiteCounts,
} from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

// By its name alone, a template of `lazily` may be this macro's.
globalRegistry.register(
  defineTaggedTemplateMacro({ name: "lazily", module: "lazily-pkg", expand: (_ctx, node) => node })
);

const HEADER = `import "@typesugar/contracts/syntax";
import { contract } from "@typesugar/contracts";
import { comptime } from "@typesugar/macros";
import type { Finite, Positive, Vec } from "@typesugar/type-system";
import { abs, below, clamp, even, fail, later, named, percent, percent as share, room, Range } from "./lib.js";
import * as lib from "./lib.js";
import { again } from "./barrel.js";
interface Box { n: number }
`;

const LIB = `import "@typesugar/contracts/syntax";
import { contract } from "@typesugar/contracts";
export function clamp(x: number, lo: number, hi: number): number {
  requires: { lo <= hi; }
  if (x < lo) return lo;
  return x > hi ? hi : x;
}
export function percent(n: number): number { requires: { (n >= 0 && n <= 100, "a percentage is from 0 to 100"); } return n / 100; }
export function below(n: number): number { requires: { n < 0; } return n; }
export function abs(n: number): number { ensures: { result >= 0; } return Math.abs(n); }
export function named(s: string): number { requires: { s.length > 0; } return s.length; }
export function room(xs: readonly number[]): number { requires: { xs.length > 0; } return xs[0]; }
@contract
export function even(n: number): number { requires: { n % 2 === 0; } return n / 2; }
export async function later(n: number): Promise<number> { requires: { n > 0; } return n; }
export function fail(): never { throw new Error("fail"); }
export class Range {
  constructor(readonly lo: number, readonly hi: number) {}
  static of(lo: number, hi: number): Range { requires: { lo <= hi; } return new Range(lo, hi); }
  up(n: number): number { requires: { n > 0; } return n; }
}
`;

interface Case {
  /** Declarations before `f`. */
  readonly before?: string;
  /** Text after `function f`. */
  readonly f: string;
  /** More files, by name. */
  readonly files?: Record<string, string>;
  /** For a broken call, arguments that reach it. For a quiet one, arguments that `f` returns for. */
  readonly args?: readonly unknown[];
  readonly header?: string;
}

const BROKEN: Record<string, Case> = {
  "literal arguments": { f: `(n: number): number { return clamp(n, 100, 0); }`, args: [1] },
  "constants of the file": {
    before: `const MAX = 100; const MIN = 0;`,
    f: `(n: number): number { return clamp(n, MAX, MIN); }`,
    args: [1],
  },
  "constants of the function": {
    f: `(n: number): number { const lo = 5; const hi = -5; return clamp(n, lo, hi); }`,
    args: [1],
  },
  "one half of an &&": { f: `(): number { return percent(-1); }`, args: [] },
  "the other half": { f: `(): number { return percent(101); }`, args: [] },
  NaN: { f: `(): number { return percent(NaN); }`, args: [] },
  "after a function that never returns, or a promise that is rejected": {
    f: `(n: number): unknown { if (n >= 0) fail(); void (async () => { await Promise.reject(new Error("x")); clamp(1, 1, 0); })().catch(() => {}); return percent(n); }`,
    args: [-1],
  },
  "after a method that never returns": {
    before: `class Exit { now(): never { throw new Error("x"); } }`,
    f: `(n: number): number { if (n >= 0) new Exit().now(); return percent(n); }`,
    args: [-1],
  },
  "after a function value declared to return never": {
    before: `const stop: () => never = () => { throw new Error("x"); };`,
    f: `(n: number): number { if (n >= 0) stop(); return percent(n); }`,
    args: [-1],
  },
  "an empty string": { f: `(): number { return named(""); }`, args: [] },
  "a loop's element, though an array may have holes": {
    f: `(ss: string[]): number { for (const s of ss) { if (s.trim() === "" && s === "") return named(s); } return 1; }`,
    args: [["a", ""]],
  },
  "arithmetic, and a decorated function": { f: `(): number { return even(3); }`, args: [] },
  "a comptime value": {
    f: `(n: number): number { return clamp(n, comptime(() => 100), 0); }`,
    args: [1],
  },
  "a refined parameter": { f: `(n: Positive): number { return below(n); }`, args: [1] },
  "an element of a frozen array of refined values, after other calls": {
    f: `(v: Vec<Positive, number>): number { let s = 0; for (const n of v) { s += abs(n); s += below(n); } return s; }`,
    args: [[1]],
  },
  "what another function ensures": {
    f: `(n: number): number { const v = abs(n); return below(v); }`,
    args: [1],
  },
  "arguments the wrong way round, with the names of the parameters": {
    f: `(lo: number, hi: number): number { if (lo < hi) return clamp(1, hi, lo); return 0; }`,
    args: [1, 2],
  },
  "the function's own requires": {
    f: `(n: number): number { requires: { n > 200; } return percent(n); }`,
    args: [201],
  },
  "an assert before it": {
    f: `(n: number): number { assert: { n > 200; } return percent(n); }`,
    args: [201],
  },
  "a branch": {
    f: `(n: number): number { if (n > 100) return percent(n); return 0; }`,
    args: [101],
  },
  "an else branch": {
    f: `(n: number): number { if (n >= 0) { return 1; } else { return percent(n); } }`,
    args: [-1],
  },
  "after a guard": {
    f: `(n: number): number { if (n <= 100) return 0; return percent(n); }`,
    args: [NaN],
  },
  "a conditional expression": {
    f: `(n: number): number { return n > 100 ? percent(n) : 0; }`,
    args: [101],
  },
  "the right of an &&": {
    f: `(n: number): boolean { return n > 100 && percent(n) > 0; }`,
    args: [101],
  },
  "the right of an ||": {
    f: `(n: number): boolean { return !(n > 100) || percent(n) > 0; }`,
    args: [101],
  },
  "a case": {
    f: `(n: number): number { switch (n) { case 200: return percent(n); default: return 0; } }`,
    args: [200],
  },
  "a default": {
    before: `function not5(n: number): number { requires: { n === 5; } return n; }`,
    f: `(n: number): number { switch (n) { case 5: return 0; default: return not5(n); } }`,
    args: [6],
  },
  "inside an expression": {
    f: `(n: number): string { return \`\${[{ v: 1 + clamp(n, 100, 0) }].length}\`; }`,
    args: [1],
  },
  "an argument of another call": {
    f: `(n: number): number { return abs(clamp(n, 100, 0)); }`,
    args: [1],
  },
  "a callback": {
    f: `(n: number): number[] { return [n].map((x) => clamp(x, 100, 0)); }`,
    args: [1],
  },
  "a callback that uses what is known outside it": {
    f: `(n: number): number[] { if (!(n > 100)) return []; return [1].map(() => percent(n)); }`,
    args: [101],
  },
  "a function made in the function": {
    f: `(n: number): number { return inner(); function inner(): number { return clamp(n, 100, 0); } }`,
    args: [1],
  },
  "a default value": { f: `(n = percent(-1)): number { return n; }`, args: [] },
  "a method of a class": {
    before: `class K { m(n: number): number { return clamp(n, 100, 0); } }`,
    f: `(n: number): number { return new K().m(n); }`,
    args: [1],
  },
  "a field of a class": {
    before: `class K { v = percent(-1); }`,
    f: `(): number { return new K().v; }`,
    args: [],
  },
  "a static method": { f: `(): Range { return Range.of(2, 1); }`, args: [] },
  "a renamed import": { f: `(): number { return share(-1); }`, args: [] },
  "a re-export": { f: `(): number { return again(-1); }`, args: [] },
  "a function of the file": {
    before: `function g(n: number): number { requires: { n > 0; } return n; }`,
    f: `(): number { return g(0); }`,
    args: [],
  },
  "a function of the file, declared after it": {
    f: `(): number { return g(0); } function g(n: number): number { requires: { n > 0; } return n; }`,
    args: [],
  },
  "a call of itself": {
    f: `(n: number): number { requires: { n > 0; } return n === 1 ? f(0) : 1; }`,
    args: [1],
  },
  "inside a loop": {
    f: `(n: number): number { let s = 0; for (let i = 0; i < 2; i++) { s += clamp(n, 100, 0); } return s; }`,
    args: [1],
  },
  "after a loop that a break leaves": {
    f: `(n: number): number { for (;;) { if (n > 0) break; n++; } return percent(-1); }`,
    args: [1],
  },
  "after a block that a labelled break leaves": {
    f: `(n: number): number { out: { if (n > 0) break out; return 0; } return percent(-1); }`,
    args: [1],
  },
  "an argument with an effect beside it": {
    before: `let count = 0;`,
    f: `(): number { return clamp(count++, 100, 0); }`,
    args: [],
  },
  "a condition whose || has no true side": {
    before: `function out(n: number): number { requires: { n < 0 || n > 10; } return n; }`,
    f: `(n: number): number { if (n >= 0 && n <= 10) return out(n); return 0; }`,
    args: [5],
  },
  "a part after one that can't be read": {
    before: `function g(n: number, lo: number): number { requires: { Number.isInteger(n % 2) && lo > 0; } return n; }`,
    f: `(n: number): number { let m = n; m++; return g(m, 0); }`,
    args: [1],
  },
  "facts with an ||": {
    f: `(n: number): number { if (n < 0 || n > 100) return percent(n); return 0; }`,
    args: [-1],
  },
};

/** Broken too, but nothing is thrown at the one who calls `f`. */
const BROKEN_UNSEEN: Record<string, Case> = {
  "an async function": { f: `(): Promise<number> { return later(0); }` },
  "inside a try": { f: `(): number { try { return percent(-1); } catch { return 0; } }` },
};

const QUIET: Record<string, Case> = {
  // --- a call that returns, whatever its type is --------------------------------------
  "a generic call that is never by inference": {
    before: `function last<T>(xs: T[]): T { return xs[xs.length - 1]; }`,
    f: `(n: number): number { if (n >= 0) { const x = last([]); } return percent(n); }`,
    args: [5],
  },
  "a wrapper that catches what its argument throws": {
    before: `function quietly<T>(run: () => T): T | undefined { try { return run(); } catch { return undefined; } } function caught<T>(run: () => T): T { try { return run(); } catch { return undefined as T; } }`,
    f: `(n: number): number { if (n >= 0) { quietly(() => fail()); caught(() => fail()); } return percent(n); }`,
    args: [5],
  },
  "a promise that is never by inference": {
    before: `function last<T>(xs: T[]): T { return xs[xs.length - 1]; } async function given<T>(x: T): Promise<T> { return x; }`,
    f: `(n: number): unknown { return (async () => { if (n >= 0) { await given(last([])); await Promise.resolve(last([])); } return percent(n); })(); }`,
    args: [5],
  },
  "a function whose never is inferred": {
    before: `function last<T>(xs: T[]): T { return xs[xs.length - 1]; } const none = () => last([]); class Stack<T> { pop(): T { return undefined as T; } }`,
    f: `(n: number): number { if (n >= 0) { none(); new Stack<never>().pop(); } return percent(n); }`,
    args: [5],
  },
  "after a function whose body only throws": {
    before: `const stop = (m: string) => { throw new Error(m); }; const later = async () => { for (;;) { if (Date.now() > 0) throw new Error("x"); } };`,
    f: `(n: number): unknown { if (!(n >= 0)) stop("x"); void (async () => { if (n > 100) { await later(); clamp(1, 1, 0); } })(); return n >= 0 ? percent(n) : percent(-1); }`,
    args: [5],
  },
  // --- -0 is 0 -------------------------------------------------------------------------
  "a constant -0": {
    before: `const Z = -0; function zero(n: number): number { requires: { n === 0; } return n; } function bit(n: number): number { requires: { n === 0 || n === 1; } return n; }`,
    f: `(n: number): number { if (n === -0) return zero(n); switch (n) { case -0: return bit(n); default: return zero(Z) + bit(Z); } }`,
    args: [5],
  },
  "0 to a negative power": {
    before: `function g(n: number): number { requires: { n ** -1 < 0; } return 1; }`,
    f: `(n: number): number { return n === 0 ? g(n) : 1; }`,
    args: [-0],
  },
  // --- what changes before the call, or where it is made ----------------------------------
  "a function of one case, called from another": {
    f: `(n: number): number { switch (n) { case 200: function g(): number { return percent(n); } return 0; default: return g(); } }`,
    args: [5],
  },
  "the condition of a for, after its body": {
    f: `(n: number): number { let m = 0; if (n > m) { for (; (m > 100 ? percent(n) : 1) === 1; ) m = 200; } return m; }`,
    args: [50],
  },
  "a closure, once an object it compares has changed": {
    f: `(n: number, k: number, b: Box): number { if (!(n > b.n)) return 0; const g = (): number => { if (b.n > n) { } else if (k > 0) { return 1; } return clamp(1, 1, k); }; b.n = 200; return g(); }`,
    args: [50, 5, { n: 0 }],
  },
  "a function that a macro leaves out": {
    before: `import { cfgAttr } from "@typesugar/macros"; @cfgAttr("nope") function gone(): number { return percent(-1); }`,
    f: `(): number { return 1; }`,
    args: [],
  },
  "a call in a template that a macro may rewrite": {
    before: `type Tag = (s: TemplateStringsArray, ...of: unknown[]) => number; const one: Tag = () => 1; const lazily: Tag & { readonly one: Tag } = Object.assign((() => 1) as Tag, { one });`,
    f: "(): number { return lazily`${() => percent(-1)}` + lazily.one`${() => percent(-1)}` + lazily.one!`${() => percent(-1)}`; }",
    args: [],
  },
  // --- the condition holds, or may ---------------------------------------------------
  "literals that meet it": { f: `(n: number): number { return clamp(n, 0, 100); }`, args: [1] },
  "the edge": { f: `(): number { return percent(0) + percent(100) + clamp(1, 5, 5); }`, args: [] },
  "nothing known": { f: `(n: number, k: number): number { return clamp(1, n, k); }`, args: [1, 2] },
  "a guard for it": {
    f: `(n: number, k: number): number { if (n > k) return 0; return clamp(1, n, k); }`,
    args: [1, 2],
  },
  "a guard that leaves one value": {
    f: `(lo: number, hi: number): number { if (lo <= hi) return clamp(1, hi, lo); return 0; }`,
    args: [1, 1],
  },
  "the names of the parameters, for other things": {
    f: `(lo: number, hi: number): number { if (lo > hi) return clamp(1, hi, lo); return 0; }`,
    args: [2, 1],
  },
  "a value too big for its fraction to count": {
    before: `function g(x: number): number { requires: { x + 1e20 <= 1e20; } return x; }`,
    f: `(x: Positive): number { return g(x); }`,
    args: [1],
  },
  "a sum that rounds": {
    before: `function g(x: number, y: number): number { requires: { x + y > x; } return x; }`,
    f: `(x: Positive, y: Positive): number { return g(x, y) + g(1, 2); }`,
    args: [1, 1],
  },
  "decimals that round up to it": {
    before: `function g(x: number, y: number): number { requires: { x + y !== 0.3; } return x; }`,
    f: `(): number { return g(0.1, 0.2); }`,
    args: [],
  },
  "-0": {
    before: `function g(n: number): number { requires: { 1 / n < 0; } return n; }`,
    f: `(n: number): number { if (n === 0) return g(n); return 1; }`,
    args: [-0],
  },
  "== and null": {
    before: `function g(n: number | null | undefined): number { requires: { n == null; } return 1; }`,
    f: `(): number { return g(undefined) + g(null); }`,
    args: [],
  },
  "one of several values": {
    f: `(n: number): number { switch (n) { case 5: case 300: return percent(n); default: return 0; } }`,
    args: [5],
  },
  "a case that is fallen into": {
    f: `(n: number, k: number): number { switch (n) { case 5: k = 5; case 300: return percent(n); default: return 0; } }`,
    args: [5, 1],
  },
  "a condition that asks for a type": {
    before: `function g(n: number): number { requires: { typeof n === "number"; } return n; }`,
    f: `(n: number): number { return g(n); }`,
    args: [1],
  },
  // --- the value has changed, or may have ------------------------------------------------
  "a parameter that is assigned": {
    f: `(n: number): number { if (n > 100) n = 100; if (n < 0) n = 0; return percent(n); }`,
    args: [200],
  },
  "a parameter that is assigned after a guard": {
    f: `(n: number): number { if (n > 100) { n = 5; return percent(n); } return 0; }`,
    args: [200],
  },
  "a let that is assigned": {
    f: `(n: number): number { let lo = 100; lo = 0; return clamp(n, lo, 5); }`,
    args: [1],
  },
  "a let that a loop changes": {
    f: `(): number { let i = 200; while (i > 100) i--; return percent(i); }`,
    args: [],
  },
  "a let that a closure changes": {
    f: `(): number { let i = 200; const down = () => { i = 5; }; down(); return percent(i); }`,
    args: [],
  },
  "a parameter that an argument assigns": {
    f: `(n: number): number { if (n > 100) return clamp((n = 5), n, 100); return 0; }`,
    args: [200],
  },
  "a parameter assigned later in the loop": {
    f: `(n: number): number { let s = 0; for (let i = 0; i < 2; i++) { if (i === 1) s = percent(n); n = 5; } return s; }`,
    args: [200],
  },
  "a parameter that a closure assigns": {
    f: `(n: number): number { const g = () => percent(n); if (n > 100) { n = 5; return g(); } return 0; }`,
    args: [200],
  },
  // `n` is 50 and never changes. What it was compared with does.
  "what an argument was compared with, assigned in the same expression": {
    f: `(n: number): number { let m = 0; if (n > m) return (m = 200) > 0 && m > 100 ? percent(n) : 0; return 0; }`,
    args: [50],
  },
  "what an argument was compared with, assigned before a comma": {
    f: `(n: number): number { let m = 0; return n > m ? ((m = 200), m > 100 ? percent(n) : 0) : 0; }`,
    args: [50],
  },
  "what an argument was compared with, assigned between two conditions": {
    f: `(n: number, b: Box): boolean { return n > b.n && (b.n = 200) > 0 && b.n > 100 && percent(n) > 0; }`,
    args: [50, { n: 0 }],
  },
  "what an argument was compared with, assigned in the loop": {
    f: `(n: number): number { let m = 0; if (n > m) { while ((m > 100 ? percent(n) : 1) === 1) m = 200; } return m; }`,
    args: [50],
  },
  "what an argument was compared with, assigned before a callback runs": {
    f: `(n: number, b: Box): number { if (!(n > b.n)) return 0; const g = () => (b.n > 100 ? percent(n) : 0); b.n = 200; return g(); }`,
    args: [50, { n: 0 }],
  },
  "a property that something else may set": {
    before: `const reset = (b: Box): void => { b.n = 5; };`,
    f: `(b: Box): number { if (b.n > 100) { reset(b); return percent(b.n); } return 0; }`,
    args: [{ n: 200 }],
  },
  "a property read in a callback": {
    f: `(b: Box): number { if (!(b.n > 100)) return 0; const g = () => percent(b.n); b.n = 5; return g(); }`,
    args: [{ n: 200 }],
  },
  "a list that is filled": {
    f: `(): number { const xs: number[] = []; xs.push(1); return room(xs); }`,
    args: [],
  },
  // --- the call doesn't run -------------------------------------------------------------
  "after a return": { f: `(): number { return 1; return percent(-1); }`, args: [] },
  "after a throw": {
    f: `(n: number): number { if (n > 0) return 1; throw new Error(); return percent(-1); }`,
    args: [1],
  },
  "after both branches return": {
    f: `(n: number): number { if (n > 0) { return 1; } else { return 2; } return percent(-1); }`,
    args: [1],
  },
  "after a switch that returns": {
    f: `(n: number): number { switch (n) { case 1: return 1; default: return 2; } return percent(-1); }`,
    args: [1],
  },
  "after a loop without an end": {
    f: `(n: number): number { while (true) { if (n > 0) return 1; n++; } return percent(-1); }`,
    args: [1],
  },
  "after a function that never returns": {
    f: `(n: number): number { if (n > 0) return 1; fail(); return percent(-1); }`,
    args: [1],
  },
  "with an argument that never returns": {
    f: `(n: number): number { if (n > 0) return 1; return clamp(fail(), 100, 0); }`,
    args: [1],
  },
  "after a try that returns": {
    f: `(): number { try { return 1; } finally { abs(1); } return percent(-1); }`,
    args: [],
  },
  "in a branch for false": {
    f: `(): number { if (false) return percent(-1); return 1; }`,
    args: [],
  },
  "in a branch for a constant": {
    before: `const DEBUG = false;`,
    f: `(): number { if (DEBUG) return percent(-1); return 1; }`,
    args: [],
  },
  "in a branch for a comparison of constants": {
    before: `const LEVEL: number = 1;`,
    f: `(): number { if (LEVEL > 2) return percent(-1); return 1; }`,
    args: [],
  },
  "where two guards contradict each other": {
    f: `(n: number): number { if (n > 5) { if (n < 3) return percent(-1); } return 1; }`,
    args: [6],
  },
  "where a guard contradicts a type": {
    f: `(n: Positive): number { if (n < 0) return percent(-1); return 1; }`,
    args: [1],
  },
  "where a guard contradicts a callee's ensures": {
    f: `(n: number): number { const v = abs(n); if (v < 0) return percent(v); return 1; }`,
    args: [1],
  },
  "after a callee whose ensures can't be met": {
    before: `function none(n: number): number { ensures: { result > 1; result < 0; } return n; }`,
    f: `(n: number): number { if (n > 0) return 1; const v = none(n); return below(v); }`,
    args: [1],
  },
  "where a requires contradicts a type": {
    before: `function never(n: Positive): number { requires: { n < 0; } return percent(-1); }`,
    f: `(): number { return never.length; }`,
    args: [],
  },
  "the right of false &&": {
    f: `(): boolean { return false && percent(-1) > 0; }`,
    args: [],
  },
  "in a case for another value": {
    before: `const KIND: number = 1;`,
    f: `(): number { switch (KIND) { case 2: return percent(-1); default: return 1; } }`,
    args: [],
  },
  "in a function made where nothing gets to": {
    f: `(): () => number { return () => 1; const g = () => percent(-1); return g; }`,
    args: [],
  },
  // --- what is called, or with what, can't be told ----------------------------------------
  "a default used": {
    before: `function g(n: number, lo = 5): number { requires: { lo > n; } return n; }`,
    f: `(): number { return g(1); }`,
    args: [],
  },
  "a spread argument": {
    f: `(): number { const xs: [number, number] = [1, 2]; return clamp(100, ...xs); }`,
    args: [],
  },
  "a rest parameter": {
    before: `function g(...ns: number[]): number { requires: { ns.length > 0; } return ns[0]; }`,
    f: `(): number { return g(1); }`,
    args: [],
  },
  "a method that a subclass may replace": {
    before: `class Loose extends Range { up(n: number): number { return n; } }`,
    f: `(): number { const r: Range = new Loose(1, 2); return r.up(0); }`,
    args: [],
  },
  "a function in a let": {
    f: `(): number { let g = percent; g = (n) => n; return g(-1); }`,
    args: [],
  },
  "a parameter with the name of the function": {
    f: `(percent: (n: number) => number): number { return percent(-1); }`,
    args: [(n: number) => n],
  },
  "an argument with a type that is not true": {
    f: `(s: string): number { return percent(s as unknown as number); }`,
    args: ["5"],
  },
  "a parameter that the callee assigns through arguments": {
    before: `function g(n: number, ...more: number[]): number { requires: { n > 0 || more.length > 0; } return n; }`,
    f: `(): number { return g(0, 1); }`,
    args: [],
  },
  "a condition about something else": {
    before: `let least = 5; const lower = () => { least = 0; };\nfunction g(n: number): number { requires: { n >= least; } return n; }`,
    f: `(): number { lower(); return g(1); }`,
    args: [],
  },
  "a function whose file does not import the label": {
    files: { "plain.ts": `export function g(n: number): number { requires: (n > 0); return n; }` },
    before: `import { g } from "./plain.js";`,
    f: `(): number { return g(0); }`,
    args: [],
  },
  "a function that opts out": {
    before: `function g(n: number): number { "use no typesugar"; requires: (n > 0); return n; }`,
    f: `(): number { return g(0); }`,
    args: [],
  },
  "a caller that opts out": {
    f: `(n: number): number { "use no typesugar"; if (n > 0) return 1; return percent(-1); }`,
    args: [1],
  },
  "a declaration that another macro may rewrite": {
    // The typeclass is in a file of its own: no call is judged where one is declared.
    files: {
      "low.ts": `/** @typeclass */ export interface Low<A> { low(a: A): number; least: number }`,
    },
    before: `import { type Low } from "./low.js";
/** @impl Low<number> */ const lowNumber: Low<number> = { low: () => percent(-1), least: percent(-1) };`,
    f: `(): number { return 1; }`,
  },
  "a line that opts out": {
    f: `(n: number): number { if (n > 0) return 1;\n  return percent(-1); // @ts-no-typesugar\n}`,
    args: [1],
  },
  "a condition that may throw something else first": {
    before: `const lens = (s: string): number => s.length;
function g(n: number, k: bigint, s: string, lo: number): number { requires: { 5n / k > 0n && s.repeat(n) !== "" && lo > 0; } return n; }`,
    f: `(n: number): number { if (n > 0) return lens("a"); let m = n; let k = 1n; m--; k--; return g(m, k, "a", 0); }`,
    args: [1],
  },
  "a condition that throws something else first": {
    before: `function g(s: string | undefined, n: number): number { requires: { s!.length > 0 && n > 0; } return n; }`,
    f: `(): number { try { return g(undefined, 0); } catch (e) { if (e instanceof TypeError) return 1; throw e; } }`,
    args: [],
  },
  // --- broken, but this doesn't tell -------------------------------------------------------
  "a namespace import": { f: `(): number { return lib.percent(-1); }` },
  "two cases for one body": {
    f: `(n: number): number { switch (n) { case 200: case 300: return percent(n); default: return 0; } }`,
  },
  "a refined element: a caller may have changed the array": {
    f: `(ns: readonly Positive[]): number { let s = 0; for (const n of ns) s += below(n); return s; }`,
  },
};

const files: Record<string, string> = {
  "lib.ts": LIB,
  "barrel.ts": `export { percent as again } from "./lib.js";`,
};
const fileOf = new Map<string, string>();
Object.entries({ ...BROKEN, ...BROKEN_UNSEEN, ...QUIET }).forEach(([name, c], i) => {
  const file = `call${i}.ts`;
  fileOf.set(name, file);
  files[file] = `${c.header ?? HEADER}${c.before ?? ""}\nexport function f${c.f}\n`;
  Object.assign(files, c.files);
});
files["module.ts"] =
  `${HEADER}\nexport const broken = percent(-1);\nexport default clamp(1, 100, 0);\n`;
files["messages.ts"] = `${HEADER}
const MAX = 100;
export function literals(level: number): number { return clamp(level, 100, 0); }
export function names(level: number, floor: number): number { return floor > MAX ? clamp(level, floor, MAX) : 0; }
export function said(): number { return percent(-1); }
export function typed(count: Positive): number { return below(count); }
export function ensured(n: number): number { const size = abs(n); return below(size); }
export function listed(v: Vec<Positive, number>): number { for (const x of v) return below(x); return 0; }
`;
files["expected.ts"] = `${HEADER}
export function above(): number {
  // @ts-expect-error: the check must catch this
  return percent(-1);
}
export function onItsLine(): number {
  return abs(
    // @ts-expect-error

    // with a reason
    percent(-1)
  );
}
export function ignored(): number {
  // @ts-ignore
  return percent(-1);
}
export function tooFar(): number {
  // @ts-expect-error
  return abs(
    percent(-1)
  );
}
`;
files["unchecked.ts"] = `// @ts-nocheck\n${HEADER}export const f = (): number => percent(-1);\n`;
files["script.js"] = `import { percent } from "./lib.js";\nexport const f = () => percent(-1);\n`;
files["counted.ts"] = `${HEADER}
function g(n: number): number { requires: { n > 0; (n < 10, "too big"); } return n; }
function uncalled(n: number): number { requires: { n > 0; } return n; }
export function f(n: number): number {
  if (n > 100) return g(n);
  return g(5) + g(n) + g(0) + percent(n) + uncalled.length;
}
`;
files["counted-too.ts"] =
  `${HEADER}export const total = (): number => percent(-1) + percent(5) + percent(6);\n`;

const project = new ContractProject(files, {
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  allowJs: true,
});

const PROVING = {
  mode: "full",
  proveAtCompileTime: true,
  strip: {},
  warnOnUnprovenCallSite: "off",
} as const;
const configure = (options: Parameters<typeof contracts.setContractConfig>[0] = {}): void =>
  contracts.setContractConfig({ ...PROVING, ...options });
beforeAll(() => configure());
afterAll(() => {
  configure({ proveAtCompileTime: false });
  project.dispose();
});

const errorsIn = (file: string): string[] => project.transform(file).errors;
const callErrors = (file: string): string[] =>
  errorsIn(file).filter((e) => e.includes("breaks a precondition"));

describe("a call that breaks a requires is an error", () => {
  it.each(Object.keys(BROKEN))("%s", (name) => {
    const file = fileOf.get(name)!;
    expect(errorsIn(file)).toEqual([expect.stringContaining("breaks a precondition")]);
    const { f } = project.load(file);
    expect(() => f(...BROKEN[name].args!)).toThrow(contracts.PreconditionError);
  });

  it.each(Object.keys(BROKEN_UNSEEN))("%s", (name) => {
    expect(errorsIn(fileOf.get(name)!)).toEqual([expect.stringContaining("breaks a precondition")]);
  });

  it("at the top of a module", () => {
    expect(callErrors("module.ts")).toHaveLength(2);
  });
});

describe("other code has no error", () => {
  it.each(Object.keys(QUIET))("%s", (name) => {
    const file = fileOf.get(name)!;
    expect(errorsIn(file)).toEqual([]);
    const { args } = QUIET[name];
    if (args) expect(() => project.load(file).f(...args)).not.toThrow();
  });

  it("a JavaScript file", () => {
    expect(errorsIn("script.js")).toEqual([]);
  });
});

describe("what the error says", () => {
  it("names the condition, the arguments, and what it relies on", () => {
    expect(errorsIn("messages.ts")).toMatchInlineSnapshot(`
      [
        "[typesugar] [TS9901] This call breaks a precondition of clamp: it requires lo <= hi, but lo is 100 and hi is 0
        = help: pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), write \`// @ts-expect-error\` on the line above it",
        "[typesugar] [TS9901] This call breaks a precondition of clamp: it requires lo <= hi, but lo is floor, hi is MAX and floor > MAX
        = help: pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), write \`// @ts-expect-error\` on the line above it",
        "[typesugar] [TS9901] This call breaks a precondition of percent: it requires n >= 0 && n <= 100, but n is -1
        = note: percent says: a percentage is from 0 to 100
        = help: pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), write \`// @ts-expect-error\` on the line above it",
        "[typesugar] [TS9901] This call breaks a precondition of below: it requires n < 0, but n is count and count > 0 && Number.isFinite(count)
        = note: this relies on the type of count, Positive, for count > 0 && Number.isFinite(count) (refined-parameter): if that is wrong, so is this error
        = help: pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), write \`// @ts-expect-error\` on the line above it",
        "[typesugar] [TS9901] This call breaks a precondition of below: it requires n < 0, but n is size and size >= 0
        = note: this relies on the \`ensures\` of abs, for size >= 0 (callee-ensures): if that is wrong, so is this error
        = help: pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), write \`// @ts-expect-error\` on the line above it",
        "[typesugar] [TS9901] This call breaks a precondition of below: it requires n < 0, but n is x and x > 0 && Number.isFinite(x)
        = note: this relies on the type of the elements of v, Vec<Positive, number>, for x > 0 && Number.isFinite(x) (refined-element) and nothing else changing the object read in x > 0 && Number.isFinite(x) (object-state): if that is wrong, so is this error
        = help: pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), write \`// @ts-expect-error\` on the line above it",
      ]
    `);
  });
});

describe("a call that is meant to fail", () => {
  it("is accepted by a directive on the line above it", () => {
    // `tooFar`: TypeScript looks one line up, and so does this.
    expect(callErrors("expected.ts")).toHaveLength(1);
  });

  it("is accepted in a file that TypeScript does not check", () => {
    expect(errorsIn("unchecked.ts")).toEqual([]);
  });
});

describe("configuration", () => {
  it("no error without proving", () => {
    configure({ proveAtCompileTime: false });
    expect(errorsIn("messages.ts")).toEqual([]);
    configure();
  });

  it.each([
    [{ strip: { preconditions: true } }, 6],
    // Without the check of its `ensures`, nothing is known of what `abs` returns.
    [{ mode: "none" }, 5],
  ] as const)("an error with %o, though the check is not in the build", (options, errors) => {
    configure(options);
    expect(callErrors("messages.ts")).toHaveLength(errors);
    configure();
  });

  it("a warning for a call that is not proven, if asked for", () => {
    const nothingKnown = fileOf.get("nothing known")!;
    const met = fileOf.get("literals that meet it")!;
    const unreached = fileOf.get("after a return")!;
    expect(project.transform(nothingKnown).warnings).toEqual([]);
    configure({ warnOnUnprovenCallSite: "warn" });
    expect(project.transform(nothingKnown).warnings).toEqual([
      expect.stringContaining("Not proven that this call meets a precondition of clamp"),
    ]);
    expect(project.transform(met).warnings).toEqual([]);
    expect(project.transform(unreached).warnings).toEqual([]);
    configure();
  });
});

describe("the report counts the calls of each requires", () => {
  it("in every file", () => {
    const own = new ContractProject(
      Object.fromEntries(
        ["lib.ts", "barrel.ts", "counted.ts", "counted-too.ts"].map((name) => [name, files[name]])
      ),
      { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] }
    );
    // The callee last: its calls are counted all the same.
    for (const name of ["counted.ts", "counted-too.ts", "lib.ts"]) own.transform(name);
    const counts: Record<string, CallSiteCounts | undefined> = {};
    for (const c of contractsReportFor(own.program).conditions) {
      counts[`${c.owner}: ${c.condition}`] = c.callSites;
    }
    own.dispose();
    expect(counts).toMatchObject({
      "g: n > 0": { proven: 2, unknown: 1, violated: 1 },
      "g: n < 10": { proven: 2, unknown: 1, violated: 1 },
      "uncalled: n > 0": { proven: 0, unknown: 0, violated: 0 },
      "percent: n >= 0 && n <= 100": { proven: 2, unknown: 1, violated: 1 },
      "clamp: lo <= hi": { proven: 0, unknown: 0, violated: 0 },
    });
  });
});
