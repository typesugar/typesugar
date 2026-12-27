import { describe, it, expect } from "vitest";
import { Chunk, HashMap as EffectMap, HashSet as EffectSet } from "effect";
import * as Immutable from "immutable";
import {
  HashMap,
  HashSet,
  arraySeqOf,
  contains,
  difference,
  drop,
  filterEntries,
  getOrElse,
  hashMapLike,
  hashMutableMapLike,
  hashMutableSetLike,
  hashSetLike,
  head,
  intersection,
  isSubsetOf,
  last,
  mapValues,
  nativeMapLike,
  nativeMutableMapLike,
  nativeMutableSetLike,
  nativeSetLike,
  readonlyArraySeqOf,
  readonlyMapLike,
  readonlySetLike,
  sorted,
  stringSeq,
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
import {
  immutableMapLike,
  immutablePersistentMapLike,
  immutablePersistentSetLike,
  immutableSetLike,
  listSeqOf,
  orderedMapLike,
  orderedPersistentMapLike,
  orderedPersistentSetLike,
  orderedSetLike,
} from "../src/immutable.js";
import { eqNumber, eqString, hashBy, hashString, makeEq, ordNumber } from "@typesugar/std";

type Entry = readonly [string, number];

// Effect's collections, as someone who has only the typeclasses would write them.
const effectSet: PersistentSetLike<EffectSet.HashSet<string>, string> = {
  has: EffectSet.has,
  size: EffectSet.size,
  withItems: (_s, items) => EffectSet.fromIterable(items),
  add: EffectSet.add,
  remove: EffectSet.remove,
};
const effectMap: PersistentMapLike<EffectMap.HashMap<string, number>, string, number> = {
  get: (m, k) => {
    const found = EffectMap.get(m, k);
    return found._tag === "Some" ? found.value : undefined;
  },
  has: EffectMap.has,
  size: EffectMap.size,
  withEntries: (_m, entries) => EffectMap.fromIterable(entries),
  set: EffectMap.set,
  remove: EffectMap.remove,
};
const chunkSeq: Seq<Chunk.Chunk<string>, string> = {
  length: Chunk.size,
  nth: (s, i) => (i >= 0 && i < Chunk.size(s) ? Chunk.unsafeGet(s, i) : undefined),
};

const newHashSet = (): HashSet<string> => new HashSet(eqString, hashString);
const newCaseInsensitiveSet = (): HashSet<string> =>
  new HashSet(
    makeEq((a, b) => a.toLowerCase() === b.toLowerCase()),
    hashBy((s: string) => s.toLowerCase(), hashString)
  );
const newHashMap = (): HashMap<string, number> => new HashMap(eqString, hashString);

const ITEMS = [[], ["a"], ["a", "b"], ["b", "c", "b"], ["c", "a", "d", "a"]];
// Immutable.js's `Set` and `Map` keep the order of up to eight.
const MANY = [..."qwertyuiop"];
const same = (a: Iterable<unknown>, b: Iterable<unknown>): void =>
  expect([...a].map((x) => JSON.stringify(x)).sort()).toEqual(
    [...b].map((x) => JSON.stringify(x)).sort()
  );

/** `SetLike`'s laws, and the functions on sets against native sets. */
function setLaws<S extends Iterable<string>>(empty: S, SL: SetLike<S, string>): void {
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

function mapLaws<M extends Iterable<Entry>>(empty: M, ML: MapLike<M, string, number>): void {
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

function persistentSetLaws<S extends Iterable<string>>(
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

function mutableSetLaws<S extends Iterable<string>>(s: S, SL: MutableSetLike<S, string>): void {
  SL.add(s, "a");
  SL.add(s, "b");
  SL.add(s, "a");
  same(s, ["a", "b"]);
  expect([SL.delete(s, "a"), SL.delete(s, "a")]).toEqual([true, false]);
  same(s, ["b"]);
  SL.clear(s);
  same(s, []);
}

function persistentMapLaws<M extends Iterable<Entry>>(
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

function mutableMapLaws<M extends Iterable<Entry>>(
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

function seqLaws<S extends Iterable<string>>(of: (items: string[]) => S, SQ: Seq<S, string>): void {
  for (const xs of [[], ["a"], ["a", "b", "c", "d"]]) {
    const s = of(xs);
    expect(SQ.length(s)).toBe(xs.length);
    for (let i = -2; i < 6; i++) expect(SQ.nth(s, i)).toBe(xs[i]);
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

describe("SetLike", () => {
  it("Set", () => setLaws(new Set<string>(), nativeSetLike<string>()));
  it("ReadonlySet", () =>
    setLaws<ReadonlySet<string>>(new Set<string>(), readonlySetLike<string>()));
  it("HashSet", () => setLaws(newHashSet(), hashSetLike<string>()));
  it("Immutable.js's Set", () => setLaws(Immutable.Set<string>(), immutableSetLike<string>()));
  it("Immutable.js's OrderedSet", () =>
    setLaws(Immutable.OrderedSet<string>(), orderedSetLike<string>()));
  it("Effect's HashSet", () => setLaws(EffectSet.empty<string>(), effectSet));

  it("PersistentSetLike", () => {
    persistentSetLaws(Immutable.Set<string>(), immutablePersistentSetLike<string>());
    persistentSetLaws(Immutable.OrderedSet<string>(), orderedPersistentSetLike<string>());
    persistentSetLaws(EffectSet.empty<string>(), effectSet);
  });

  it("MutableSetLike", () => {
    mutableSetLaws(new Set<string>(), nativeMutableSetLike<string>());
    mutableSetLaws(newHashSet(), hashMutableSetLike<string>());
  });

  it("keeps the Eq and Hash of a HashSet", () => {
    const tags = newCaseInsensitiveSet().add("TypeScript");
    const all = union(tags, newHashSet().add("typescript").add("Rust"), hashSetLike<string>());
    same(all, ["TypeScript", "Rust"]);
    expect(all.has("RUST")).toBe(true);
  });

  it("asks each HashSet by its own Eq what is in it", () => {
    const ci = newCaseInsensitiveSet().add("A");
    const cs = newHashSet().add("a");
    same(intersection(cs, ci, hashSetLike<string>()), ["a"]);
    same(intersection(ci, cs, hashSetLike<string>()), []);
    same(difference(ci, cs, hashSetLike<string>()), ["A"]);
  });

  it("Immutable.js's sets and maps take what the iterable gives", () => {
    const mutable = Immutable.Set(["a"]).asMutable();
    for (const SL of [immutableSetLike<string>(), orderedSetLike<string>()]) {
      expect(SL.size(SL.withItems(Immutable.OrderedSet() as never, "💩"))).toBe(1);
    }
    const copy = immutableSetLike<string>().withItems(Immutable.Set(), mutable);
    mutable.add("b");
    same(copy, ["a"]);

    const mutableMap = Immutable.Map([["a", 1]] as [string, number][]).asMutable();
    const entries = immutableMapLike<string, number>().withEntries(Immutable.Map(), mutableMap);
    mutableMap.set("b", 2);
    same(entries, [["a", 1]]);
  });

  it("keeps the order of an OrderedSet", () => {
    const a = Immutable.OrderedSet(MANY);
    const kept = difference(a, Immutable.OrderedSet([MANY[0]]), orderedSetLike<string>());
    expect([...kept.add("b")]).toEqual([...MANY.slice(1), "b"]);
  });
});

describe("MapLike", () => {
  it("Map", () => mapLaws(new Map<string, number>(), nativeMapLike<string, number>()));
  it("ReadonlyMap", () =>
    mapLaws<ReadonlyMap<string, number>>(
      new Map<string, number>(),
      readonlyMapLike<string, number>()
    ));
  it("HashMap", () => mapLaws(newHashMap(), hashMapLike<string, number>()));
  it("Immutable.js's Map", () =>
    mapLaws(Immutable.Map<string, number>(), immutableMapLike<string, number>()));
  it("Immutable.js's OrderedMap", () =>
    mapLaws(Immutable.OrderedMap<string, number>(), orderedMapLike<string, number>()));
  it("keeps the order of an OrderedMap", () => {
    const m = Immutable.OrderedMap(MANY.map((k, i): [string, number] => [k, i]));
    const kept = filterEntries(m, (k) => k !== MANY[0], orderedMapLike<string, number>());
    expect([...kept.keys()]).toEqual(MANY.slice(1));
  });
  it("Effect's HashMap", () => mapLaws(EffectMap.empty<string, number>(), effectMap));

  it("PersistentMapLike", () => {
    persistentMapLaws(Immutable.Map<string, number>(), immutablePersistentMapLike());
    persistentMapLaws(Immutable.OrderedMap<string, number>(), orderedPersistentMapLike());
    persistentMapLaws(EffectMap.empty<string, number>(), effectMap);
  });

  it("MutableMapLike", () => {
    mutableMapLaws(new Map<string, number>(), nativeMutableMapLike());
    mutableMapLaws(newHashMap(), hashMutableMapLike());
  });

  it("getOrElse gives a stored undefined, not the fallback", () => {
    const m = new Map<string, number | undefined>([["a", undefined]]);
    expect(getOrElse(m, "a", 1, nativeMapLike())).toBeUndefined();
  });
});

describe("a program that is generic in the collection (the README's memoize)", () => {
  function memoize<M, K, V>(
    f: (k: K) => V,
    cache: M & Iterable<readonly [K, V]>,
    ML: MutableMapLike<M, K, V>
  ): (k: K) => V {
    return (k) => {
      if (!ML.has(cache, k)) ML.set(cache, k, f(k));
      return ML.get(cache, k) as V;
    };
  }

  it("caches by what the map compares by", () => {
    let calls = 0;
    const area = (r: { w: number; h: number }): number => (calls++, r.w * r.h);
    type Rect = Parameters<typeof area>[0];
    const byIdentity = memoize(area, new Map<Rect, number>(), nativeMutableMapLike());
    expect([byIdentity({ w: 2, h: 3 }), byIdentity({ w: 2, h: 3 }), calls]).toEqual([6, 6, 2]);

    const eqRect = makeEq<Rect>((a, b) => a.w === b.w && a.h === b.h);
    const cache = new HashMap<Rect, number>(eqRect, { hash: (r) => r.w * 31 + r.h });
    const byContent = memoize(area, cache, hashMutableMapLike());
    expect([byContent({ w: 2, h: 3 }), byContent({ w: 2, h: 3 }), calls]).toEqual([6, 6, 3]);
  });
});

describe("Seq", () => {
  it("array", () => seqLaws((xs) => xs, arraySeqOf<string>()));
  it("readonly array", () => seqLaws<readonly string[]>((xs) => xs, readonlyArraySeqOf<string>()));
  it("string", () => seqLaws((xs) => xs.join(""), stringSeq));
  it("Immutable.js's List", () => seqLaws((xs) => Immutable.List(xs), listSeqOf<string>()));
  it("Effect's Chunk", () => seqLaws((xs) => Chunk.fromIterable(xs), chunkSeq));
});

describe("anything iterable", () => {
  it("sorted", () => {
    expect(sorted([3, 1, 2], ordNumber)).toEqual([1, 2, 3]);
    expect(sorted(new Set([3, 1, 2]), ordNumber)).toEqual([1, 2, 3]);
    expect(sorted(Immutable.List([3, 1, 2]), ordNumber)).toEqual([1, 2, 3]);
    expect(sorted(Chunk.make(3, 1, 2), ordNumber)).toEqual([1, 2, 3]);
  });

  it("contains", () => {
    expect(contains(new Set([1, 2]), 2, eqNumber)).toBe(true);
    expect(contains(Immutable.List([1, 2]), 3, eqNumber)).toBe(false);
  });
});
