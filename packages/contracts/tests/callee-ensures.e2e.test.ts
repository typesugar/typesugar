/**
 * A callee's `ensures` is a fact at its call sites (PEP-069 Wave 4), through the
 * real transformer.
 *
 * Each case has a caller `f` whose last check is the one worth looking at.
 * `removed` says that the callee's promise proved it, `kept` that it did not; a
 * kept one is run with a value that breaks it wherever there is one.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor, type ContractConditionRecord } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { contract, old } from "@typesugar/contracts";
import { pure } from "@typesugar/type-system";
import type { Finite, Positive } from "@typesugar/type-system";
import first, { abs, atLeast, clamp, longer, magnitude as size, isSmall, later, Range } from "./lib.js";
import * as lib from "./lib.js";
import { again } from "./barrel.js";
interface Box { n: number }
`;

const LIB = `import "@typesugar/contracts/syntax";
import { contract, old } from "@typesugar/contracts";
import { pure } from "@typesugar/type-system";
import type { Finite } from "@typesugar/type-system";
export function clamp(x: Finite, lo: number, hi: number): number {
  requires: { lo <= hi; }
  ensures: { result >= lo; result <= hi; }
  if (x < lo) return lo;
  return x > hi ? hi : x;
}
export function abs(n: number): number { ensures: { result >= 0; } return Math.abs(n); }
export function atLeast(n: number, lo: number): number { ensures: { (result >= lo, "too low"); } return n > lo ? n : lo; }
export function longer(s: string, t: string): string { ensures: { result.length >= s.length && result.length >= t.length; } return s.length > t.length ? s : t; }
@contract
@pure
export function magnitude(n: number): number { ensures: (r) => { r >= 0; } return n > 0 ? n : 0 - n; }
export function isSmall(n: number): boolean { ensures: { result === n < 10; } return n < 10; }
export async function later(n: number): Promise<number> { ensures: { result >= 0; } await null; return Math.abs(n); }
export default function (n: number): number { ensures: { result > 0; } return Math.max(n, 1) || 1; }
export class Range {
  static top(n: number): number { ensures: { result >= old(n); } return n + 1; }
  static later(n: number): Promise<number> { return Promise.resolve(n); }
  up(n: number): number { ensures: { result > 0; } return Math.max(n, 1) || 1; }
}
`;

interface Case {
  /** Declarations before `f`. */
  readonly before?: string;
  /** Text after `function f`. */
  readonly f: string;
  /** More files, by name. */
  readonly files?: Record<string, string>;
  /** Arguments that make the last check of `f` fail. */
  readonly breaks?: readonly unknown[];
  readonly header?: string;
}

const NON_NEGATIVE = "ensures: { result >= 0; }";
/** The same, in a form that runs as plain JavaScript where the label means nothing. */
const UNREAD = "ensures: (r) => { r >= 0; };";

