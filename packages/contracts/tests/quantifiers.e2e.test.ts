/**
 * `forall`, `exists` and `range` in contracts (PEP-069 Wave 5), through the real
 * transformer: what a `forall` that holds says of an element, and which ones are
 * proven. A check that stays is also run with values that break it.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as ts from "typescript";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor, type ContractConditionRecord } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { exists, forall, invariant, old, range } from "@typesugar/contracts";
import { pure } from "@typesugar/type-system";
import type { Finite, Frozen, Int, Negative, NonNegative, Positive, Refined, Vec, Vec as Row } from "@typesugar/type-system";
interface Box { n: number }
interface Item { n: number; name: string; tags: number[] }
interface Bag { list: number[] }
const LIMIT = 100;
let shared = 1;
function touch(xs: number[]): void { xs[0] = -1; }
function drain(xs: number[]): number { xs[0] = -1; return 0; }
function drop(b: Box): number { b.n = -1; return 1; }
/** @pure */ function isGood(x: number): boolean { return x > 0; }
class Loud { get n(): number { return shared; } }
class List extends Array<number> {}
interface Convertible { valueOf(): number }
class Counts { all(xs: Vec<number, 2>): number { return xs.length; } }
/** @refinement $.length > 0 */
type Scores = Frozen<Refined<Positive[], "Scores">>;
/** @refinement $.length > 0 */
type Loose = Refined<readonly Positive[], "Loose">;
/**
 * @refinement $.length >= 0
 * @frozen
 */
