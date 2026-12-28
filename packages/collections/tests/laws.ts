/**
 * The laws of the typeclasses, and the functions that rest on them, for the
 * collections of any library. `@typesugar/effect`'s tests run them on Effect's.
 */
import { expect } from "vitest";
import {
  difference,
  drop,
  filterEntries,
  getOrElse,
  head,
  intersection,
  isSubsetOf,
  last,
  mapValues,
  take,
  union,
  type MapLike,
  type MutableMapLike,
  type MutableSetLike,
  type PersistentMapLike,
  type PersistentSetLike,
  type Seq,
  type SetLike,
} from "../src/index.js";

type Entry = readonly [string, number];

const ITEMS = [[], ["a"], ["a", "b"], ["b", "c", "b"], ["c", "a", "d", "a"]];
export const same = (a: Iterable<unknown>, b: Iterable<unknown>): void =>
  expect([...a].map((x) => JSON.stringify(x)).sort()).toEqual(
    [...b].map((x) => JSON.stringify(x)).sort()
  );

/** `SetLike`'s laws, and the functions on sets against native sets. */
export function setLaws<S extends Iterable<string>>(empty: S, SL: SetLike<S, string>): void {
  const of = (items: string[]): S => SL.withItems(empty, items);
  for (const xs of ITEMS) {
    const s = of(xs);
    const native = new Set(xs);
    same(s, native);
    expect(SL.size(s)).toBe(native.size);
    for (const k of ["a", "b", "c", "d", "e"]) expect(SL.has(s, k)).toBe(native.has(k));
    for (const ys of ITEMS) {
      const other = of(ys);
      same(union(s, other, SL), new Set([...xs, ...ys]));
      same(
        intersection(s, other, SL),
        [...native].filter((k) => ys.includes(k))
      );
      same(
        difference(s, other, SL),
        [...native].filter((k) => !ys.includes(k))
      );
      expect(isSubsetOf(s, other, SL)).toBe(xs.every((k) => ys.includes(k)));
      same(other, new Set(ys));
    }
    same(s, native);
  }
  same(empty, []);
}

export function mapLaws<M extends Iterable<Entry>>(empty: M, ML: MapLike<M, string, number>): void {
  const entries: Entry[] = [
    ["a", 1],
    ["b", 2],
    ["a", 3],
    ["c", 0],
  ];
  const m = ML.withEntries(empty, entries);
  same(m, new Map(entries));
  expect(ML.size(m)).toBe(3);
  expect([ML.get(m, "a"), ML.get(m, "c"), ML.get(m, "x")]).toEqual([3, 0, undefined]);
  expect([ML.has(m, "c"), ML.has(m, "x")]).toEqual([true, false]);
  expect([getOrElse(m, "c", 9, ML), getOrElse(m, "x", 9, ML)]).toEqual([0, 9]);
  same(
    mapValues(m, (v, k) => v + k.length, ML),
    [
      ["a", 4],
      ["b", 3],
      ["c", 1],
    ]
  );
  same(
    filterEntries(m, (k, v) => k !== "b" && v > 0, ML),
    [["a", 3]]
  );
  same(m, new Map(entries));
  same(empty, []);
}

export function persistentSetLaws<S extends Iterable<string>>(
  empty: S,
  SL: PersistentSetLike<S, string>
): void {
  const one = SL.add(empty, "a");
  const two = SL.add(one, "b");
  same(SL.add(two, "a"), ["a", "b"]);
  same(SL.remove(two, "a"), ["b"]);
  same(SL.remove(two, "x"), ["a", "b"]);
  same(two, ["a", "b"]);
  same(one, ["a"]);
  same(empty, []);
}

export function mutableSetLaws<S extends Iterable<string>>(
  s: S,
  SL: MutableSetLike<S, string>
): void {
  SL.add(s, "a");
  SL.add(s, "b");
  SL.add(s, "a");
  same(s, ["a", "b"]);
  expect([SL.delete(s, "a"), SL.delete(s, "a")]).toEqual([true, false]);
  same(s, ["b"]);
  SL.clear(s);
  same(s, []);
}

export function persistentMapLaws<M extends Iterable<Entry>>(
  empty: M,
  ML: PersistentMapLike<M, string, number>
): void {
  const one = ML.set(empty, "a", 1);
  same(ML.set(one, "a", 2), [["a", 2]]);
  same(ML.remove(one, "a"), []);
  same(ML.remove(one, "x"), [["a", 1]]);
  same(one, [["a", 1]]);
  same(empty, []);
}

export function mutableMapLaws<M extends Iterable<Entry>>(
  m: M,
  ML: MutableMapLike<M, string, number>
): void {
  ML.set(m, "a", 1);
  ML.set(m, "a", 2);
  ML.set(m, "b", 3);
  same(m, [
    ["a", 2],
    ["b", 3],
  ]);
  expect([ML.delete(m, "a"), ML.delete(m, "a")]).toEqual([true, false]);
  ML.clear(m);
  same(m, []);
}

export function seqLaws<S extends Iterable<string>>(
  of: (items: string[]) => S,
  SQ: Seq<S, string>
): void {
  for (const xs of [[], ["a"], ["a", "b", "c", "d"]]) {
    const s = of(xs);
    expect(SQ.length(s)).toBe(xs.length);
    for (let i = -2; i < 6; i++) expect(SQ.nth(s, i)).toBe(xs[i]);
    for (const i of [0.5, 1.5, NaN, Infinity]) expect(SQ.nth(s, i)).toBeUndefined();
    expect(head(s, SQ)).toBe(xs[0]);
    expect(last(s, SQ)).toBe(xs[xs.length - 1]);
    for (let n = 0; n < 6; n++) {
      expect(take(s, n, SQ)).toEqual(xs.slice(0, n));
      expect(drop(s, n, SQ)).toEqual(xs.slice(n));
    }
    expect(take(s, 1.5, SQ)).toEqual(xs.slice(0, 1.5));
    expect(drop(s, 1.5, SQ)).toEqual(xs.slice(1.5));
    expect(drop(s, Infinity, SQ)).toEqual([]);
    expect(take(s, -1, SQ)).toEqual([]);
    expect(drop(s, -1, SQ)).toEqual(xs);
  }
}