const REMOVED: Record<string, Case> = {
  "a literal argument": {
    f: `(x: Finite): number { ensures: { result >= 0 && result <= 100; } const v = clamp(x, 0, 100); return v; }`,
  },
  "a negative literal": {
    f: `(n: number): number { const v = atLeast(n, -1); assert: { v >= -1; } return v; }`,
  },
  "a parameter": {
    f: `(n: number, k: number): number { const v = atLeast(n, k); assert: { v >= k; } return v; }`,
  },
  "a const, and what is known about it": {
    f: `(n: number, k: number): number { const lo = k; if (!(lo > 5)) return 0; const v = atLeast(n, lo); assert: { v > 5; } return v; }`,
  },
  "a constant of the file": {
    before: `const LEAST = 3;`,
    f: `(n: number): number { const v = atLeast(n, LEAST); assert: { v >= 3; } return v; }`,
  },
  "an argument the condition does not mention": {
    f: `(b: Box): number { const v = atLeast(b.n, 2); assert: { v > 1; } return v; }`,
  },
  "a renamed import, a named result, @contract and @pure": {
    f: `(n: number): number { const v = size(n); assert: { v >= 0; } return v; }`,
  },
  "a default import": {
    f: `(n: number): number { const v = first(n); assert: { v > 0; } return v; }`,
  },
  "a re-export": {
    f: `(n: number): number { const v = again(n); assert: { v >= 0; } return v; }`,
  },
  "a static method, and old() of a parameter": {
    f: `(n: number): number { const v = Range.top(n); assert: { v >= n; } return v; }`,
  },
  "an awaited async function": {
    f: `async (n: number): Promise<number> { const v = await later(n); assert: { v >= 0; } return v; }`,
  },
  "a string's length": {
    f: `(s: string): number { const v = longer(s, "abc"); assert: { v.length >= 3; v.length >= s.length; } return 1; }`,
  },
  "a function declared after its caller": {
    f: `(n: number): number { const v = after(n); assert: { v >= 0; } return v; } export function after(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }`,
  },
  "a function of the file, inside a loop and a branch": {
    before: `function up(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }`,
    f: `(n: number): number { let s = 0; for (let i = 0; i < 3; i++) { const v = up(i); if (n > 1) { assert: { v >= 0; } } s += v; } return s; }`,
  },
  "a promise that rests on another function's": {
    before: `function twice(n: number): number { ensures: { result >= 0; } const v = abs(n); return v; }`,
    f: `(n: number): number { const v = twice(n); assert: { v >= 0; } return v; }`,
  },
  "two calls in one statement": {
    f: `(n: number): number { const v = abs(n), w = atLeast(n, v); assert: { w >= 0; } return w; }`,
  },
  "an optional parameter that is given": {
    before: `function least(n: number, lo?: number, hi = 9): number { ensures: { result >= lo; result <= hi; } return lo === undefined ? n : Math.min(Math.max(n, lo), hi); }`,
    f: `(n: number): number { const v = least(n, 1, 5); assert: { v >= 1; v <= 5; } return v; }`,
  },
  "a value after an effect": {
    f: `(b: Box): number { const v = abs(b.n); b.n = -5; assert: { v >= 0; } return v; }`,
  },
  "a function with overloads": {
    before: `function any(n: number): number;\nfunction any(n: number, k: number): number;\nfunction any(n: number, k?: number): number { ${NON_NEGATIVE} return Math.abs(n); }`,
    f: `(n: number): number { const v = any(n, 1); assert: { v >= 0; } return v; }`,
  },
  "a function that shares its name with a namespace": {
    before: `function merged(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\nnamespace merged { export const unit = 1; }`,
    f: `(n: number): number { const v = merged(n); assert: { v >= 0; } return v; }`,
  },
  "a built-in in the condition": {
    before: `function whole(n: number): number { ensures: { Number.isInteger(result) && result >= Math.min(1, 2); } return 2; }`,
    f: `(n: number): number { const v = whole(n); assert: { Number.isInteger(v); } return v; }`,
  },
  "a finally that returns, which the callee checks": {
    before: `function g(n: number): number { ${NON_NEGATIVE} try { return 1; } finally { return n; } }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
  },
  "a call from a method": {
    before: `class K { static m(n: number): number { const v = abs(n); assert: { v >= 0; } return v; } }`,
    f: `(n: number): number { const v = abs(K.m(n)); assert: { v >= 0; } return v; }`,
  },
};

/** The last check in each of these stays. */
const KEPT: Record<string, Case> = {
  // --- the callee may be another function ------------------------------------------
  "a let holding the function": {
    before: `let g = abs; export const swap = () => { g = (n) => -1; }; swap();`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a reassigned function": {
    before: `function g(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\n(g as any) = () => -1;`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a function reassigned by destructuring": {
    before: `function g(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\n[(g as any)] = [() => -1];`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a function reassigned in another function": {
    before: `function g(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\nconst change = () => ({ g: g as any } = { g: () => -1 });`,
    f: `(n: number): number { change(); const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a function that eval may assign": {
    before: `function g(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\nexport const run = (s: string) => eval(s);`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
  },
  "a parameter of the function's type": {
    f: `(g: typeof abs): number { const v = g(1); assert: { v >= 0; } return v; }`,
    breaks: [() => -1],
  },
  "a local of the same name": {
    f: `(n: number): number { const abs = (n: number): number => -1; const v = abs(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a wrapped function": {
    before: `const wrap = (g: typeof abs): typeof abs => (n) => g(n) - 100;\nfunction inner(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\nconst outer = wrap(inner);`,
    f: `(n: number): number { const v = outer(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a wrapped export of another file": {
    files: {
      "wrapped.ts": `import "@typesugar/contracts/syntax";\nconst wrap = (g: (n: number) => number) => (n: number): number => g(n) - 100;\nfunction inner(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\nexport const outer = wrap(inner);`,
    },
    before: `import { outer } from "./wrapped.js";`,
    f: `(n: number): number { const v = outer(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "call, apply and bind": {
    f: `(n: number): number { const g = abs.bind(null); const v = g(n); const w = abs.call(null, n); const u = abs.apply(null, [n]); assert: { v >= 0; } return v + w + u; }`,
  },
  "a call through a namespace import": {
    f: `(n: number): number { const v = lib.abs(n); assert: { v >= 0; } return v; }`,
  },
  "a replaced call": {
    before: `function g(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }\ng.call = (() => -1) as any;`,
    f: `(n: number): number { const v = g.call(null, n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a static method overwritten in its file": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\nK.m = () => -1;`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a static method overwritten through a cast": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\n(K as any)["m"] = () => -1;`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a static method overwritten under a computed name": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\nconst key = "m"; K[key] = () => -1;`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a static method overwritten by Object.assign": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\nObject.assign(K, { m: () => -1 });`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a static method overwritten by its caller's file": {
    before: `Range.top = () => -1;`,
    f: `(n: number): number { const v = Range.top(n); assert: { v >= n; } return v; }`,
    breaks: [1],
  },
  "a static method overwritten in a static block": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } static { this.m = () => -1; } }`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a static method declared again under a computed name": {
    before: `const key: string = "m";\nclass K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } static [key](n: number): number { return -1; } }`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a reassigned class": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\n(K as any) = { m: () => -1 };`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a value of the class's type": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\nexport class L extends K { static override m(n: number): number { return -1; } }`,
    f: `(k: typeof K = L): number { const v = k.m(1); assert: { v >= 0; } return v; }`,
    breaks: [undefined],
  },
  "an inherited static method": {
    before: `class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }\nclass L extends K {}`,
    f: `(n: number): number { const v = L.m(n); assert: { v >= 0; } return v; }`,
  },
  "an instance method a subclass overrides": {
    before: `class Low extends Range { override up(n: number): number { return -1; } }`,
    f: `(r: Range = new Low()): number { const v = r.up(1); assert: { v >= 0; } return v; }`,
    breaks: [undefined],
  },
  "a decorated static method": {
    before: `const negate = (_: unknown, _context: unknown): any => () => -1;\nclass K { @negate static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a decorated class": {
    before: `const swap = (_: unknown, _context: unknown): any => class { static m() { return -1; } };\n@swap class K { static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a getter that gives the function": {
    before: `class K { static get m(): typeof abs { return () => -1; } }`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a constructor": {
    before: `class N { constructor(readonly n: number) {} }`,
    f: `(n: number): number { const v = new N(n); assert: { v.n >= 0; } return 1; }`,
    breaks: [-1],
  },
  "an optional call": {
    f: `(n: number): number { const v = (abs as typeof abs | undefined)?.(n); assert: { v! >= 0; } return 1; }`,
  },
  // --- the callee's check is not there ----------------------------------------------
  "a file that opts out": {
    files: {
      "out.ts": `"use no typesugar";\nimport "@typesugar/contracts/syntax";\nexport function g(n: number): number { ${UNREAD} return n; }`,
    },
    before: `import { g } from "./out.js";`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [-1],
  },
  "a function that opts out": {
    before: `function g(n: number): number { "use no typesugar"; ${UNREAD} return n; }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [-1],
  },
  "a line that opts out": {
    before: `function g(n: number): number { // @ts-no-typesugar\n  ${UNREAD} return n; }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [-1],
  },
  "a file that does not import the label": {
    files: {
      "plain.ts": `export function g(n: number): number { ${UNREAD} return n; }`,
    },
    before: `import { g } from "./plain.js";`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [-1],
  },
  "an ensures inside a block": {
    before: `function g(n: number): number { if (n > 0) { out: { return 1; } } return n; }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [-1],
  },
  // --- an argument is not what the condition saw ----------------------------------------
  "a parameter the callee assigns": {
    before: `function g(n: number, lo: number): number { ensures: { result >= lo; } lo = -5; return n; }`,
    f: `(n: number, lo: number): number { const v = g(n, lo); assert: { v >= lo; } return v; }`,
    breaks: [-1, 5],
  },
  "old() of a parameter the callee assigns, and the parameter": {
    before: `function g(n: number, lo: number): number { ensures: { result >= lo && lo <= old(lo); } lo = -5; return n; }`,
    f: `(n: number, lo: number): number { const v = g(n, lo); assert: { v >= lo; } return v; }`,
    breaks: [-1, 5],
  },
  "a missing argument": {
    before: `function g(n: number, lo = -5): number { ensures: { result >= lo; } return Math.max(n, lo); }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 1; } return v; }`,
    breaks: [-9],
  },
  "an argument that may be undefined": {
    before: `function g(n: number, lo = -5): number { ensures: { result >= lo; } return Math.max(n, lo); }`,
    f: `(n: number, lo?: number): number { const v = g(n, lo); assert: { v >= lo!; } return v; }`,
    breaks: [-9],
  },
  "a rest parameter": {
    before: `function g(n: number, ...lo: number[]): number { ensures: { result >= lo[0]; } return Math.max(n, lo[0]); }`,
    f: `(n: number, k: number): number { const v = g(n, k); assert: { v >= k; } return v; }`,
  },
  "a spread argument": {
    f: `(xs: [number, number], k: number): number { const v = atLeast(...(xs as [number, number])); assert: { v >= k; } return v; }`,
    breaks: [[0, 0], 5],
  },
  "an argument after a spread": {
    before: `const none: [] = [1, 2] as any;`,
    f: `(k: number): number { const v = atLeast(...none, k, k); assert: { v >= k; } return v; }`,
    breaks: [5],
  },
  "a let argument": {
    f: `(n: number, k: number): number { let lo = k; const v = atLeast((lo = -5, n), lo); lo = 5; assert: { v >= lo; } return v; }`,
    breaks: [0, 0],
  },
  "a variable assigned in a later argument": {
    before: `function g(lo: number, n: number): number { ensures: { result >= lo; } return Math.max(n, lo); }`,
    f: `(n: number, lo: number): number { const v = g(lo, (lo = 5)); lo = 9; assert: { v >= lo; } return v; }`,
    breaks: [0, 0],
  },
  "a property argument": {
    f: `(b: Box): number { const v = atLeast(1, b.n); b.n = 7; assert: { v >= b.n; } return v; }`,
    breaks: [{ n: 0 }],
  },
  "a condition about an object": {
    before: `function fill(b: Box): number { ensures: { b.n > 0; result > 0; } b.n = 1; return 1; }`,
    f: `(b: Box): number { const v = fill(b); b.n = -1; assert: { b.n > 0; } return v; }`,
    breaks: [{ n: 0 }],
  },
  "a condition about a variable of the callee's file": {
    before: `let least = 5; function g(n: number): number { ensures: { result >= least; } return Math.max(n, least); }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 5; } return v; }`,
  },
  "NaN, where the callee only says it is not less": {
    before: `function g(n: number): number { ensures: { !(result < 0); } return n < 0 ? 0 : n; }`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
    breaks: [NaN],
  },
  "-0, which equals 0": {
    before: `function g(n: number): number { ensures: { result === 0; } return n; }`,
    f: `(n: number): number { const v = g(n); assert: { Object.is(v, 0); } return v; }`,
    breaks: [-0],
  },
  "a parameter of a type variable": {
    before: `function same<T>(x: T): T { ensures: { result === x; } return x; }`,
    f: `(n: number): number { const v = same(n); assert: { v === n; } return v; }`,
  },
  "a parameter with the name of a global": {
    before: `function g(n: number, NaN: number): number { ensures: { result >= NaN; } return Math.max(n, NaN); }`,
    f: `(n: number, k: number): number { const v = g(n, k); assert: { v >= k; } return v; }`,
  },
  "a string passed as a number": {
    before: `function g(n: number, lo: number): number { ensures: { result >= lo; } return Math.max(n, +lo); }`,
    f: `(s: string): number { const v = g(1, s as unknown as number); assert: { v >= (s as unknown as number); } return v; }`,
  },
  "an argument that TypeScript has narrowed": {
    before: `const isNumber = (x: unknown): x is number => true;`,
    f: `(n: number, k: number | string): number { if (!isNumber(k)) return 0; const v = atLeast(n, k); assert: { v >= k; } return v; }`,
  },
  "a parameter assigned through arguments": {
    before: `function g(n: number, lo: number): number { ensures: { result >= lo; } arguments[1] = -5; return Math.max(n, lo); }`,
    f: `(n: number, lo: number): number { const v = g(n, lo); assert: { v >= lo; } return v; }`,
  },
  // --- something else may change the callee or its conditions ----------------------------
  "a callee another macro changes": {
    files: {
      "tailrec.ts": `import "@typesugar/contracts/syntax";\nimport { tailrec } from "@typesugar/macros";\n@tailrec\nexport function g(n: number, acc: number): number { ${UNREAD} if (n <= 0) return acc; return g(n - 1, acc + 1); }`,
    },
    before: `import { g } from "./tailrec.js";`,
    f: `(n: number): number { const v = g(n, 0); assert: { v >= 0; } return v; }`,
  },
  "a callee whose file gives operators a meaning": {
    files: {
      "operators.ts": `import "@typesugar/contracts/syntax";\n/** @typeclass */ export interface Ord<A> { /** @op <= */ lessEq(a: A, b: A): boolean }\nexport function g(n: number): number { ${NON_NEGATIVE} return Math.abs(n); }`,
    },
    before: `import { g } from "./operators.js";`,
    f: `(n: number): number { const v = g(n); assert: { v >= 0; } return v; }`,
  },
  "a static method of a class with an invariant": {
    before: `import { invariant } from "@typesugar/contracts";\n@invariant((self: K) => self.n > 0)\nclass K { n = 1; static m(n: number): number { ${NON_NEGATIVE} return Math.abs(n); } }`,
    f: `(n: number): number { const v = K.m(n); assert: { v >= 0; } return v; }`,
  },
  // --- the result is not the value returned ----------------------------------------------
  "a generator": {
    before: `function* g(n: number): Generator<number> { yield n; }`,
    f: `(n: number): number { const v = g(n); assert: { (v as unknown as number) >= 0; } return 1; }`,
    breaks: [1],
  },
  "an async function that is not awaited": {
    f: `(n: number): number { const v = later(n) as unknown as number; assert: { v >= 0; } return 1; }`,
    breaks: [1],
  },
  "a result in a let": {
    f: `(n: number): number { let v = abs(n); v = -1; assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a call that is part of an expression": {
    f: `(n: number): number { const v = abs(n) - 5; assert: { v >= 0; } return v; }`,
    breaks: [1],
  },
  "a result of any type": {
    f: `(n: number): number { const v: unknown = abs(n); assert: { (v as number) >= 0; } return 1; }`,
  },
  // --- recursion --------------------------------------------------------------------------
  "a call of itself": {
    before: `export function f(n: number): number { ${NON_NEGATIVE} if (!(n > 0)) return 0; const v = f(n - 1); return v; }`,
    f: "",
  },
  "two functions that call each other": {
    before: `function g(n: number): number { ${NON_NEGATIVE} const v = f(n - 1); return v; }\nexport function f(n: number): number { ${NON_NEGATIVE} if (!(n > 0)) return 0; const v = g(n); return v; }`,
    f: "",
  },
  "three functions in a circle, across files": {
    files: {
      "circle.ts": `import "@typesugar/contracts/syntax";\nimport { f } from "./CASE";\nexport function h(n: number): number { ${NON_NEGATIVE} const v = f(n - 1); return v; }`,
    },
    before: `import { h } from "./circle.js";\nfunction g(n: number): number { ${NON_NEGATIVE} const v = h(n); return v; }\nexport function f(n: number): number { ${NON_NEGATIVE} if (!(n > 0)) return 0; const v = g(n); return v; }`,
    f: "",
  },
};

/**
 * `[parameter, argument]` of calls that the transformer would replace by a copy of
 * the callee, whose contract is not expanded, if the callee had no contract: it can
 * read the argument as an instance, whatever the parameter's type.
 */
const GIVEN_INSTANCE: ReadonlyArray<readonly [parameter: string, argument: string]> = [
  ["S: Scale<number>", "scaleNumber"],
  ["S: Readonly<Scale<number>>", "scaleNumber"],
  ["S: Scale<number> & { x?: 1 }", "scaleNumber"],
  ["S: { scale(a: number): number }", "scaleNumber"],
  ["S: { scale(a: number): number }", "inferred"],
  ["S: any", "hidden"],
  ["S: Plain<number>", "plain"],
  ["S: Plain<number>", "ns.other"],
  ["S: Plain<number>", "makePlain()"],
];

const files: Record<string, string> = {
  "lib.ts": LIB,
  "scale.ts": `/** @typeclass */ export interface Scale<A> { scale(a: A): number }
/** @impl Scale<number> */ export const scaleNumber: Scale<number> = { scale: (a) => a };
`,
  "instance.ts": `import "@typesugar/contracts/syntax";
import { implicit } from "@typesugar/macros";
import { type Scale, scaleNumber } from "./scale.js";
function scaled<A>(a: A, n: number, S: Scale<A> = implicit()): number { ensures: (r) => { r >= n; }; return S.scale(a); }
export function f(n: number): number { const v = scaled(1, n); assert: { v >= n; } return v; }
export function g(n: number): number { const v = scaled(1, n, scaleNumber); assert: { v >= n; } return v; }
`,
  "other.ts": `import { type Plain } from "./plain.js";
export const other: Plain<number> = { scale: (a) => a };
`,
  "plain.ts": `export interface Plain<A> { scale(a: A): number }`,
  ...Object.fromEntries(
    GIVEN_INSTANCE.map(([parameter, argument], i) => [
      `instance${i}.ts`,
      `import "@typesugar/contracts/syntax";
import { type Scale, scaleNumber } from "./scale.js";
import { type Plain } from "./plain.js";
import * as ns from "./other.js";
/** @impl Scale<number> */ const inferred = { scale: (a: number): number => a };
const hidden: object = scaleNumber;
const plain: Plain<number> = { scale: (a) => a };
const makePlain = (): Plain<number> => ({ scale: (a) => a });
function scaled(n: number, ${parameter}): number { ensures: (r) => { r >= n; }; return S.scale(1); }
export function f(n: number): number { const v = scaled(n, ${argument}); assert: { v >= n; } return v; }
`,
    ])
  ),
  "barrel.ts": `export { abs as again } from "./lib.js";`,
};
const fileOf = new Map<string, string>();
Object.entries({ ...REMOVED, ...KEPT }).forEach(([name, c], i) => {
  const file = `case${i}.ts`;
  fileOf.set(name, file);
  const isAsync = c.f.startsWith("async ");
  const f = c.f && `export ${isAsync ? "async " : ""}function f${c.f.replace(/^async /, "")}`;
  files[file] = `${c.header ?? HEADER}${c.before ?? ""}\n${f}\n`;
  for (const [other, text] of Object.entries(c.files ?? {})) {
    files[other] = text.replace("CASE", file.replace(".ts", ".js"));
  }
});

const project = new ContractProject(files, { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] });

const PROVING = { mode: "full", proveAtCompileTime: true, strip: {} } as const;
beforeAll(() => contracts.setContractConfig(PROVING));
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false, strip: {} });
  project.dispose();
});

