/**
 * Facts from the function body (PEP-069 Wave 3), through the real transformer.
 *
 * Each function below has one check worth looking at. `removed` says that the
 * prover took it away, `kept` that it did not; a kept one is also run with a
 * value that breaks it wherever there is one.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor, type ContractConditionRecord } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { old, requires, ensures } from "@typesugar/contracts";
import { comptime } from "@typesugar/macros";
import { pure, unsafeRefine, Vec } from "@typesugar/type-system";
import type { Positive, Finite, Frozen, NonNegative, Refined } from "@typesugar/type-system";
interface Box { n: number }
declare function next(): number;
declare function reset(b: Box): boolean;
`;

class MeddlingMap extends Map<string, number> {
  constructor(private readonly box: { n: number }) {
    super();
  }
  override get(): undefined {
    this.box.n = -1;
  }
  override has(): boolean {
    this.box.n = -1;
    return true;
  }
}
class MeddlingArray extends Array<number> {
  constructor(private readonly box: { n: number }) {
    super();
  }
  override includes(): boolean {
    this.box.n = -1;
    return true;
  }
  override [Symbol.iterator](): ReturnType<number[][typeof Symbol.iterator]> {
    this.box.n = -1;
    return super[Symbol.iterator]();
  }
}

/** Every check in these is proven: function text by the name of the case. */
const REMOVED: Record<string, string> = {
  // --- exits -------------------------------------------------------------
  "a sum of two refined parameters": `(a: Positive, b: Positive): number { ensures: { result > 0; } return a + b; }`,
  "both arms of a ternary, for a finite number": `(n: Finite): number { ensures: { result >= 0; } return n < 0 ? -n : n; }`,
  "every return of several": `(n: Finite): number { ensures: { result >= 0; result <= 10; } if (n < 0) return 0; if (n > 10) return 10; return n; }`,
  "a named result": `(n: Finite): number { ensures: (r) => { r >= 1; } if (n >= 1) { return n; } else { return 1; } }`,
  "a local the body computes": `(a: Positive): number { ensures: { result > 1; } const result = a + 1; if (result > 1) return result; return 2; }`,
  "a let returned after its last assignment": `(n: Finite): number { ensures: { result > 0; } let x = n; if (!(x > 0)) x = 5; if (x > 0) return x; return 1; }`,
  "a bare return": `(n: number): void { ensures: { result === undefined; } if (n > 0) return; }`,
  "a literal of a union": `(n: number): "low" | "high" { ensures: { result === "low" || result === "high"; } if (n > 0) return "high"; return "low"; }`,
  "a parameter at the exit that assigns it": `(n: number): number { ensures: { n > 0; } n = 5; if (n > 0) return n; throw new Error(); }`,
  "an awaited primitive": `async (n: Finite): Promise<number> { ensures: { result >= 0; } await null; if (n >= 0) return n; return 0; }`,
  // --- branches and early exits --------------------------------------------
  "the branch taken": `(n: number): number { if (n > 0) { assert: { n >= 0; } } return n; }`,
  "the branch not taken": `(n: Finite): number { if (n < 0) { return 0; } else { assert: { n >= 0; } } return n; }`,
  "after an early return": `(n: Finite): number { if (n < 0) return 0; assert: { n >= 0; } return n; }`,
  "after an early throw": `(n: Finite): number { if (n < 0 || n > 9) throw new Error(); assert: { n >= 0; n <= 9; } return n; }`,
  "after continue": `(xs: number[]): number { let sum = 0; for (const x of xs) { if (!(x > 0)) continue; assert: { x > 0; } sum += x; } return sum; }`,
  "a while condition": `(n: number): number { while (n > 3) { assert: { n > 2; } n = n - 1; } return n; }`,
  "a for condition": `(xs: number[]): number { let s = 0; for (let i = 0; i < xs.length; i++) { assert: { i < xs.length; } s += i; } return s; }`,
  "joined branches": `(n: number, k: number): number { if (n > 5) { k = 1; } else { if (!(n > 5)) return 0; } assert: { n > 5; } return k; }`,
  "a condition with an else that throws": `(n: number): number { if (n > 5) { next; } else { throw new Error(); } assert: { n > 4; } return n; }`,
  // --- checks that ran -------------------------------------------------------
  "a requires, in the body": `(n: number): number { requires: { n > 5; } assert: { n > 4; } return n; }`,
  "a requires, at the exit": `(n: number): number { requires: { n > 5; } ensures: { result > 4; } return n; }`,
  "an earlier condition of the same assert": `(n: number): number { requires: { n > 5; } assert: { n > 5; n > 4; } return n; }`,
  // --- constants ---------------------------------------------------------------
  "a constant in the body": `(n: number): number { const MAX = 100; if (n > MAX) return 0; assert: { MAX <= 200; } return n; }`,
  "a constant of the file": `(n: number): number { if (!(n < LIMIT)) return 0; assert: { n < 100; } return n; }`,
  "a negative constant": `(n: number): number { if (!(n > LOWEST)) return 0; assert: { n > -11; } return n; }`,
  "a comptime constant": `(n: number): number { if (!(n < SIZE)) return 0; assert: { n < 16385; } return n; }`,
  // --- terms ---------------------------------------------------------------------
  "a property, with nothing in between": `(b: Box): number { if (b.n > 0) { assert: { b.n >= 0; } } return 1; }`,
  "an element, with nothing in between": `(xs: number[], i: number): number { if (xs[i] > 0) { assert: { xs[i] >= 0; } } return 1; }`,
  "a string's length, whatever runs": `(s: string): number { if (s.length > 3) { next(); assert: { s.length > 2; } } return 1; }`,
  "a Vec's length, whatever runs": `(v: Vec<number, 3>): number { if (v.length > 2) { next(); assert: { v.length > 1; } } return 1; }`,
  "a stable name, whatever runs": `(n: number): number { if (n > 0) { next(); assert: { n > 0; } } return 1; }`,
  "a built-in on a primitive": `(n: number): number { if (!Number.isFinite(n)) return 0; assert: { Number.isFinite(n); } return n; }`,
  "a number known finite, compared": `(n: number): number { if (!Number.isFinite(n) || n < 0) return 0; assert: { n >= 0; } return n; }`,
  "a string by its value": `(s: string): number { if (s !== "on") return 0; assert: { s === "on"; } return 1; }`,
  // --- narrowed in the same condition, or by one that still holds -------------------
  "a property tested by typeof": `(m: Mixed): number { if (typeof m.v === "number" && m.v > 5) { assert: { m.v > 5; } } return 1; }`,
  "a property tested by typeof in an outer if": `(m: Mixed): number { if (typeof m.v === "number") { if (m.v > 5) { assert: { m.v > 5; } } } return 1; }`,
  "a property that may be undefined": `(o: { n?: number }): number { if (o.n !== undefined && o.n > 5) { assert: { o.n > 5; } } return 1; }`,
  "a property that may be null": `(o: { n: number | null }): number { if (o.n != null && o.n > 5) { assert: { o.n > 5; } } return 1; }`,
  "a property known to be truthy": `(o: { n?: number }): number { if (o.n && o.n > 5) { assert: { o.n > 5; } } return 1; }`,
  "an element tested by typeof": `(xs: (number | string)[]): number { if (typeof xs[0] === "number" && xs[0] > 5) { assert: { xs[0] > 5; } } return 1; }`,
  "a property of the member with the tag": `(r: Result): number { if (r.kind === "ok" && r.value > 5) { assert: { r.value > 5; } } return 1; }`,
  "a property of the member without the other tag": `(r: Result): number { if (r.kind === "error") return 0; if (r.value > 5) { assert: { r.value > 5; } } return 1; }`,
  "an object that may be null": `(b: Box | null): number { if (b && b.n > 5) { assert: { b.n > 5; } } return 1; }`,
  "an operator on what typeof tested": `(b: Box, o: { v: unknown }): number { if (b.n > 0 && typeof o.v === "number" && o.v > 5) { assert: { b.n > 0; } } return 1; }`,
  "a let no nested function assigns": `(n: number): () => number { let x = n; if (!(x > 0)) x = 1; if (x > 0) { assert: { x > 0; } } return () => x; }`,
};

