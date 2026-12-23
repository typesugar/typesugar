/**
 * What `forall`, `exists` and `range` mean at run time (PEP-069 Wave 5). The
 * prover relies on this meaning, so each test says which values are looked at.
 */

import { describe, it, expect } from "vitest";
import { exists, forall, range, type Range } from "@typesugar/contracts";

const positive = (x: number): boolean => x > 0;

/** The values a predicate is given, with their indexes. */
function visited(over: ArrayLike<unknown>): unknown[] {
  const seen: unknown[] = [];
  forall(over, (value, index) => seen.push([value, index]));
  return seen;
}
function integers(over: Range): number[] {
  const seen: number[] = [];
  forall(over, (i) => seen.push(i));
  return seen;
}

describe("forall and exists over an array", () => {
  it("of no elements", () => {
    expect(forall([], () => false)).toBe(true);
    expect(exists([], () => true)).toBe(false);
  });

  it("read a hole as undefined, as for…of does", () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [, 5];
    expect(forall(sparse, (x) => x! >= 0)).toBe(false);
    expect(sparse.every((x) => x! >= 0)).toBe(true);
    expect(exists(sparse, (x) => x === undefined)).toBe(true);
    expect(visited(new Array(2))).toEqual([
      [undefined, 0],
      [undefined, 1],
    ]);
  });

  it("find NaN not positive, and not negative", () => {
    expect(forall([1, NaN], positive)).toBe(false);
    expect(forall([1, NaN], (x) => !(x < 0))).toBe(true);
    expect(exists([NaN], (x) => x >= 0 || x < 0)).toBe(false);
  });

  it("let what the predicate throws through, and stop at the first answer", () => {
    const fail = (): boolean => {
      throw new Error("from the predicate");
    };
    expect(() => forall([1], fail)).toThrow("from the predicate");
    expect(() => exists([1], fail)).toThrow("from the predicate");
    expect(forall([0, 1], (x, i) => (i === 0 ? x > 0 : fail()))).toBe(false);
    expect(exists([1, 1], (x, i) => (i === 0 ? x > 0 : fail()))).toBe(true);
  });

  it("take any truthy result for true", () => {
    const people = [{ name: "Ada" }, { name: "" }];
    expect(forall(people, (p) => p.name)).toBe(false);
    expect(exists(people, (p) => p.name)).toBe(true);
    expect(forall([1, 2], (x) => x)).toBe(true);
  });

  it("give the predicate the index", () => {
    expect(forall([0, 2, 4], (x, i) => x === 2 * i)).toBe(true);
    expect(visited(["a", "b"])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  it("take a readonly array, a tuple and a typed array", () => {
    const fixed: readonly number[] = Object.freeze([1, 2]);
    const pair: [number, string] = [1, "b"];
    expect(forall(fixed, positive)).toBe(true);
    expect(forall(pair, (x: number | string) => x !== 0)).toBe(true);
    expect(forall(new Float64Array([1, NaN]), positive)).toBe(false);
    expect(exists(new Uint8Array([0, 3]), positive)).toBe(true);
  });

  it("call no method of the array, which a subclass may have its own of", () => {
    class Sly extends Array<number> {
      override findIndex(): number {
        return -1;
      }
      override every(): boolean {
        return true;
      }
      override some(): boolean {
        return false;
      }
      override [Symbol.iterator](): ReturnType<number[][typeof Symbol.iterator]> {
        return [1][Symbol.iterator]();
      }
    }
    const sly = Sly.from([-1]) as Sly;
    expect(forall(sly, positive)).toBe(false);
    expect(exists(sly, (x) => x < 0)).toBe(true);
  });

  it("read the length once", () => {
    let reads = 0;
    const counted = {
      0: 1,
      1: 1,
      get length(): number {
        reads++;
        return 2;
      },
    };
    expect(forall(counted, positive)).toBe(true);
    expect(reads).toBe(2); // is it an array, and how long
  });

  it("refuse anything else: `result` has no type in a postcondition", () => {
    for (const other of [new Map([[1, -1]]), new Set([-1]), {}, 5]) {
      expect(() => forall(other as never, () => false)).toThrow(TypeError);
      expect(() => exists(other as never, () => false)).toThrow(TypeError);
    }
  });
});

describe("range", () => {
  it("is the integers from the first bound up to the second", () => {
    expect(integers(range(0, 3))).toEqual([0, 1, 2]);
    expect(integers(range(-2, 1))).toEqual([-2, -1, 0]);
    expect(exists(range(0, 3), (i) => i === 3)).toBe(false);
  });

  it("is empty when the first bound is not the smaller", () => {
    for (const [from, to] of [
      [3, 0],
      [2, 2],
      [NaN, 3],
      [0, NaN],
      [Infinity, 0],
      [Infinity, Infinity],
      [0, -Infinity],
    ]) {
      expect(integers(range(from, to))).toEqual([]);
      expect(forall(range(from, to), () => false)).toBe(true);
    }
  });

  it("has only the integers between fractions", () => {
    expect(integers(range(0.5, 3))).toEqual([1, 2]);
    expect(integers(range(0, 2.5))).toEqual([0, 1, 2]);
    expect(integers(range(2.2, 2.8))).toEqual([]);
    expect(Object.is(integers(range(-0.5, 1))[0], 0)).toBe(true); // not -0
  });

  it("throws for one that no loop could finish", () => {
    for (const [from, to] of [
      [0, Infinity],
      [-Infinity, 0],
      [0, 2 ** 60],
      [2 ** 53, 2 ** 53 + 2],
    ]) {
      expect(() => range(from, to)).toThrow(RangeError);
    }
  });

  it("may be as large as the integers go, if the answer comes early", () => {
    expect(forall(range(0, Number.MAX_SAFE_INTEGER), (i) => i < 10)).toBe(false);
    expect(exists(range(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER), () => true)).toBe(
      true
    );
  });

  it("can be kept and used again", () => {
    const indexes = range(0, 2);
    expect([integers(indexes), integers(indexes)]).toEqual([
      [0, 1],
      [0, 1],
    ]);
  });
});