const conditionsOf = (name: string): ContractConditionRecord[] => {
  const file = fileOf.get(name)!;
  expect(project.transform(file).errors).toEqual([]);
  return contractsReportFor(project.program).conditions.filter((c) =>
    c.file.fileName.endsWith(`/${file}`)
  );
};
const inF = (c: ContractConditionRecord): boolean => c.owner === "f";

describe("a check a callee's ensures proves is removed", () => {
  it.each(Object.keys(REMOVED))("%s", (name) => {
    const conditions = conditionsOf(name).filter(inF);
    expect(conditions.length).toBeGreaterThan(0);
    expect(conditions.filter((c) => c.outcome !== "removed").map((c) => c.condition)).toEqual([]);
    expect(conditions.flatMap((c) => c.trusts.map((t) => t.source))).toContain("callee-ensures");
  });
});

describe("a check stays where the callee's ensures does not say it", () => {
  it.each(Object.keys(KEPT))("%s", (name) => {
    expect(conditionsOf(name).filter(inF).at(-1)?.outcome).toBe("kept");
    const { breaks } = KEPT[name];
    if (!breaks) return;
    const { f } = project.load(fileOf.get(name)!);
    expect(() => f(...breaks)).toThrow(contracts.AssertionError);
  });
});

describe("a function that is given an instance", () => {
  /** The callee's check runs and the caller's, which it proves, is gone. */
  const expectProven = (file: string, names: string[]): void => {
    expect(project.transform(file).errors).toEqual([]);
    const { conditions } = contractsReportFor(project.program);
    const own = conditions.filter((c) => c.file.fileName.endsWith(`/${file}`));
    for (const name of names) {
      expect(own.filter((c) => c.owner === name).map((c) => c.outcome)).toEqual(["removed"]);
      expect(() => project.load(file)[name](5)).toThrow(contracts.PostconditionError);
    }
  };

  it("keeps its promise, also one found by implicit()", () => {
    expectProven("instance.ts", ["f", "g"]);
    const { f, g } = project.load("instance.ts");
    expect([f(1), g(1)]).toEqual([1, 1]);
  });

  it.each(GIVEN_INSTANCE.map((c, i) => [...c, i] as const))("(%s) given %s", (_, __, i) => {
    expectProven(`instance${i}.ts`, ["f"]);
  });
});

