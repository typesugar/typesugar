import { describe, it, expect } from "vitest";
import { eqNumber, hashNumber } from "@typesugar/std";
import {
  HashSet,
  arrayIterable,
  arrayIterableOnce,
  arraySeq,
  arraySeqOf,
  count,
  exists,
  find,
  forAll,
  forEach,
  head,
  mapEntries,
  nativeMapLike,
  nativeSetLike,
  seqContains,
  stringIterable,
  sum,
  toArray,
} from "../src/index.js";

describe("calls from before PEP-079 still work", () => {
  it("on arrays, strings, sets and maps, with their old instances", () => {
    const seen: unknown[] = [];
    forEach([1, 2], (x) => seen.push(x), arrayIterableOnce);
    expect(seen).toEqual([1, 2]);
    expect(toArray("ab", stringIterable)).toEqual(["a", "b"]);
    expect(find([1, 2, 3], (x) => x > 1, arrayIterable)).toBe(2);
    expect(exists(new Set([1]), (x) => x > 1, nativeSetLike<number>())).toBe(false);
    expect(forAll([], () => false, arrayIterable)).toBe(true);
    expect(forAll([1, 2], (x) => x > 1, arrayIterable)).toBe(false);
    expect(count(new HashSet(eqNumber, hashNumber).add(1).add(1))).toBe(1);
    expect(sum([1, 2], arraySeq)).toBe(3);
    expect(mapEntries(new Map([["a", 1]]), nativeMapLike<string, number>())).toEqual([["a", 1]]);
    expect(seqContains([1, 2], 2, arraySeqOf<number>(), eqNumber)).toBe(true);
    expect(head([7], arraySeq)).toBe(7);
  });
});