type Tagged = Refined<readonly Positive[], "Tagged">;
declare const __frozen__: unique symbol;
declare class Marked { private readonly [__frozen__]: true }
type Forged = Refined<readonly Positive[], "Forged"> & Marked;
`;

/**
 * Every check but the `requires:` is proven. A `forall` proven from the type of a
 * frozen array is guarded (`guarded-forall.e2e.test.ts`), and the rest removed.
 */
const REMOVED: Record<string, string> = {
  // --- the elements of a for…of ------------------------------------------------
  "firstAbove, the example in the guide": `(levels: readonly number[], threshold: number): number { requires: { (forall(levels, (l) => l >= 0 && l <= 100), "level out of range"); } ensures: { (result >= -1 && result <= 100, "result out of range"); } for (const l of levels) { if (l >= threshold) return l; } return -1; }`,
  "a search that gives -1 or an element": `(xs: readonly number[], limit: number): number { requires: { forall(xs, (l) => l >= 0 && l <= 100); } ensures: { result === -1 || (result >= 0 && result <= 100); } for (const l of xs) { if (l > limit) return l; } return -1; }`,
  "pick, the example in the guide": `(xs: readonly number[], i: Int): number { requires: { forall(xs, (x) => x > 0); } ensures: { result >= 0; } if (i < 0 || i >= xs.length) return 0; return xs[i]; }`,
  "a const element": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  "an element returned from the loop": `(xs: number[]): number { requires: { forall(xs, (x) => x >= 0 && x <= 9); } ensures: { result >= 0 && result <= 9; } for (const x of xs) { if (x !== 3) return x; } return 0; }`,
  "a let element, before it is assigned": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (let x of xs) { assert: { x > 0; } x = -1; } return 1; }`,
  "an element, whatever runs once it is read": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { if (x > 5) { assert: { x > 0; } } } return 1; }`,
  "the parts a predicate has that can be read": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0 && x.toFixed(2) !== "1.00" && x / 2 !== 1); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  "a predicate about another variable": `(xs: number[], k: number): number { requires: { forall(xs, (x) => x < k); } for (const x of xs) { assert: { x < k; } } return 1; }`,
  "a predicate about a constant": `(xs: number[]): number { requires: { forall(xs, (x) => x <= LIMIT); } for (const x of xs) { assert: { x <= 100; } } return 1; }`,
  "a goal of which one side holds": `(xs: number[], n: number): number { requires: { forall(xs, (x) => x > 0 && x < 9); } for (const x of xs) { assert: { x < 0 || (x >= 0 && x <= 9); n > 5 || x > 0; } } return 1; }`,
  "a goal whose left side reads an object that an if found": `(b: Box | undefined, ok: boolean): number { if (!b || !ok) return 0; assert: { b.n > 0 || ok; } return 1; }`,
  "a goal whose left side reads an element, which can't throw": `(xs: number[], ok: boolean): number { if (!ok) return 0; assert: { xs[3] > 0 || ok; } return 1; }`,
  "a goal whose left side reads a string that is there": `(t: string | undefined, u: string, ok: boolean): number { const s = t ?? "a"; const v = s; const { name = u } = { name: t }; if (!ok) return 0; assert: { v.length > 5 || ok; name.trim() === "" || ok; u.startsWith("a") || ok; } return 1; }`,
  "a result that is true, after an element": `(xs: number[]): boolean { ensures: { xs[3] > 0 || result; } return true; }`,
  "a predicate that returns from a block": `(xs: number[]): number { requires: { forall(xs, function (x) { return x > 0; }); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  "a forall that an if tested": `(xs: number[]): number { if (!forall(xs, (x) => x > 0)) return 0; for (const x of xs) { assert: { x > 0; } } return 1; }`,
  "elements that may be missing": `(xs: (number | undefined)[]): number { requires: { forall(xs, (x) => x !== undefined && x > 0); } for (const x of xs) { assert: { x !== undefined && x > 0; } } return 1; }`,
  strings: `(xs: string[]): number { requires: { forall(xs, (x) => x.length > 0 && x !== "no"); } for (const x of xs) { assert: { x !== "no"; x.length > 0; } } return 1; }`,
  objects: `(xs: Box[]): number { requires: { forall(xs, (b) => b.n > 0); } for (const b of xs) { assert: { b.n > 0; } } return 1; }`,
  "an array in an object": `(b: Bag): number { requires: { forall(b.list, (x) => x > 0); } for (const x of b.list) { assert: { x > 0; } } return 1; }`,
  "a tuple": `(xs: [number, number]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  // --- nested --------------------------------------------------------------------
  "nested forall, nested loops": `(rows: number[][]): number { requires: { forall(rows, (row) => forall(row, (x) => x > 0)); } for (const row of rows) { for (const x of row) { assert: { x > 0; } } } return 1; }`,
  "a nested forall about both elements": `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => forall(ys, (y) => x < y)); } for (const x of xs) { assert: { forall(ys, (z) => x < z); } } return 1; }`,
  "a loop inside, over another array": `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); } let n = 0; for (const x of xs) { for (const y of ys) { n += y; } assert: { x > 0; } } return n; }`,
  "a predicate whose parameter has a variable's name": `(xs: number[], x: number): number { requires: { forall(xs, (x) => x > 0); x < 0; } for (const y of xs) { assert: { y > 0; x < 0; } } return 1; }`,
  // --- xs[i] -----------------------------------------------------------------------
  "a property of xs[0]": `(xs: Box[]): number { requires: { forall(xs, (b) => b.n > 0); } if (xs.length === 0) return 0; assert: { xs[0].n > 0; } return 1; }`,
  "xs[0] of an array that is not empty": `(xs: number[]): number { requires: { xs.length > 0; forall(xs, (x) => x > 0); } ensures: { result > 0; } return xs[0]; }`,
  "xs[2] of an array of three": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } if (xs.length !== 3) return 0; assert: { xs[2] > 0; } return 1; }`,
  "xs[i] with i proven in bounds": `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); Number.isInteger(i) && i >= 0 && i < xs.length; } ensures: { result > 0; } return xs[i]; }`,
  "xs[i] with a refined i": `(xs: number[], i: Int): number { requires: { forall(xs, (x) => x > 0); } if (i < 0 || i >= xs.length) return 0; assert: { xs[i] > 0; } return 1; }`,
  "xs[0], once it is not empty": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } if (xs.length === 0) return 0; assert: { xs[0] > 0; } if (!xs.length) return 0; return 1; }`,
  "xs[0], if it has a length": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } if (xs.length) { assert: { xs[0] > 0; } } return 1; }`,
  "xs[i] with a const i": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } const i = 1; if (!(xs.length > 1)) return 0; assert: { xs[i] > 0; } return 1; }`,
  "xs[i] where the predicate reads the index": `(xs: number[], i: number): number { requires: { forall(xs, (x, j) => x > j); Number.isInteger(i); } if (!(i >= 0 && i < xs.length)) return 0; assert: { xs[i] > i; } return 1; }`,
  "xs[ys[0]]": `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); forall(ys, (y) => Number.isInteger(y) && y >= 0); } if (!(ys.length > 0 && ys[0] < xs.length)) return 0; assert: { xs[ys[0]] > 0; } return 1; }`,
  // --- goals ------------------------------------------------------------------------
  "the same forall again, other names": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } assert: { forall(xs, (each) => each > 0); } return 1; }`,
  "a weaker forall": `(xs: number[]): number { requires: { forall(xs, (x) => x > 1 && x < 9); } assert: { forall(xs, (x) => x >= 0); forall(xs, (x) => x < 10 && x > 0); } return 1; }`,
  "a forall from two others": `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); forall(xs, (x) => x < 9); } assert: { forall(xs, (x) => x > 0 && x < 9); } return 1; }`,
  "a forall that a variable's facts make weaker": `(xs: number[], k: number): number { requires: { forall(xs, (x) => x > k); k > 5; } assert: { forall(xs, (x) => x > 5); } return 1; }`,
  "a forall about the index alone": `(xs: number[]): number { assert: { forall(xs, (x, i) => i >= 0 && i < xs.length); } return 1; }`,
  "a forall of the result": `(xs: number[]): number[] { requires: { forall(xs, (x) => x > 0); } ensures: { forall(result, (r) => r > 0); } return xs; }`,
  "a predicate whose parameter is called result": `(xs: number[]): number[] { requires: { forall(xs, (x) => x > 0); } ensures: { forall(result, (result) => result > 0); } return xs; }`,
  "the elements' refined type, in a Vec": `(v: Vec<Positive, 3>): number { assert: { forall(v, (x) => x > 0); } return 1; }`,
  "what the elements' refined type widens to": `(v: Vec<Positive, number>): number { assert: { forall(v, (x) => x >= 0 && Number.isFinite(x)); } return 1; }`,
  "an element of a Vec": `(v: Vec<Positive, number>): number { ensures: { result >= 0; } for (const x of v) { assert: { x > 0; } if (x > 5) return x; } return 0; }`,
  "v[0] and v[2] of a Vec of three": `(v: Vec<Positive, 3>): number { assert: { v[0] > 0; v[2] > 0; } return 1; }`,
  "v[0] of a Vec that is not empty": `(v: Vec<Positive, number>): number { if (!(v.length > 0)) return 0; assert: { v[0] > 0; } return 1; }`,
  "a Vec under another name": `(v: Row<Positive, 2>): number { assert: { forall(v, (x) => x > 0); } return 1; }`,
  "a Vec in an inline import": `(v: import("@typesugar/type-system").Vec<Positive, 2>): number { assert: { forall(v, (x) => x > 0); } return 1; }`,
  "an array type that says more of its elements": `(xs: number[] & { readonly [i: number]: Positive }): number { requires: { forall(xs, (x) => x > 1); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  "a frozen array": `(xs: Frozen<Positive[]>): number { assert: { forall(xs, (x) => x > 0); } for (const x of xs) assert: { x > 0; } return 1; }`,
  "an array frozen twice": `(xs: Frozen<Frozen<Positive[]>>): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
  "a frozen tuple": `(xs: Frozen<[Positive, Positive]>): number { assert: { forall(xs, (x) => x > 0); } for (const x of xs) assert: { x > 0; } return 1; }`,
  "a frozen array type of the user's": `(xs: Scores): number { assert: { forall(xs, (x) => x > 0); xs[0] > 0; } return 1; }`,
  "elements of a frozen array, once something has run": `(v: Vec<Positive, 3>, b: Box, n: number = drop(b)): number { drop(b); assert: { forall(v, (x) => x > 0); v[1] > 0; } for (const x of v) { drop(b); assert: { x > 0; } } return 1; }`,
  "a forall over a Vec that ran": `(v: Vec<number, 3>): number { requires: { forall(v, (x) => x > 0); } assert: { v[2] > 0; } for (const x of v) { assert: { x > 0; } } return 1; }`,
  "a forall over a refined array type that can change": `(xs: Loose): number { requires: { forall(xs, (x) => x > 1); } assert: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 1; } } return 1; }`,
  "the same exists again": `(xs: number[]): number { requires: { exists(xs, (x) => x > 0); } assert: { exists(xs, (y) => y > 0); } return 1; }`,
  "the same range again": `(xs: number[]): number { requires: { forall(range(1, xs.length), (i) => xs[i] > 0); } assert: { forall(range(1, xs.length), (j) => xs[j] > 0); } return 1; }`,
  "a forall or something else": `(xs: number[], n: number): number { requires: { n < 0 || forall(xs, (x) => x > 0); } assert: { n < 0 || forall(xs, (x) => x > 0); } return 1; }`,
  "a forall, then other conditions with no effect": `(xs: number[], ys: number[], n: number): number { requires: { forall(xs, (x) => x > 0); exists(ys, (y) => y > n); forall(range(0, n), (i) => i < 9); } assert: { forall(xs, (x) => x > 0); } return 1; }`,
};