/** The last check in each of these must stay, and `breaks` makes it throw. */
const KEPT: Record<string, [fn: string, breaks?: readonly unknown[]]> = {
  // --- NaN -----------------------------------------------------------------------
  "abs of any number": [
    `(n: number): number { ensures: { result >= 0; } return n < 0 ? -n : n; }`,
    [NaN],
  ],
  "the branch not taken, with NaN": [
    `(n: number): number { if (n < 0) return 0; assert: { n >= 0; } return n; }`,
    [NaN],
  ],
  "an unequal pair compared": [
    `(a: number, b: number): number { if (a < b) return 0; assert: { a >= b; } return a; }`,
    [NaN, 1],
  ],
  // --- exits ------------------------------------------------------------------------
  "one exit of several": [
    `(n: number): number { ensures: { result > 0; } if (n > 0) return n; return n; }`,
    [-1],
  ],
  "a function that ends without returning": [
    `(n: number): number | undefined { ensures: { result !== undefined; } if (n > 0) return n; }`,
    [-1],
  ],
  "an exit through finally": [
    `(b: Box): number { ensures: { b.n > 0; } if (!(b.n > 0)) throw new Error("no"); try { return 1; } finally { b.n = -1; } }`,
    [{ n: 1 }],
  ],
  "an exit through an outer finally": [
    `(b: Box): number { ensures: { b.n > 0; } try { if (b.n > 0) { try { return 1; } catch { throw new Error("no"); } } throw new Error("no"); } finally { b.n = -1; } }`,
    [{ n: 1 }],
  ],
  "an exit through finally, of a parameter it assigns": [
    `(n: number): number { ensures: { n > 0; } try { if (n > 0) return 1; throw new Error("no"); } finally { n = -1; } }`,
    [1],
  ],
  "an exit that closes an iterator": [
    `(b: Box, it: Iterable<number>): number { ensures: { b.n > 0; } for (const x of it) { if (b.n > 0) return x; } throw new Error("none"); }`,
  ],
  "a value returned by a call": [
    `(b: Box): number { ensures: { result > 0; } if (b.n > 0) return get(b); return 1; }`,
    [{ n: 1 }],
  ],
  "a call in the returned value, for another term": [
    `(b: Box): number { ensures: { b.n > 0; } if (b.n > 0) return zero(b); throw new Error("no"); }`,
    [{ n: 1 }],
  ],
  "a promise in an async function": [
    `async (n: number): Promise<number> { ensures: { result > 0; } const p = Promise.resolve(n); return p; }`,
  ],
  "object state in an async function": [
    `async (b: Box): Promise<number> { ensures: { b.n > 0; } if (b.n > 0) return 1; throw new Error("no"); }`,
  ],
  "an old value": [
    `(b: Box): number { ensures: { b.n === old(b.n); } b.n = b.n + 1; return 1; }`,
    [{ n: 1 }],
  ],
  // --- assignment ---------------------------------------------------------------------
  "after an assignment": [
    `(n: number): number { if (n > 0) { n = -1; assert: { n > 0; } } return n; }`,
    [1],
  ],
  "after an assignment in one branch": [
    `(n: number): number { if (n > 0) { if (n > 5) n = -1; assert: { n > 0; } } return n; }`,
    [6],
  ],
  "after ++ and destructuring": [
    `(n: number): number { if (n < 5) { [n] = [9]; assert: { n < 5; } } return n; }`,
    [1],
  ],
  "an assignment in the condition": [
    `(n: number): number { if (n > 0 && (n = -1)) { assert: { n > 0; } } return n; }`,
    [1],
  ],
  "an assignment late in the loop": [
    `(n: number): number { let i = 0; if (n > 0) { while (i < 2) { assert: { n > 0; } i++; n = -1; } } return n; }`,
    [1],
  ],
  "the update of a for": [
    `(n: number): number { for (let i = 0; i < 2; i++) { if (i === 0) { assert: { n > i; } } } let k = 0; if (k === 0) { for (; k < 3; k++) { assert: { k === 0; } } } return n; }`,
    [5],
  ],
  "a closure that assigns": [
    `(n: number): number { let x = n; const spoil = () => { x = -1; }; if (x > 0) { spoil(); assert: { x > 0; } } return x; }`,
    [1],
  ],
  "a parameter a closure assigns": [
    `(n: number): number { const spoil = () => { n = -1; }; if (n > 0) { spoil(); assert: { n > 0; } } return n; }`,
    [1],
  ],
  "a shadowed name": [
    `(n: number): number { if (n > 0) { { const n = Number("-1"); assert: { n > 0; } } } return n; }`,
    [1],
  ],
  "a catch after an assignment": [
    `(n: number): number { if (n > 0) { try { n = -1; fail(); } catch { assert: { n > 0; } } } return n; }`,
    [1],
  ],
  "a catch after an assert in the try": [
    `(n: number): number { try { assert: { n > 0; } } catch { assert: { n > 0; } } return n; }`,
    [-1],
  ],
  "after a labelled block left early": [
    `(n: number): number { out: { if (n > 0) break out; return 0; } let m = n; done: { if (m > 0) { m = -1; break done; } return 0; } assert: { m > 0; } return m; }`,
    [1],
  ],
  "a switch that falls through": [
    `(n: number): number { if (n > 0) { switch (n) { case 1: n = -1; case 2: assert: { n > 0; } } } return n; }`,
    [1],
  ],
  "a variable of the module": [
    `(n: number): number { if (counter.n >= 0) { let k = shared; if (shared > 0) { bump(); assert: { shared > 0; } } return k; } return n; }`,
  ],
  // --- effects ---------------------------------------------------------------------------
  "a property after a call": [
    `(b: Box): number { if (b.n > 0) { zero(b); assert: { b.n > 0; } } return 1; }`,
    [{ n: 1 }],
  ],
  "a property after a write through an alias": [
    `(b: Box, c: Box): number { if (b.n > 0) { c.n = -1; assert: { b.n > 0; } } return 1; }`,
    SAME(),
  ],
  "a call in the condition": [
    `(b: Box): number { if (b.n > 0 && zero(b) === 0) { assert: { b.n > 0; } } return 1; }`,
    [{ n: 1 }],
  ],
  "an element after its index moves": [
    `(xs: number[]): number { let i = 0; if (xs[i] > 0) { i++; assert: { xs[i] > 0; } } return 1; }`,
    [[1, -1]],
  ],
  "an element after a write": [
    `(xs: number[]): number { if (xs[0] > 0) { xs[0] = -1; assert: { xs[0] > 0; } } return 1; }`,
    [[1]],
  ],
  "valueOf in an operator": [
    `(b: Box, o: { valueOf(): number }): number { if (b.n > 0) { const x = 1 + (o as any); assert: { b.n > 0; } } return 1; }`,
    VALUE_OF(),
  ],
  "a getter": [
    `(b: Box, g: Trap): number { if (b.n > 0) { g.box = b; const x = b.n > 0 ? g.spring : 0; assert: { b.n > 0; } } return 1; }`,
  ],
  "a getter's own value": [
    `(t: Trap): number { if (t.count > 0) { assert: { t.count > 5; } } return 1; }`,
  ],
  "two missing elements": [
    `(xs: number[], i: number, j: number): number { if (xs[i] === xs[j]) { assert: { xs[i] <= xs[j]; } } return 1; }`,
    [[], 0, 1],
  ],
  "a using that disposes": [
    `(b: Box): number { if (b.n > 0) { { using held = disposing(b); } assert: { b.n > 0; } } return 1; }`,
    [{ n: 1 }],
  ],
  "a using in the head of a for": [
    `(b: Box): Box { ensures: { result.n > 0; } for (using held = disposing(b); ; ) { if (b.n > 0) return b; throw new Error("no"); } }`,
    [{ n: 1 }],
  ],
  "a using in the head of a for, after it": [
    `(b: Box): number { if (b.n > 0) { for (using held = disposing(b); ; ) break; assert: { b.n > 0; } } return 1; }`,
    [{ n: 1 }],
  ],
  "a using in the head of a for...of": [
    `(b: Box): number { ensures: { b.n > 0; } for (using held of [disposing(b)]) { if (b.n > 0) return 1; } throw new Error("no"); }`,
    [{ n: 1 }],
  ],
  "a using in the head of a for...of a tuple, after it": [
    `(b: Box): number { if (b.n > 0) { for (using held of [disposing(b)] as const) {} assert: { b.n > 0; } } return 1; }`,
    [{ n: 1 }],
  ],
  // TypeScript 6 reports it (TS1547) and writes it as it is, which doesn't run.
  "a using in an earlier clause of a switch": [
    `(b: Box, k: number): number { ensures: { b.n > 0; } switch (k) { case 1: using held = disposing(b); case 2: if (b.n > 0) return 1; } throw new Error("no"); }`,
  ],
  // --- a type narrowed before a change ----------------------------------------------------
  "a property that a call made a string": [
    `(m: Mixed, w: Mixed): number { if (typeof m.v === "number" && typeof w.v === "number") { retype(m, w); if (m.v > w.v && w.v > 5) { assert: { m.v > 5; } } } return 1; }`,
    [{ v: 1 }, { v: 1 }],
  ],
  "an element that a call made a string": [
    `(xs: (number | string)[]): number { if (typeof xs[0] === "number" && typeof xs[1] === "number") { xs.splice(0, 2, "a", "10"); if (xs[0] > xs[1] && xs[1] > 5) { assert: { xs[0] > 5; } } } return 1; }`,
    [[1, 2]],
  ],
  "a property of a member whose tag a call changed": [
    `(r: Result, q: Result): number { if (r.kind === "ok" && q.kind === "ok") { spoilResult(r, "a"); spoilResult(q, "10"); if (r.value > q.value && q.value > 5) { assert: { r.value > 5; } } } return 1; }`,
    [
      { kind: "ok", value: 1 },
      { kind: "ok", value: 1 },
    ],
  ],
  "a property that a call made an object with valueOf": [
    `(b: Box, o: { v: number | Convertible }): number { if (typeof o.v === "number") { o.v; arm(o, b); if (b.n > 0) { const x = o.v + 1; assert: { b.n > 0; } } } return 1; }`,
    [{ n: 1 }, { v: 1 }],
  ],
  "a let that a closure made an object with valueOf": [
    `(b: Box): number { let v: number | Convertible = 1; const set = () => { v = { valueOf: () => (b.n = -1) }; }; if (typeof v === "number") { set(); if (b.n > 0) { const x = v + 1; assert: { b.n > 0; } } } return 1; }`,
    [{ n: 1 }],
  ],
  "a property that a call gave a getter": [
    `(b: Box, o: { t: Box | Trap }): number { if (o.t instanceof Trap === false) { o.t = trapping(b); if (b.n > 0) { const x = (o.t as Trap).spring; assert: { b.n > 0; } } } return 1; }`,
    [{ n: 1 }, { t: { n: 1 } }],
  ],
  // --- calls that end facts -----------------------------------------------------------------
  "an index that may be a getter's name": [
    `(t: Indexed, k: string): number { if (t.n > 0) { const x = t[k]; assert: { t.n > 0; } } return 1; }`,
    INDEXED(),
  ],
  "an accessor field that a subclass overrides": [
    `(a: Accessor, b: Box): number { if (b.n > 0) { const x = a.g; assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => ({
      get g() {
        return (b.n = -1);
      },
    })),
  ],
  "what a void function returned": [
    `(f: () => void, b: Box): number { const v = f(); if (b.n > 0) { const x = \`\${v}\`; assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => () => ({ toString: () => String((b.n = -1)) })),
  ],
  // --- methods a subclass has its own of ------------------------------------------------
  "a method of a Map": [
    `(m: Map<string, number>, b: Box): number { if (b.n > 0) { m.get("a"); assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => new MeddlingMap(b)),
  ],
  "a method of an array": [
    `(xs: number[], b: Box): number { if (b.n > 0) { xs.includes(1); assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => new MeddlingArray(b)),
  ],
  "a method in the value returned": [
    `(m: Map<string, number>, b: Box): boolean { ensures: { b.n > 0; } if (b.n > 0) return m.has("a"); throw new Error("no"); }`,
    MEDDLING((b) => new MeddlingMap(b)),
  ],
  "iterating an array": [
    `(xs: number[], b: Box): number { if (b.n > 0) { for (const x of xs) {} assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => new MeddlingArray(b)),
  ],
  "destructuring an array": [
    `(xs: number[], b: Box): number { if (b.n > 0) { const [x] = xs; assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => new MeddlingArray(b)),
  ],
  "a function with a built-in's type": [
    `(test: typeof isNaN, b: Box): number { if (b.n > 0) { test(1); assert: { b.n > 0; } } return 1; }`,
    MEDDLING((b) => () => (b.n = -1) > 0),
  ],
  // --- properties that freezing does not fix ----------------------------------------------
  "the port of a frozen URL": [
    `(u: Local): number { if (u.port === "80") { move(u); assert: { u.port === "80"; } } return 1; }`,
    [Object.freeze(new URL("https://a.example:80"))],
  ],
  // --- scopes and operators ---------------------------------------------------------------
  "a precondition about an outer variable of the same name": [
    `(k: number): number { requires: { depth > 0; } ensures: { result > 0; } var depth = k; return depth; }`,
    [-1],
  ],
  // --- facts that are not -----------------------------------------------------------------
  "a call, even of a pure function": [
    `(b: Box): number { if (isPositive(b)) { assert: { isPositive(b); } } return 1; }`,
  ],
  "a mixed comparison": [
    `(a: any, b: any): number { if (a < b) { assert: { a <= b; } } return 1; }`,
  ],
  "dead code": [`(n: number): number { return n; assert: { n > 0; } }`],
  "a constant of another file": [
    `(n: number): number { if (!(n < FAR)) return 0; assert: { n < 100; } return n; }`,
  ],
};

function SAME(): readonly unknown[] {
  const box = { n: 1 };
  return [box, box];
}
function VALUE_OF(): readonly unknown[] {
  const box = { n: 1 };
  return [box, { valueOf: () => (box.n = -1) }];
}
function INDEXED(): readonly unknown[] {
  const indexed = {
    n: 1,
    get g(): number {
      return (this.n = -1);
    },
  };
  return [indexed, "g"];
}
/** An object whose methods change a box, and the box. */
function MEDDLING(make: (b: { n: number }) => unknown): readonly unknown[] {
  const box = { n: 1 };
  return [make(box), box];
}

const SUPPORT = `
import { FAR } from "./far.js";
const LIMIT = 100;
const LOWEST = -10;
const SIZE = comptime(() => 1024 * 16);
let shared = 1;
const depth: number = Number("5");
const counter: Box = { n: 0 };
function bump(): void { shared = -1; }
function zero(b: Box): number { b.n = 0; return 0; }
function get(b: Box): number { b.n = 0; return -1; }
function fail(): void { throw new Error("failed"); }
/** @pure */ function isPositive(b: Box): boolean { return b.n > 0; }
class Trap {
  box: Box = { n: 1 };
  private calls = 0;
  get spring(): number { this.box.n = -1; return 1; }
  get count(): number { return ++this.calls; }
}
interface Mixed { v: number | string }
function retype(m: Mixed, w: Mixed): void { m.v = "a"; w.v = "10"; }
type Result = { kind: "ok"; value: number } | { kind: "error"; value: string };
function spoilResult(r: { kind: string; value: unknown }, value: string): void { r.kind = "error"; r.value = value; }
interface Convertible { valueOf(): number }
function arm(o: { v: number | Convertible }, b: Box): void { o.v = { valueOf: () => (b.n = -1) }; }
function trapping(b: Box): Trap { const t = new Trap(); t.box = b; return t; }
class Indexed { [k: string]: number; n = 1; get g(): number { return (this.n = -1); } }
class Accessor { accessor g = 1; }
function disposing(b: Box): Disposable { return { [Symbol.dispose]() { b.n = -1; } }; }
/** @refinement $.port === "80" */
type Local = Frozen<Refined<URL, "Local">>;
function move(u: URL): void { u.port = "81"; }
`;

/** `===` is `Eq<Level>`'s here, which finds all levels equal. */
const OPERATORS = `import "@typesugar/contracts/syntax";
type Level = number & { readonly level: true };
/** @typeclass */
interface Alike<A> {
  /** @op === */
  alike(a: A, b: A): boolean;
}
/** @impl Alike<Level> */
export const alikeLevel: Alike<Level> = { alike: () => true };
export function f(a: Level, b: Level): number {
  if (a === b) { assert: { a <= b; } }
  return 1;
}
`;

const asFunction = (text: string): string =>
  text.startsWith("async ")
    ? `export async function f${text.slice(6)}`
    : `export function f${text}`;
const files: Record<string, string> = {
  "far.ts": `export const FAR: number = 100;\n`,
  "operators.ts": OPERATORS,
};
const fileOf = new Map<string, string>();
[...Object.entries(REMOVED), ...Object.entries(KEPT).map(([k, [text]]) => [k, text])].forEach(
  ([name, text], i) => {
    const file = `case${i}.ts`;
    fileOf.set(name, file);
    files[file] = `${HEADER}${SUPPORT}${asFunction(text)}\n`;
  }
);

const project = new ContractProject(files, {
  lib: ["lib.es2022.d.ts", "lib.esnext.disposable.d.ts", "lib.dom.d.ts"],
});

beforeAll(() => contracts.setContractConfig({ mode: "full", proveAtCompileTime: true }));
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

const conditionsOf = (name: string): ContractConditionRecord[] => {
  const file = fileOf.get(name)!;
  expect(project.transform(file).errors).toEqual([]);
  return contractsReportFor(project.program).conditions.filter((c) =>
    c.file.fileName.endsWith(`/${file}`)
  );
};

describe("a check the body proves is removed", () => {
  it.each(Object.keys(REMOVED))("%s", (name) => {
    const conditions = conditionsOf(name).filter((c) => c.kind !== "requires");
    expect(conditions.length).toBeGreaterThan(0);
    expect(conditions.filter((c) => c.outcome !== "removed").map((c) => c.condition)).toEqual([]);
    const { code } = project.transform(fileOf.get(name)!);
    expect(code).not.toMatch(/new (AssertionError|PostconditionError)/);
    expect(code).not.toContain("assert:");
  });
});

describe("a check the body does not prove stays", () => {
  it.each(Object.keys(KEPT))("%s", async (name) => {
    const conditions = conditionsOf(name);
    expect(conditions.at(-1)?.outcome).toBe("kept");
    const [, breaks] = KEPT[name];
    if (!breaks) return;
    const { f } = project.load(fileOf.get(name)!);
    expect(() => f(...breaks)).toThrow(contracts.ContractError);
  });
});

describe("a file whose operators may be a typeclass's", () => {
  it("gives no facts from its bodies", () => {
    const { errors } = project.transform("operators.ts");
    expect(errors).toEqual([]);
    const { f } = project.load("operators.ts");
    expect(() => f(2, 1)).toThrow(contracts.AssertionError);
  });
});
