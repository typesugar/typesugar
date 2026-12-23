/**
 * HashMap and HashSet against native Map and Set, whose keys are the same when
 * SameValueZero says so. `eqNumber` plus the NaN rule gives the same relation.
 * The sign of zero is not compared: native turns a -0 key into 0, HashMap keeps it.
 */
import { describe, it, expect } from "vitest";
import { HashMap } from "../src/hash-map.js";
import { HashSet } from "../src/hash-set.js";
import {
  eqDate,
  eqNumber,
  hashDate,
  hashNumber,
  makeEq,
  makeHash,
  type Hash,
} from "@typesugar/std";

/** The operations that HashMap and native Map share. */
type MapOps = Pick<Map<number, number>, "set" | "delete" | "get" | "has" | "size" | "clear"> &
  Iterable<[number, number]>;

const KEYS = [0, -0, NaN, 1, 2, 3, 4, 5, 0.5];

/** mulberry32: the same seed always gives the same sequence. */
function randomInts(seed: number): (below: number) => number {
  return (below) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** Everything a caller can see while running one random sequence on `m`. */
function trace(m: MapOps, seed: number): string[] {
  const int = randomInts(seed);
  const log: string[] = [];
  const key = () => KEYS[int(KEYS.length)];
  const change = (value: number): void => {
    const k = key();
    const op = int(12);
    if (op < 7) m.set(k, value);
    else if (op < 11) log.push(`delete ${k}: ${m.delete(k)}`);
    else m.clear();
  };
  const dump = () => log.push(`size ${m.size}: ${[...m].map(([k, v]) => `${k}=${v}`).join(" ")}`);

  for (let i = 0; i < 15; i++) change(i);
  dump();
  for (const k of KEYS) log.push(`${k}: ${m.has(k)} ${m.get(k)}`);

  // Change the map while walking it. Stop changing it after 10 steps, so the walk ends.
  let step = 0;
  for (const [k, v] of m) {
    log.push(`visit ${k}=${v}`);
    if (step++ < 10) change(100 + step);
  }
  dump();
  return log;
}

describe("HashMap behaves like native Map", () => {
  it("in 400 random sequences, with 1 to 4 buckets", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const buckets = 1 + (seed % 4);
      const hash: Hash<number> = { hash: (n) => (n !== n ? 0 : Math.floor(n) % buckets) };
      expect(trace(new HashMap(eqNumber, hash), seed), `seed ${seed}`).toEqual(
        trace(new Map(), seed)
      );
    }
  });
});

// Every key collides, so an implementation that walks buckets would show it.
const oneBucket: Hash<number> = { hash: () => 0 };
const oddOrEven: Hash<number> = { hash: (n) => n % 2 };

describe("iteration", () => {
  it("follows insertion order when keys collide", () => {
    const s = new HashSet(eqNumber, oddOrEven);
    s.add(1).add(2).add(3).add(4);
    expect([...s]).toEqual([1, 2, 3, 4]);
    expect(s.toArray()).toEqual([1, 2, 3, 4]);

    const m = new HashMap<number, string>(eqNumber, oddOrEven);
    m.set(1, "a").set(2, "b").set(3, "c").set(1, "z");
    expect([...m.keys()]).toEqual([1, 2, 3]);
    expect([...m.values()]).toEqual(["z", "b", "c"]);
  });

  it("moves a deleted key to the end when it is added again", () => {
    const s = new HashSet(eqNumber, oneBucket);
    s.add(1).add(2).delete(1);
    s.add(1);
    expect([...s]).toEqual([2, 1]);
  });

  it("visits a key added on the way, whichever bucket it lands in", () => {
    for (const hash of [oneBucket, hashNumber]) {
      const s = new HashSet(eqNumber, hash);
      s.add(1).add(2);
      const seen: number[] = [];
      for (const k of s) {
        seen.push(k);
        if (k === 1) s.add(3);
      }
      expect(seen).toEqual([1, 2, 3]);
    }
  });
});

describe("equal keys and stored values", () => {
  const sameLetter = makeEq<string>((a, b) => a.toLowerCase() === b.toLowerCase());
  const letterHash = makeHash<string>(() => 0);

  it("keeps the first of two equal keys", () => {
    const m = new HashMap<string, number>(sameLetter, letterHash);
    m.set("A", 1).set("a", 2);
    expect([...m]).toEqual([["A", 2]]);
    expect([...new HashSet(sameLetter, letterHash).add("A").add("a")]).toEqual(["A"]);
  });

  it("forEach passes the value, then the key", () => {
    const seen: [number, string][] = [];
    new HashMap<string, number>(sameLetter, letterHash)
      .set("A", 1)
      .forEach((value, key) => seen.push([value, key]));
    expect(seen).toEqual([[1, "A"]]);
  });

  it("getOrElse returns a stored undefined, not the fallback", () => {
    const m = new HashMap<string, number | undefined>(sameLetter, letterHash);
    expect(m.set("A", undefined).getOrElse("A", 7)).toBeUndefined();
  });
});

describe("a key that Eq calls unequal to itself", () => {
  interface Point {
    x: number;
    y: number;
  }
  const eqPoint = makeEq<Point>((a, b) => a.x === b.x && a.y === b.y);
  const hashPoint = makeHash<Point>((p) => p.x * 31 + p.y);

  it("is found and deleted by the same object when a field is NaN", () => {
    const p = { x: NaN, y: 0 };
    const s = new HashSet(eqPoint, hashPoint);
    s.add(p).add(p);
    expect(s.size).toBe(1);
    expect(s.has(p)).toBe(true);
    expect(s.delete(p)).toBe(true);
    expect(s.size).toBe(0);

    const m = new HashMap<Point, string>(eqPoint, hashPoint);
    m.set(p, "a").set(p, "b");
    expect(m.size).toBe(1);
    expect(m.get(p)).toBe("b");
  });

  it("is found by the same object when it is an invalid Date", () => {
    const d = new Date(NaN);
    const s = new HashSet(eqDate, hashDate);
    s.add(d).add(d);
    expect(s.size).toBe(1);
    expect(s.has(d)).toBe(true);
    expect(s.delete(d)).toBe(true);
  });

  it("differs from a copy, which Eq decides", () => {
    const s = new HashSet(eqPoint, hashPoint);
    s.add({ x: NaN, y: 0 }).add({ x: NaN, y: 0 });
    expect(s.size).toBe(2);
  });
});