/** The last check must stay, and `breaks` makes it throw. */
const KEPT: Record<string, [fn: string, breaks?: () => unknown[]]> = {
  // --- a loop whose elements may change ---------------------------------------------
  "a loop that writes an element": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } xs[1] = -1; } return 1; }`,
    () => [[1, 1]],
  ],
  "a loop that may throw a new error": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { if (x > 9) throw new Error("large"); assert: { x > 0; } } return 1; }`,
  ],
  "a loop that calls something with the array": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } xs.push(-1); } return 1; }`,
    () => [[1]],
  ],
  "a loop that writes through another name": [
    `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } ys[1] = -1; } return 1; }`,
    () => {
      const xs = [1, 1];
      return [xs, xs];
    },
  ],
  "a loop with a loop inside that writes": [
    `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } for (const y of ys) { xs[1] = y; } } return 1; }`,
    () => [[1, 1], [-1]],
  ],
  "a loop with one inside over a class of its own": [
    `(xs: number[], ys: List): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } for (const y of ys) { } } return 1; }`,
    () => {
      const xs = [1, 1];
      return [xs, { *[Symbol.iterator]() { xs[1] = -1; } }]; // prettier-ignore
    },
  ],
  "a loop with a spread inside": [
    `(xs: number[], ys: List): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } [...ys]; } return 1; }`,
    () => {
      const xs = [1, 1];
      return [xs, { *[Symbol.iterator]() { xs[1] = -1; } }]; // prettier-ignore
    },
  ],
  "a loop that runs a getter": [
    `(xs: number[], l: Loud): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } l.n; } return 1; }`,
    () => {
      const xs = [1, 1];
      return [xs, { get n() { return (xs[1] = -1); } }]; // prettier-ignore
    },
  ],
  "a change before the loop": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } touch(xs); for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[1]],
  ],
  "another loop's change, on the way round": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (let i = 0; i < 2; i++) { for (const x of xs) { assert: { x > 0; } } xs[0] = -1; } return 1; }`,
    () => [[1]],
  ],
  "an array expression that changes it": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of (touch(xs), xs)) { assert: { x > 0; } } return 1; }`,
    () => [[1]],
  ],
  "a loop variable that the predicate uses": [
    `(xs: number[]): number { m = 0; if (!forall(xs, (x) => x > m)) return 0; for (var m of xs) { assert: { m > m; } } return 1; }`,
    () => [[1]],
  ],
  "an array of refined values that a default changes": [
    `(xs: Positive[], n: number = drain(xs)): number { ensures: { result > 0; } return xs.length === 0 ? 1 : xs[0]; }`,
    () => [[1]],
  ],
  "a forall that says more than the one that ran, in a part that can't be read": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } assert: { forall(xs, (x) => x > 0 && x.toFixed(0) !== "1"); } return 1; }`,
    () => [[1]],
  ],
  "an array that is assigned": [
    `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); } xs = ys; for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[1], [-1]],
  ],
  "an array of a class that extends Array": [
    `(xs: List): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  ],
  "an array type with an iterator of its own": [
    `(xs: number[] & { [Symbol.iterator](): IterableIterator<number> }): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [Object.assign([1], { *[Symbol.iterator]() { yield -1; } })], // prettier-ignore
  ],
  "an array type with a getter for an element": [
    `(xs: number[] & { get 0(): number }): number { if (xs[0] > 0) { assert: { xs[0] > 0; } } return 1; }`,
    () => {
      let next = 1;
      return [{ get 0() { return next--; } }]; // prettier-ignore
    },
  ],
  "after an element that a getter gives": [
    `(b: Box, xs: number[] & { get 0(): number }): number { requires: { b.n > 0; } const y = xs[0]; assert: { b.n > 0; } return y; }`,
    () => {
      const b = { n: 1 };
      return [b, { get 0() { b.n = -1; return 1; } }]; // prettier-ignore
    },
  ],
  "a loop with one inside over an array type with an iterator of its own": [
    `(xs: number[], ys: number[] & { [Symbol.iterator](): IterableIterator<number> }): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } for (const y of ys) { } } return 1; }`,
    () => {
      const xs = [1, 1];
      return [xs, { *[Symbol.iterator]() { xs[1] = -1; } }]; // prettier-ignore
    },
  ],
  "an array type with properties that aren't known yet": [
    `<T extends object>(xs: number[] & Readonly<T>): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [Object.assign([1], { *[Symbol.iterator]() { yield -1; } })], // prettier-ignore
  ],
  "an array that may be of any class": [
    `<T extends object>(xs: T & number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [Object.assign([1], { *[Symbol.iterator]() { yield -1; } })], // prettier-ignore
  ],
  "a let element once it is assigned": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (let x of xs) { x = -1; assert: { x > 0; } } return 1; }`,
    () => [[1]],
  ],
  "an element that a nested function assigns": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (let x of xs) { const f = () => { x = -1; }; f(); assert: { x > 0; } } return 1; }`,
    () => [[1]],
  ],
  "a destructured element": [
    `(xs: Box[]): number { requires: { forall(xs, (b) => b.n > 0); } for (const { n } of xs) { assert: { n > 0; } } return 1; }`,
  ],
  "an element of a for await": [
    `async (xs: number[]): Promise<number> { requires: { forall(xs, (x) => x > 0); } for await (const x of xs) { assert: { x > 0; } } return 1; }`,
  ],
  "an object that changes in the loop": [
    `(xs: Box[]): number { requires: { forall(xs, (b) => b.n > 0); } for (const b of xs) { drop(b); assert: { b.n > 0; } } return 1; }`,
    () => [[{ n: 1 }]],
  ],
  "an outer element whose array changes": [
    `(rows: number[][]): number { requires: { forall(rows, (row) => forall(row, (x) => x > 0)); } for (const row of rows) { row[0] = -1; for (const x of row) { assert: { x > 0; } } } return 1; }`,
    () => [[[1]]],
  ],
  // --- what the predicate reads -------------------------------------------------------
  "a predicate about a variable that changes": [
    `(xs: number[], k: number): number { requires: { forall(xs, (x) => x < k); } k = 0; for (const x of xs) { assert: { x < k; } } return 1; }`,
    () => [[1], 5],
  ],
  "a predicate about a variable that the loop changes": [
    `(xs: number[], k: number): number { requires: { forall(xs, (x) => x < k); } for (const x of xs) { assert: { x < k; } k = 0; } return 1; }`,
    () => [[1, 1], 5],
  ],
  "a predicate about a variable a nested function changes": [
    `(xs: number[], k: number): number { requires: { forall(xs, (x) => x < k); } const f = () => { k = 0; }; f(); for (const x of xs) { assert: { x < k; } } return 1; }`,
    () => [[1], 5],
  ],
  "a predicate about a property that changes": [
    `(xs: number[], b: Box): number { requires: { forall(xs, (x) => x < b.n); } drop(b); for (const x of xs) { assert: { x < b.n; } } return 1; }`,
    () => [[1], { n: 5 }],
  ],
  "a predicate about a variable of the file": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x >= shared); } for (const x of xs) { assert: { x >= shared; } } return 1; }`,
  ],
  "a predicate that calls a function of the user's": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0 && isGood(x)); } for (const x of xs) { assert: { x > 0; } } return 1; }`,
  ],
  "an unreadable predicate, proven by nothing": [
    `(xs: number[]): number { requires: { forall(xs, (x) => isGood(x)); } assert: { forall(xs, (x) => x > 0); } return 1; }`,
  ],
  "an async predicate: a promise is truthy": [
    `(xs: number[]): number { if (!forall(xs, async (x) => x > 0)) return 0; for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[-1]],
  ],
  "a generator for a predicate": [
    `(xs: number[]): number { if (!forall(xs, function* (x) { return x > 0; })) return 0; for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[-1]],
  ],
  "a predicate with a default": [
    `(xs: (number | undefined)[]): number { if (!forall(xs, (x = 1) => x > 0)) return 0; for (const x of xs) { assert: { x! > 0; } } return 1; }`,
    () => [[undefined]],
  ],
  "a predicate that takes the rest": [
    `(xs: number[]): number { if (!forall(xs, (...x) => x.length > 0)) return 0; for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[-1]],
  ],
  "a predicate that gives a value, not a boolean": [
    `(xs: number[]): number { if (!forall(xs, (x) => x)) return 0; for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[-1]],
  ],
  "a predicate that shadows a variable": [
    `(xs: number[], x: number): number { requires: { forall(xs, (x) => x > 0); } assert: { x > 0; } return 1; }`,
    () => [[1], -1],
  ],
  "a predicate about an outer element of the same name": [
    `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { forall(ys, (x) => x > 0); } } return 1; }`,
    () => [[1], [-1]],
  ],
  "a predicate that changes the array": [
    `(xs: number[]): number { if (!(xs.length > 1 && forall(xs, (x, i) => { xs[0] = -1; return x > 0; }))) return 0; assert: { xs[0] > 0; } return 1; }`,
    () => [[1, 1]],
  ],
  "a predicate with an effect": [
    `(xs: number[], b: Box): number { if (!(b.n > 0 && forall(xs, (x) => drop(b) > 0))) return 0; assert: { b.n > 0; } return 1; }`,
    () => [[1], { n: 1 }],
  ],
  "a predicate that converts an object": [
    `(xs: Convertible[], b: Box): number { if (!(b.n > 0 && forall(xs, (x) => Number(x) > 0))) return 0; assert: { b.n > 0; } return 1; }`,
    () => {
      const b = { n: 1 };
      return [[{ valueOf: () => ((b.n = -1), 1) }], b];
    },
  ],
  "a predicate that calls an any a number": [
    `(xs: any[], b: Box): number { if (!(b.n > 0 && forall(xs, (x: number) => x > 0))) return 0; assert: { b.n > 0; } return 1; }`,
    () => {
      const b = { n: 1 };
      return [[{ valueOf: () => ((b.n = -1), 1) }], b];
    },
  ],
  // --- xs[i] ----------------------------------------------------------------------------
  "xs[0] of an array that may be empty": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } assert: { xs[0] > 0; } return 1; }`,
    () => [[]],
  ],
  "xs[i] with i a fraction": [
    `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); } if (!(i >= 0 && i < xs.length)) return 0; assert: { xs[i] > 0; } return 1; }`,
    () => [[1, 1], 0.5],
  ],
  "xs[i] with i negative": [
    `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); Number.isInteger(i) && i < xs.length; } assert: { xs[i] > 0; } return 1; }`,
    () => [[1], -1],
  ],
  "xs[i] past the end": [
    `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); Number.isInteger(i) && i >= 0 && i <= xs.length; } assert: { xs[i] > 0; } return 1; }`,
    () => [[1], 1],
  ],
  "xs[i] with i NaN": [
    `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); !(i < 0) && !(i >= xs.length); } assert: { xs[i] > 0; } return 1; }`,
    () => [[1], NaN],
  ],
  "xs[0], once an element is gone": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } if (xs.length === 0) return 0; xs.pop(); assert: { xs[0] > 0; } return 1; }`,
    () => [[1]],
  ],
  "xs[1] of an array that is not empty": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } if (xs.length === 0) return 0; assert: { xs[1] > 0; } return 1; }`,
    () => [[1]],
  ],
  "xs[0] of an array that is empty": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } if (xs.length !== 0) return 0; assert: { xs[0] > 0; } return 1; }`,
    () => [[]],
  ],
  "xs[i] with i below the length, or NaN": [
    `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); } if (i < 0 || i >= xs.length) return 0; assert: { xs[i] > 0; } return 1; }`,
    () => [[1], NaN],
  ],
  "xs[1.5]": [
    `(xs: number[]): number { requires: { xs.length > 5; forall(xs, (x) => x > 0); } assert: { xs[1.5] > 0; } return 1; }`,
    () => [[1, 1, 1, 1, 1, 1]],
  ],
  "xs[i] once the array may be shorter": [
    `(xs: number[], i: number): number { requires: { forall(xs, (x) => x > 0); Number.isInteger(i) && i >= 0 && i < xs.length; } xs.length = 0; assert: { xs[i] > 0; } return 1; }`,
    () => [[1], 0],
  ],
  "ys[i] with i in the bounds of xs": [
    `(xs: number[], ys: number[], i: number): number { requires: { forall(ys, (x) => x > 0); Number.isInteger(i) && i >= 0 && i < xs.length; } assert: { ys[i] > 0; } return 1; }`,
    () => [[1], [], 0],
  ],
  "xs[i] in a counted loop: that needs an invariant": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (let i = 0; i < xs.length; i++) { assert: { xs[i] > 0; } } return 1; }`,
  ],
  // --- goals -----------------------------------------------------------------------------
  "a stronger forall": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x >= 0); } assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[0]],
  ],
  "a forall of another array": [
    `(xs: number[], ys: number[]): number { requires: { forall(xs, (x) => x > 0); } assert: { forall(ys, (x) => x > 0); } return 1; }`,
    () => [[1], [-1]],
  ],
  "a forall from the opposite of a comparison": [
    `(xs: number[]): number { requires: { forall(xs, (x) => !(x < 0)); } assert: { forall(xs, (x) => x >= 0); } return 1; }`,
    () => [[NaN]],
  ],
  "a goal of which neither side holds": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 5 || x < 3; } } return 1; }`,
    () => [[4]],
  ],
  "an element, when a forall was false": [
    `(xs: number[]): number { if (forall(xs, (x) => x > 0)) return 0; for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[-1]],
  ],
  "a forall that was false": [
    `(xs: number[]): number { if (forall(xs, (x) => x > 0)) return 0; assert: { forall(xs, (x) => x <= 0); } return 1; }`,
    () => [[1, -1]],
  ],
  "a forall that one branch says": [
    `(xs: number[], n: number): number { requires: { n > 0 || forall(xs, (x) => x > 0); } assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1], 1],
  ],
  "an exists from a forall: the array may be empty": [
    `(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } assert: { exists(xs, (x) => x > 0); } return 1; }`,
    () => [[]],
  ],
  "a forall from an exists": [
    `(xs: number[]): number { requires: { exists(xs, (x) => x > 0); } assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[1, -1]],
  ],
  "a forall of the result, of an array made in the body": [
    `(xs: number[]): number[] { requires: { forall(xs, (x) => x > 0); } ensures: { forall(result, (r) => r > 0); } return xs.map((x) => -x); }`,
    () => [[1]],
  ],
  "a forall of the result that finally changes": [
    `(xs: number[]): number[] { requires: { forall(xs, (x) => x > 0); } ensures: { forall(result, (r) => r > 0); } try { return xs; } finally { touch(xs); } }`,
    () => [[1]],
  ],
  "a forall of an async result": [
    `async (xs: number[]): Promise<number[]> { requires: { forall(xs, (x) => x > 0); } ensures: { forall(result, (r) => r > 0); } return xs; }`,
  ],
  // Not frozen, so it may have been written through a wider type before the call.
  "the elements' refined type": [
    `(xs: readonly Positive[]): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "the elements' refined type, in a precondition": [
    `(xs: Positive[]): number { requires: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "an element of a refined type": [
    `(xs: readonly Positive[]): number { for (const x of xs) { assert: { x > 0; } } return 1; }`,
    () => [[-1]],
  ],
  "xs[0] of a refined type": [
    `(xs: readonly Positive[]): number { if (!(xs.length > 0)) return 0; assert: { xs[0] > 0; } return 1; }`,
    () => [[-1]],
  ],
  "a tuple of a refined type": [
    `(xs: [Positive, Positive]): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1, 1]],
  ],
  "a readonly tuple of a refined type": [
    `(xs: readonly [Positive, Positive]): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1, 1]],
  ],
  "a refined array type that is not frozen": [
    `(xs: Loose): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "a type with a @frozen tag, which does nothing": [
    `(xs: Tagged): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "a type that says it is frozen as type-system's do": [
    `(xs: Forged): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "elements of a Vec that say less": [
    `(v: Vec<number, 1>): number { assert: { forall(v, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "an array of another type in a frozen one": [
    `(xs: Frozen<number[]>): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "a frozen array or another": [
    `(xs: Vec<Positive, 1> | readonly Positive[]): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "arrays in a Vec": [
    `(v: Vec<readonly Positive[], 1>): number { assert: { forall(v, (xs) => forall(xs, (x) => x > 0)); } return 1; }`,
    () => [[[-1]]],
  ],
  "elements of a refined type once they may have changed": [
    `(xs: Positive[]): number { const ns: number[] = xs; ns[0] = -5; assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[1]],
  ],
  "elements of a refined type, of an array the body has": [
    `(b: { xs: Positive[] }): number { const { xs } = b; assert: { forall(xs, (x) => x > 0); } return 1; }`,
  ],
  "elements of a Vec that may be undefined": [
    `(v: Vec<Positive | undefined, 1>): number { assert: { forall(v, (x) => x! > 0); } return 1; }`,
    () => [[undefined]],
  ],
  "elements that may be undefined": [
    `(xs: (Positive | undefined)[]): number { assert: { forall(xs, (x) => x! > 0); } return 1; }`,
    () => [[undefined]],
  ],
  "elements of an array with a default": [
    `(xs: Positive[] = []): number { assert: { forall(xs, (x) => x > 0); } return 1; }`,
    () => [[-1]],
  ],
  "elements of an array that the function assigns": [
    `(xs: number[], ys: Positive[]): number { ys = ys.slice(); assert: { forall(ys, (x) => x > 0); } return 1; }`,
  ],
  "a range with another bound": [
    `(xs: number[], n: number): number { requires: { forall(range(0, n), (i) => xs[i] > 0); } n = 2; assert: { forall(range(0, n), (i) => xs[i] > 0); } return 1; }`,
    () => [[1], 1],
  ],
  "a range, from what is known of the elements": [
    `(xs: number[], n: number): number { requires: { forall(xs, (x) => x > 0); } assert: { forall(range(0, n), (i) => xs[i] > 0); } return 1; }`,
    () => [[1], 5],
  ],
  // --- old -----------------------------------------------------------------------------------
  "old() inside a predicate": [
    `(xs: number[]): number[] { ensures: { forall(result, (r, i) => r === old(xs.slice())[i] + 1); } for (let i = 0; i < xs.length; i++) xs[i]++; xs[1] = 0; return xs; }`,
    () => [[1, 2]],
  ],
  "old() of the array a forall is about": [
    `(xs: number[]): number { ensures: { forall(old(xs.slice()), (x) => x > 0); } xs[0] = 1; return 1; }`,
    () => [[-1]],
  ],
};

const files: Record<string, string> = {};
const fileOf = new Map<string, string>();
[...Object.entries(REMOVED), ...Object.entries(KEPT).map(([k, [text]]) => [k, text])].forEach(
  ([name, text], i) => {
    const file = `case${i}.ts`;
    fileOf.set(name, file);
    const [, modifier = "", rest] = /^(async )?([^]*)$/.exec(text)!;
    files[file] = `${HEADER}export ${modifier}function f${rest}\n`;
  }
);

/** Conditions that throw before anything proves them, and the values that make them. */
const THROWS: Record<string, [fn: string, args: () => unknown[]]> = {
  "an || whose left side reads a missing element": [
    `(bs: Box[], ok: boolean): number { if (!ok) return 0; assert: { bs[0].n > 0 || ok; } return 1; }`,
    () => [[], true],
  ],
  "a method of a missing string": [
    `(ss: string[], ok: boolean): number { if (!ok) return 0; assert: { ss[0].trim() === "" || ok; } return 1; }`,
    () => [[], true],
  ],
  "a method of a const that was a missing string": [
    `(ss: string[], ok: boolean): number { const s = ss[0]; if (!ok) return 0; assert: { s.trim() === "" || ok; } return 1; }`,
    () => [[], true],
  ],
  "the length of one that another const took, or a branch": [
    `(ss: string[], ok: boolean): number { const s = ss[0]; const t = ok ? s : "a"; if (!ok) return 0; assert: { t.length > 5 || ok; } return 1; }`,
    () => [[], true],
  ],
  "a property of a const that was a missing element": [
    `(bs: Box[], ok: boolean): number { const b = bs[0]; if (!ok) return 0; assert: { b.n > 0 || ok; } return 1; }`,
    () => [[], true],
  ],
  "an element of a const that was a missing row": [
    `(rows: number[][], ok: boolean): number { const row = rows[0]; if (!ok) return 0; assert: { row[1] > 3 || ok; } return 1; }`,
    () => [[], true],
  ],
  "a forall over a const that was a missing row": [
    `(rows: number[][]): number { const row = rows[0]; assert: { forall(row, (x, i) => i >= 0); } return 1; }`,
    () => [[]],
  ],
  "a string that a pattern takes from an array": [
    `(ss: string[], ok: boolean): number { const [s] = ss; if (!ok) return 0; assert: { s.length > 5 || ok; } return 1; }`,
    () => [[], true],
  ],
  "a string that a pattern takes from a record": [
    `(names: Record<string, string>, ok: boolean): number { const { a: s } = names; if (!ok) return 0; assert: { s.length > 5 || ok; } return 1; }`,
    () => [{}, true],
  ],
  "a string of a record, by its name": [
    `(names: Record<string, string>, ok: boolean): number { const s = names.a; if (!ok) return 0; assert: { s.length > 5 || ok; } return 1; }`,
    () => [{}, true],
  ],
  "a string that is only assumed to be there": [
    `(t: string | undefined, ok: boolean): number { const s = t!; if (!ok) return 0; assert: { s.length > 5 || ok; } return 1; }`,
    () => [undefined, true],
  ],
  "a string that a default takes from an array": [
    `(ok: boolean, ss: string[], s: string = ss[0]): number { if (!ok) return 0; assert: { s.length > 5 || ok; } return 1; }`,
    () => [true, []],
  ],
  "a string that was assigned": [
    `(ss: string[], ok: boolean): number { let s = "a"; s = ss[0]; if (!ok) return 0; assert: { s.length > 5 || ok; } return 1; }`,
    () => [[], true],
  ],
  "a method of a loop's element, at a hole": [
    `(ss: string[], ok: boolean): number { if (!ok) return 0; for (const s of ss) { assert: { s.startsWith("a") || ok; } } return 1; }`,
    () => [new Array(1), true],
  ],
  "a string method that rejects its argument": [
    `(s: string, n: number, ok: boolean): number { if (!ok) return 0; assert: { s.repeat(n) === "x" || ok; } return 1; }`,
    () => ["a", -1, true],
  ],
  "a range with no end": [
    `(n: number, ok: boolean): number { if (!ok) return 0; assert: { exists(range(0, n), (i) => i < 0) || ok; } return 1; }`,
    () => [Infinity, true],
  ],
  "an element of a missing row": [
    `(rows: number[][], ok: boolean): number { if (!ok) return 0; assert: { rows[0][1] > 3 || ok; } return 1; }`,
    () => [[], true],
  ],
  "a property of what is only assumed to be there": [
    `(b: Box | undefined, ok: boolean): number { if (!ok) return 0; assert: { b!.n > 0 || ok; } return 1; }`,
    () => [undefined, true],
  ],
  "an || whose right side is a result that is true": [
    `(bs: Box[]): boolean { ensures: { bs[0].n > 0 || result; } return true; }`,
    () => [[]],
  ],
  "an && that is denied": [
    `(bs: Box[], bad: boolean): number { if (bad) return 0; assert: { !(bs[0].n > 0 && bad); } return 1; }`,
    () => [[], false],
  ],
  "a predicate that reads a hole": [
    `(bs: Box[], n: number): number { requires: { n > 0; } assert: { forall(bs, (b) => b.n > 5 || n > 0); } return 1; }`,
    () => [new Array(1), 1],
  ],
  "a forall over a missing row": [
    `(rows: number[][]): number { assert: { forall(rows[0], (x, i) => i >= 0); } return 1; }`,
    () => [[]],
  ],
  "a forall over a list of a missing element": [
    `(items: Item[]): number { assert: { forall(items[0].tags, (x, i) => i >= 0); } return 1; }`,
    () => [[]],
  ],
};
for (const [i, [name, [text]]] of Object.entries(THROWS).entries()) {
  fileOf.set(name, `throws${i}.ts`);
  files[`throws${i}.ts`] = `${HEADER}export function f${text}\n`;
}

/** Which `forall` a name is, and that nothing else is one. */
const NAMES: Record<string, [text: string, expected: "removed" | "kept"]> = {
  renamed: [`import { forall as all } from "@typesugar/contracts"; const T = 0;|all`, "removed"],
  namespace: [`import * as C from "@typesugar/contracts";|C.forall`, "removed"],
  "re-exported from a file of the project": [
    `import { every } from "./our-contracts.js";|every`,
    "removed",
  ],
  "a namespace of a re-export": [
    `import * as ours from "./our-contracts.js";|ours.every`,
    "removed",
  ],
  "a function of your own": [
    `/** @pure */ function forall(xs: number[], p: (x: number) => boolean): boolean { return true; }|forall`,
    "kept",
  ],
  "a function of another package": [`import { forall } from "./other/index.js";|forall`, "kept"],
  "a constant of the same type": [
    `import { forall as real } from "@typesugar/contracts"; /** @pure */ const forall: typeof real = () => true;|forall`,
    "kept",
  ],
};
files["our-contracts.ts"] = `export { forall as every } from "@typesugar/contracts";\n`;
files["other/package.json"] = `{ "name": "other", "type": "module" }`;
files["other/index.js"] = `export const forall = () => true;\n`;
files["other/index.d.ts"] =
  `/** @pure */\nexport declare function forall(xs: number[], p: (x: number) => boolean): boolean;\n`;
for (const [i, [name, [text]]] of Object.entries(NAMES).entries()) {
  const [before, all] = text.split("|");
  const file = `name${i}.ts`;
  fileOf.set(name, file);
  files[file] = `import "@typesugar/contracts/syntax";
${before}
export function f(xs: number[]): number {
  requires: { ${all}(xs, (x) => x > 0); }
  for (const x of xs) { assert: { x > 0; } }
  return 1;
}
`;
}

/** What is not read as a contract block's condition, and what is no error. */
files["others.ts"] = `${HEADER}
@invariant((self) => forall(self.levels, (l) => l.trim() !== ""), "blank level")
export class Levels {
  levels: string[] = ["low"];
  add(level: string): void { this.levels.push(level); }
}
export function named(xs: number[]): number { requires: { forall(xs, isGood); } return 1; }
export function words(s: string): string[] { ensures: { forall(result, (w) => w.trim() === w); } return s.split(","); }
export function indexed(s: string): string[] { ensures: { forall(result, (w, i) => i.toFixed(0) !== "1"); } return s.split(","); }
export function counts(xs: number[]): number { ensures: { forall(range(0, result), (i) => xs[i] > 0); } return xs.length; }
export function some(xs: number[]): number { requires: { (exists(xs, (x) => x > 0), "none is positive"); } return 1; }
export function mapped(m: Map<string, number>): Map<string, number> { ensures: { forall(result, (r) => r > 0); } return m; }
export function typed(xs: Float64Array): number { requires: { forall(xs, (x) => x > 0); } return 1; }
export function early(xs: Item[]): Item | undefined { if (exists(xs, (x) => { shared++; return x.n > 0; })) return xs[0]; return undefined; }
export class Scales extends Counts { override all(xs: Vec<Positive, 2>): number { assert: { forall(xs, (x) => x > 0); } return 1; } }
`;
files["aliases.ts"] = `import "@typesugar/contracts/syntax";
import { forall } from "@typesugar/contracts";
import { Positive, Vec } from "@typesugar/type-system";
export function total(xs: readonly Positive[]): number { requires: { (forall(xs, (x) => x > 0), "not all positive"); } return xs.reduce((sum, x) => sum + x, 0); }
export function totalOf(xs: Vec<Positive, number>): number { requires: { (forall(xs, (x) => x > 0), "not all positive"); } return xs.reduce((sum, x) => sum + x, 0); }
export function right(): number[] { const ps = [Positive.refine(1), Positive.refine(2)]; return [total(ps), totalOf(Vec.from(ps, 2))]; }
export function written(): number { const ps = [Positive.refine(1), Positive.refine(2)]; const ns: number[] = ps; ns[0] = -5; return total(ps); }
export function copied(): number { const ps = [Positive.refine(1), Positive.refine(2)]; const v = Vec.from(ps, 2); const ns: number[] = ps; ns[0] = -5; return totalOf(v); }
export function guarded(): number { const ns = [1, 2]; if (!ns.every((n) => Positive.is(n))) return 0; const ps: readonly Positive[] = ns; ns[0] = -5; return total(ps); }
export function frozen(): void { const v: readonly number[] = Vec.from([Positive.refine(1)], 1); (v as number[])[0] = -5; }
`;
files["errors.ts"] = `${HEADER}
declare function next(): number;
export function calls(xs: number[]): number { requires: { forall(xs, (x) => x > next()); } return 1; }
export function passes(xs: number[], p: (x: number) => boolean): number { requires: { forall(xs, p); } return 1; }
export function assigns(xs: number[]): number { requires: { forall(xs, (x) => (shared = x) > 0); } return 1; }
`;
files["promises.ts"] = `${HEADER}
export function counted(xs: number[]): number { requires: { forall(xs, (x) => x > 0); } for (let i = 0; i < xs.length; i++) { assert: { Number.isInteger(i) && i >= 0; } assert: { xs[i] > 0; } } return 1; }
export function twice(xs: number[]): number { assert: { forall(xs, (x) => x > 0); } for (const x of xs) { assert: { x > 0; } } return 1; }
export function first(xs: number[], n: number): number { ensures: { result >= n; forall(xs, (x) => x > n); n > 0 && forall(xs, (x) => x > n); } return n; }
export function user(xs: number[]): number { const v = first(xs, 1); assert: { v >= 1; } assert: { forall(xs, (x) => x > 1); } return v; }
`;

files["untyped.ts"] = `import "@typesugar/contracts/syntax";
import { exists, forall } from "@typesugar/contracts";
declare const anything: any;
export const some = exists(anything, (x) => x > 0);
export function positive(xs: number[]): number[] { ensures: { forall(result, (r) => r > 0); } return xs.slice(); }
export function rows(xs: number[][]): number[][] { ensures: { forall(result, (row) => forall(row, (r) => r > 0)); } return xs.slice(); }
export const wrong = forall([1], (x) => x.trim() === "");
`;
files["what-forall-takes.ts"] = `import { exists, forall, range } from "@typesugar/contracts";
export const accepted = [
  forall([1], (x) => x > 0), forall([1] as readonly number[], (x, i) => x > i), forall([1, "a"] as [number, string], (x) => x !== 0),
  exists(new Float64Array(1), (x) => x > 0), forall("ab", (c) => c !== " "), forall(range(0, 3), (i) => i < 3), forall([{ s: "a" }], (x) => x.s),
];
export const rejected = [
  forall(new Map([[1, 1]]), () => true),
  forall(new Set([1]), () => true),
  exists({ a: 1 }, () => true),
  forall({ from: 0, to: 3 }, () => true),
  forall(range(0, 3), (i, at) => i < at),
  forall(range(0n, 3n), () => true),
];
`;

const project = new ContractProject(files, { lib: ["lib.es2022.d.ts"] });

beforeAll(() => contracts.setContractConfig({ mode: "full", proveAtCompileTime: true }));
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

const conditionsOf = (file: string): ContractConditionRecord[] => {
  expect(project.transform(file).errors).toEqual([]);
  return contractsReportFor(project.program).conditions.filter((c) =>
    c.file.fileName.endsWith(`/${file}`)
  );
};

/** Those of `REMOVED` with a `forall` that the type of a frozen array proves. */
const GUARDED = [
  "the elements' refined type, in a Vec",
  "what the elements' refined type widens to",
  "a Vec under another name",
  "a Vec in an inline import",
  "a frozen array",
  "an array frozen twice",
  "a frozen tuple",
  "a frozen array type of the user's",
  "elements of a frozen array, once something has run",
];

describe("a check that a forall proves is removed", () => {
  it.each(Object.keys(REMOVED))("%s", (name) => {
    const conditions = conditionsOf(fileOf.get(name)!).filter((c) => c.kind !== "requires");
    expect(conditions.length).toBeGreaterThan(0);
    const isGuarded = (condition: string): boolean =>
      GUARDED.includes(name) && condition.startsWith("forall(");
    expect(conditions.map((c) => [c.condition, c.outcome])).toEqual(
      conditions.map((c) => [c.condition, isGuarded(c.condition) ? "guarded" : "removed"])
    );
  });
});

describe("a check that nothing proves stays", () => {
  it.each(Object.keys(KEPT))("%s", (name) => {
    const file = fileOf.get(name)!;
    expect(conditionsOf(file).at(-1)?.outcome).toBe("kept");
    const [, breaks] = KEPT[name];
    if (!breaks) return;
    const { f } = project.load(file);
    expect(() => f(...breaks())).toThrow(contracts.ContractError);
  });
});

describe("a condition that can throw is evaluated", () => {
  it.each(Object.keys(THROWS))("%s", (name) => {
    const file = fileOf.get(name)!;
    expect(conditionsOf(file).at(-1)?.outcome).toBe("kept");
    expect(() => project.load(file).f(...THROWS[name][1]())).toThrow(
      /undefined|RangeError|Invalid|range/
    );
  });
});

describe("forall is found by its declaration", () => {
  it.each(Object.entries(NAMES))("%s", (name, [, expected]) => {
    const file = fileOf.get(name)!;
    expect(conditionsOf(file).find((c) => c.kind === "assert")?.outcome).toBe(expected);
    expect(() => project.load(file).f([-1])).toThrow(contracts.ContractError);
  });
});

describe("what a removed check trusts", () => {
  it("is the forall that ran, and that the array is still the same", () => {
    const [, ensured] = conditionsOf(fileOf.get("an element returned from the loop")!);
    const predicate = "forall(xs, (x) => x >= 0 && x <= 9)";
    expect(ensured.trusts).toEqual([
      { source: "body", predicate },
      { source: "object-state", predicate },
    ]);
  });

  it("is the refined type of the elements", () => {
    const trusted = (name: string, type: string, element: string) => {
      const condition = conditionsOf(fileOf.get(name)!).find((c) => c.kind === "assert")!;
      const predicate = `${element} > 0 && Number.isFinite(${element})`;
      expect(condition.trusts).toEqual([
        { source: "refined-element", variable: "v", type, predicate },
        { source: "object-state", predicate },
      ]);
    };
    trusted("the elements' refined type, in a Vec", "Vec<Positive, 3>", "element");
    trusted("an element of a Vec", "Vec<Positive, number>", "x");
  });
});

describe("an array written through a wider type", () => {
  it("is checked where it is passed, and a frozen copy is not", () => {
    const conditions = conditionsOf("aliases.ts");
    expect(conditions.map((c) => [c.owner, c.outcome])).toEqual([
      ["total", "kept"],
      ["totalOf", "guarded"],
    ]);
    const { right, written, copied, guarded, frozen } = project.load("aliases.ts");
    expect(right()).toEqual([3, 3]);
    expect(written).toThrow("not all positive");
    expect(guarded).toThrow("not all positive");
    expect(copied()).toBe(3);
    expect(frozen).toThrow(TypeError);
  });
});

describe("forall in other places", () => {
  it("is checked in an @invariant, by name, of a result and over a range", () => {
    conditionsOf("others.ts");
    const { Levels, named, words, indexed, counts, some, mapped, typed, early, Scales } =
      project.load("others.ts");
    const levels = new Levels();
    levels.add("high");
    expect(() => levels.add(" ")).toThrow("blank level");
    expect(() => named([0])).toThrow(contracts.PreconditionError);
    expect(words("a,b")).toEqual(["a", "b"]);
    expect(() => words("a, b")).toThrow(contracts.PostconditionError);
    expect(() => indexed("a,b")).toThrow(contracts.PostconditionError);
    expect(counts([1, 2])).toBe(2);
    expect(() => counts([1, -2])).toThrow(contracts.PostconditionError);
    expect(() => some([])).toThrow("none is positive");
    expect(() => mapped(new Map([["a", 1]]))).toThrow(TypeError);
    expect(() => typed(new Float64Array([-1]))).toThrow(contracts.PreconditionError);
    expect(early([{ n: 1 }])).toEqual({ n: 1 }); // outside a contract, any predicate will do
    // A `Counts` may be given any two numbers, and TypeScript lets a `Scales` be one.
    expect(() => new Scales().all([-1, 1])).toThrow(contracts.AssertionError);
  });

  it("takes what has a length and indexes, or a range, and nothing else", () => {
    const file = project.program
      .getSourceFiles()
      .find((f) => f.fileName.endsWith("/what-forall-takes.ts"))!;
    const lines = project.program
      .getSemanticDiagnostics(file)
      .map((d) => file.getLineAndCharacterOfPosition(d.start!).line);
    const rejected = file.getLineAndCharacterOfPosition(file.text.indexOf("rejected")).line;
    expect([...new Set(lines)]).toEqual([1, 2, 3, 4, 5, 6].map((n) => rejected + n));
  });

  it("lets a predicate's parameter go without a type where the array has none", () => {
    const file = project.program.getSourceFiles().find((f) => f.fileName.endsWith("/untyped.ts"))!;
    const { program } = project;
    const messages = program
      .getSemanticDiagnostics(file)
      .filter((d) => d.code !== 2304) // `result`, which `typesugar check` leaves out
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
    expect(messages).toEqual(["Property 'trim' does not exist on type 'number'."]);
  });

  it("must have a pure predicate in a condition", () => {
    const { errors } = project.transform("errors.ts");
    expect(errors.map((e) => /this one ([^:]*?)\. Its check/.exec(e)?.[1])).toEqual([
      "calls next, which is not declared @pure",
      "passes p, which is not declared @pure, to forall",
      "assigns to shared",
    ]);
  });

  it("says something of the elements after an assert, and promises a caller nothing", () => {
    const conditions = conditionsOf("promises.ts").filter((c) => c.kind === "assert");
    expect(conditions.map((c) => c.outcome)).toEqual([
      ...["kept", "removed"], // counted
      ...["kept", "removed"], // twice
      ...["removed", "kept"], // user
    ]);
    const published = project.build()["promises.d.ts"];
    expect(published).toContain("@contractEnsures result >= n");
    expect(published).not.toMatch(/forall|exists/);
  });
});