describe("a build that strips the callee's check", () => {
  const at = (name: string) => conditionsOf(name).filter(inF).at(-1)!;
  afterAll(() => contracts.setContractConfig(PROVING));

  it("gives no fact", () => {
    contracts.setContractConfig({ ...PROVING, strip: { postconditions: true } });
    expect(at("a parameter")).toMatchObject({ outcome: "kept", condition: "v >= k" });
    const { f } = project.load(fileOf.get("a parameter")!);
    expect(() => f(NaN, NaN)).toThrow(contracts.AssertionError);
  });

  it("gives one when only preconditions are stripped", () => {
    contracts.setContractConfig({ ...PROVING, strip: { preconditions: true } });
    // The assertion is stripped too, so look at a postcondition.
    expect(at("a literal argument").outcome).toBe("removed");
  });
});

describe("the report names the callee", () => {
  const callees = (name: string) =>
    conditionsOf(name)
      .filter(inF)
      .flatMap((c) => c.trusts.map((t) => t.callee));

  it("with what became of its own check, whichever file came first", () => {
    const kept = { name: "atLeast", status: "checked" };
    expect(callees("a parameter")).toEqual([kept]);
    project.transform("lib.ts");
    expect(callees("a parameter")).toEqual([kept]);
    expect(callees("a literal argument")[0]).toEqual({
      name: "clamp",
      status: "proven",
      assumes: ["refined-parameter"],
    });
    expect(callees("a promise that rests on another function's")).toEqual([
      { name: "twice", status: "proven", assumes: ["callee-ensures"] },
    ]);
  });
});
