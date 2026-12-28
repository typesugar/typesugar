/**
 * `@typesugar/collections`' typeclasses for Effect's collections: their laws, and
 * programs that find the instances through the real transformer.
 */
import { createRequire } from "node:module";
import { Chunk, Data, HashMap, HashSet, Option } from "effect";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  mapLaws,
  persistentMapLaws,
  persistentSetLaws,
  seqLaws,
  setLaws,
} from "../../collections/tests/laws.js";
import "../src/macros.js";
import {
  chunkSeqOf,
  effectMapLike,
  effectPersistentMapLike,
  effectPersistentSetLike,
  effectSetLike,
} from "../src/index.js";
import { runEmitted, singleFilePipeline } from "./shared-pipeline.js";

describe("the laws", () => {
  it("HashSet", () => {
    setLaws(HashSet.empty<string>(), effectSetLike<string>());
    setLaws(HashSet.empty<string>(), effectPersistentSetLike<string>());
    persistentSetLaws(HashSet.empty<string>(), effectPersistentSetLike<string>());
  });

  it("HashMap", () => {
    mapLaws(HashMap.empty<string, number>(), effectMapLike<string, number>());
    mapLaws(HashMap.empty<string, number>(), effectPersistentMapLike<string, number>());
    persistentMapLaws(HashMap.empty<string, number>(), effectPersistentMapLike<string, number>());
  });

  it("Chunk, however it is stored", () => {
    seqLaws((xs) => Chunk.fromIterable(xs), chunkSeqOf<Chunk.Chunk<string>>());
    seqLaws(
      (xs) => Chunk.drop(Chunk.fromIterable(["z", ...xs]), 1),
      chunkSeqOf<Chunk.Chunk<string>>()
    );
    seqLaws(
      (xs) => xs.reduce((c, x) => Chunk.append(c, x), Chunk.empty<string>()),
      chunkSeqOf<Chunk.Chunk<string>>()
    );
  });
});

const { expand } = singleFilePipeline("__effect_collections_input.ts", {
  target: ts.ScriptTarget.ES2022,
  strict: true,
});
const req = createRequire(import.meta.url);

/** Run the program, which must expand without an error or a warning, and return its exports. */
function run(src: string): Record<string, any> {
  const { code, errors, warnings } = expand(src);
  expect([...errors, ...warnings]).toEqual([]);
  return runEmitted(code, req);
}

const imports = `
import "@typesugar/effect";
import { Chunk, Data, HashMap, HashSet } from "effect";
`;

describe("a program", () => {
  it("calls the functions on sets, whose elements are compared by Effect's Equal", () => {
    const m = run(`${imports}
import { difference, intersection, isSubsetOf, union } from "@typesugar/collections";
const point = (x: number) => Data.struct({ x });
const a = HashSet.make(point(1), point(2));
const b = HashSet.make(point(2), point(3));
export const all: HashSet.HashSet<{ readonly x: number }> = union(a, b);
export const answers = [
  HashSet.size(all),
  HashSet.size(intersection(a, b)),
  HashSet.has(difference(a, b), point(1)),
  isSubsetOf(a, all),
];
`);
    expect(HashSet.isHashSet(m.all)).toBe(true);
    expect(HashSet.has(m.all, Data.struct({ x: 3 }))).toBe(true);
    expect(m.answers).toEqual([3, 1, true, true]);
  });

  it("calls the functions on maps, and knows the types in their callbacks", () => {
    const m = run(`${imports}
import { filterEntries, getOrElse, mapValues } from "@typesugar/collections";
const scores = HashMap.make(["ann", 3], ["bob", 5]);
const high = filterEntries(scores, (name, score) => name.length > 0 && score.toFixed(0) > "4");
const doubled: HashMap.HashMap<string, number> = mapValues(high, (score) => score * 2);
export const answers = [getOrElse(doubled, "bob", 0), getOrElse(doubled, "ann", 0)];
export const kept = high;
`);
    expect(m.answers).toEqual([10, 0]);
    expect(HashMap.get(m.kept, "bob")).toEqual(Option.some(5));
  });

  it("calls the functions on a Chunk, and on one that is never empty", () => {
    const m = run(`${imports}
import { contains, drop, head, last, sorted, take } from "@typesugar/collections";
const some = Chunk.make(3, 1, 2);
const any: Chunk.Chunk<string> = Chunk.fromIterable(["x", "y"]);
const first: number | undefined = head(some);
export const answers = [first, last(some), take(some, 2), drop(some, 2), head(any), sorted(some), contains(some, 1)];
`);
    expect(m.answers).toEqual([3, 2, [3, 1], [2], "x", [1, 2, 3], true]);
  });

  it("is generic in the collection", () => {
    const m = run(`${imports}
import { implicit, type Implicit } from "typesugar";
import type { PersistentMapLike, PersistentSetLike } from "@typesugar/collections";
function count<M, K>(words: Iterable<K>, empty: M & Iterable<readonly [K, number]>, ML: Implicit<PersistentMapLike<M, K, number>> = implicit()): M {
  let counts: M = empty;
  for (const w of words) counts = ML.set(counts, w, (ML.get(counts, w) ?? 0) + 1);
  return counts;
}
function toggle<S, K>(s: S & Iterable<K>, k: NoInfer<K>, SL: Implicit<PersistentSetLike<S, K>> = implicit()): S {
  return SL.has(s, k) ? SL.remove(s, k) : SL.add(s, k);
}
export const counts = count(["a", "b", "a"], HashMap.empty<string, number>());
export const toggled = toggle(toggle(HashSet.make(1, 2), 2), 3);
`);
    expect([...m.counts].sort()).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    expect([...m.toggled].sort()).toEqual([1, 3]);
  });

  it("uses the file's own instance where it has one", () => {
    const m = run(`${imports}
import { union, type SetLike } from "@typesugar/collections";
let calls = 0;
/** @impl */
export function ownSetLike<K>(): SetLike<HashSet.HashSet<K>, K> {
  return { has: HashSet.has, size: HashSet.size, withItems: (_s, items) => (calls++, HashSet.fromIterable(items)) };
}
export const answers = [HashSet.size(union(HashSet.make(1), HashSet.make(2))), calls];
`);
    expect(m.answers).toEqual([2, 1]);
  });
});
