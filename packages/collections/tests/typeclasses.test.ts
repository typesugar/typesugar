import { describe, it, expect } from "vitest";
import { Chunk } from "effect";
import * as Immutable from "immutable";
import {
  HashMap,
  HashSet,
  arraySeqOf,
  contains,
  difference,
  filterEntries,
  getOrElse,
  hashMapLike,
  hashMutableMapLike,
  hashMutableSetLike,
  hashSetLike,
  intersection,
  nativeMapLike,
  nativeMutableMapLike,
  nativeMutableSetLike,
  nativeSetLike,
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
import {
  mapLaws,
  mutableMapLaws,
  mutableSetLaws,
  persistentMapLaws,
  persistentSetLaws,
  same,
  seqLaws,
  setLaws,
} from "./laws.js";
import { eqNumber, eqString, hashBy, hashString, makeEq, ordNumber } from "@typesugar/std";

const newHashSet = (): HashSet<string> => new HashSet(eqString, hashString);
const newCaseInsensitiveSet = (): HashSet<string> =>
  new HashSet(
    makeEq((a, b) => a.toLowerCase() === b.toLowerCase()),
    hashBy((s: string) => s.toLowerCase(), hashString)
  );
const newHashMap = (): HashMap<string, number> => new HashMap(eqString, hashString);

// Immutable.js's `Set` and `Map` keep the order of up to eight.
const MANY = [..."qwertyuiop"];

describe("SetLike", () => {
  it("Set", () => setLaws(new Set<string>(), nativeSetLike<string>()));
  it("ReadonlySet", () =>
    setLaws<ReadonlySet<string>>(new Set<string>(), readonlySetLike<string>()));
  it("HashSet", () => setLaws(newHashSet(), hashSetLike<string>()));
  it("Immutable.js's Set", () => setLaws(Immutable.Set<string>(), immutableSetLike<string>()));
  it("Immutable.js's OrderedSet", () =>
    setLaws(Immutable.OrderedSet<string>(), orderedSetLike<string>()));

  it("PersistentSetLike", () => {
    persistentSetLaws(Immutable.Set<string>(), immutablePersistentSetLike<string>());
    persistentSetLaws(Immutable.OrderedSet<string>(), orderedPersistentSetLike<string>());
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

  it("PersistentMapLike", () => {
    persistentMapLaws(Immutable.Map<string, number>(), immutablePersistentMapLike());
    persistentMapLaws(Immutable.OrderedMap<string, number>(), orderedPersistentMapLike());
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

describe("Seq", () => {
  it("array", () => seqLaws((xs) => xs, arraySeqOf<string[]>()));
  it("readonly array", () => seqLaws<readonly string[]>((xs) => xs, arraySeqOf()));
  it("string", () => seqLaws((xs) => xs.join(""), stringSeq));
  it("Immutable.js's List", () => seqLaws((xs) => Immutable.List(xs), listSeqOf<string>()));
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
