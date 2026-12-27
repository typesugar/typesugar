/**
 * @typesugar/collections showcase: sets and maps that compare by content, and
 * functions that take a collection of any library.
 *
 * Run: typesugar run examples/showcase.ts
 */
import "@typesugar/core/required";
import { assert } from "@typesugar/testing";
import { implicit } from "@typesugar/typeclass";
import type { Eq, Hash } from "@typesugar/std";
import * as Immutable from "immutable";
import "@typesugar/collections/immutable";
import {
  contains,
  difference,
  filterEntries,
  getOrElse,
  HashMap,
  HashSet,
  head,
  intersection,
  isSubsetOf,
  last,
  mapValues,
  sorted,
  take,
  union,
  type MutableMapLike,
} from "@typesugar/collections";

// 1. A set of points: two points with the same coordinates are one element.

/** @derive(Eq, Hash) */
interface Point {
  x: number;
  y: number;
}

const visited = new HashSet<Point>();
visited.add({ x: 1, y: 2 }).add({ x: 1, y: 2 });
assert(visited.size === 1);
assert(visited.has({ x: 1, y: 2 }));

const planned = new HashSet<Point>().add({ x: 1, y: 2 }).add({ x: 3, y: 4 });
assert(union(visited, planned).size === 2);
assert(isSubsetOf(visited, planned));

// 2. The same functions on JavaScript's own collections and on Immutable.js's.

const scores = new Map([
  ["ann", 3],
  ["bob", 5],
]);
const high: Map<string, number> = filterEntries(scores, (_name, score) => score > 4);
assert([...high.keys()].join() === "bob");
assert(getOrElse(scores, "cy", 0) === 0);

const doubled = mapValues(Immutable.Map<string, number>([["ann", 3]]), (score) => score * 2);
assert(doubled.get("ann") === 6);
const admins = Immutable.Set(["ann", "bob"]);
assert(intersection(admins, Immutable.Set(["bob", "cy"])).join() === "bob");
assert(difference(new Set([1, 2]), new Set([2])).size === 1);

// 3. Sequences and anything iterable.

assert(head("typesugar") === "t" && last([1, 2, 3]) === 3);
const entry: [string, number] = ["ann", 3];
assert(last(entry) === 3 && head(["a", "b"] as const) === "a");
assert(take(Immutable.List([5, 6, 7]), 2).join() === "5,6");
assert(sorted(new Set([3, 1, 2])).join() === "1,2,3");
assert(contains(planned, { x: 3, y: 4 }));

// 4. A function of your own, for any map that can be changed.

function memoize<M, K, V>(
  f: (k: K) => V,
  cache: M & Iterable<readonly [K, V]>,
  ML: MutableMapLike<M, K, V> = implicit()
): (k: K) => V {
  return (k) => {
    if (!ML.has(cache, k)) ML.set(cache, k, f(k));
    return ML.get(cache, k) as V;
  };
}

let calls = 0;
const distance = (p: Point): number => {
  calls++;
  return Math.hypot(p.x, p.y);
};
// Two equal points are one key of a `HashMap`, and two of a native `Map`.
const byContent = memoize(distance, new HashMap<Point, number>());
assert(byContent({ x: 3, y: 4 }) === 5 && byContent({ x: 3, y: 4 }) === 5);
assert(calls === 1);
const byReference = memoize(distance, new Map<Point, number>());
assert(byReference({ x: 3, y: 4 }) === 5 && byReference({ x: 3, y: 4 }) === 5);
assert(calls === 3);
