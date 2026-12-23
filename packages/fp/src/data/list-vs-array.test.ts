/**
 * List and NonEmptyList operations give what the same operation on an array
 * gives, over random inputs that include null, undefined and NaN.
 */
import { describe, it, expect } from "vitest";
import * as L from "./list.js";
import * as N from "./nonempty-list.js";
import type { List } from "./list.js";

type Value = number | null | undefined;

/** Repeatable random integers in [0, n). */
function generator(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
}
const random = generator(7);
const pool: Value[] = [0, 1, 2, 3, -1, NaN, null, undefined];
const values = (max: number): Value[] =>
  Array.from({ length: random(max) }, () => pool[random(pool.length)]);
const samples = Array.from({ length: 200 }, () => ({
  a: values(6),
  b: values(5),
  n: random(6) - 1,
}));

const nullOrPositive = (x: Value) => x === null || x! > 0;
const wrap = (x: Value) => [x];
const A = <T>(list: List<T>) => L.toArray(list);
/** `slice(0, i)` where `i` is the first element that fails, or the whole length. */
const prefix = (a: Value[]) => {
  const end = a.findIndex((x) => !nullOrPositive(x));
  return end < 0 ? a.length : end;
};

type Operation = [
  name: string,
  ours: (l: List<Value>, m: List<Value>, n: number) => unknown,
  array: (a: Value[], b: Value[], n: number) => unknown,
];

const listOperations: Operation[] = [
  ["length", (l) => L.length(l), (a) => a.length],
  ["reverse", (l) => A(L.reverse(l)), (a) => [...a].reverse()],
  ["take", (l, _, n) => A(L.take(l, n)), (a, _, n) => a.slice(0, Math.max(0, n))],
  ["drop", (l, _, n) => A(L.drop(l, n)), (a, _, n) => a.slice(Math.max(0, n))],
  ["append", (l, m) => A(L.append(l, m)), (a, b) => [...a, ...b]],
  ["appendOne", (l) => A(L.appendOne(l, 9)), (a) => [...a, 9]],
  ["map", (l) => A(L.map(l, wrap)), (a) => a.map(wrap)],
  ["flatMap", (l, m) => A(L.flatMap(l, () => m)), (a, b) => a.flatMap(() => b)],
  ["filter", (l) => A(L.filter(l, nullOrPositive)), (a) => a.filter(nullOrPositive)],
  ["exists", (l) => L.exists(l, nullOrPositive), (a) => a.some(nullOrPositive)],
  ["forall", (l) => L.forall(l, nullOrPositive), (a) => a.every(nullOrPositive)],
  ["count", (l) => L.count(l, nullOrPositive), (a) => a.filter(nullOrPositive).length],
  ["contains", (l) => L.contains(l, null), (a) => a.includes(null)],
  ["takeWhile", (l) => A(L.takeWhile(l, nullOrPositive)), (a) => a.slice(0, prefix(a))],
  ["dropWhile", (l) => A(L.dropWhile(l, nullOrPositive)), (a) => a.slice(prefix(a))],
  [
    "partition",
    (l) => L.partition(l, nullOrPositive).map((x) => A(x)),
    (a) => [a.filter(nullOrPositive), a.filter((x) => !nullOrPositive(x))],
  ],
  ["zip", (l, m) => A(L.zip(l, m)), (a, b) => a.slice(0, b.length).map((x, i) => [x, b[i]])],
  [
    "foldRight",
    (l) => L.foldRight(l, "", (x, s) => `${x}(${s})`),
    (a) => a.reduceRight<string>((s, x) => `${x}(${s})`, ""),
  ],
];

const nelOperations: [
  name: string,
  ours: (l: N.NonEmptyList<Value>, m: N.NonEmptyList<Value>) => unknown,
  array: (a: Value[], b: Value[]) => unknown,
][] = [
  ["toArray", (l) => N.toArray(l), (a) => a],
  ["reverse", (l) => N.toArray(N.reverse(l)), (a) => [...a].reverse()],
  ["last", (l) => N.last(l), (a) => a.at(-1)],
  ["init", (l) => A(N.init(l)), (a) => a.slice(0, -1)],
  ["map", (l) => N.toArray(N.map(l, wrap)), (a) => a.map(wrap)],
  ["flatMap", (l, m) => N.toArray(N.flatMap(l, () => m)), (a, b) => a.flatMap(() => b)],
  ["concat", (l, m) => N.toArray(N.concat(l, m)), (a, b) => [...a, ...b]],
  ["exists", (l) => N.exists(l, nullOrPositive), (a) => a.some(nullOrPositive)],
  ["forall", (l) => N.forall(l, nullOrPositive), (a) => a.every(nullOrPositive)],
  ["contains", (l) => N.contains(l, null), (a) => a.includes(null)],
  [
    "zip",
    (l, m) => N.toArray(N.zip(l, m)),
    (a, b) => a.slice(0, b.length).map((x, i) => [x, b[i]]),
  ],
  [
    "reduceRight",
    (l) => N.reduceRight(N.map(l, String), (x, y) => `(${x}${y})`),
    (a) => a.map(String).reduceRight((y, x) => `(${x}${y})`),
  ],
];

describe("List agrees with Array", () => {
  for (const [name, ours, array] of listOperations) {
    it(name, () => {
      for (const { a, b, n } of samples) {
        expect(ours(L.fromArray(a), L.fromArray(b), n)).toEqual(array(a, b, n));
      }
    });
  }
});

describe("NonEmptyList agrees with Array", () => {
  const nonEmpty = samples.filter(({ a, b }) => a.length > 0 && b.length > 0);
  for (const [name, ours, array] of nelOperations) {
    it(name, () => {
      for (const { a, b } of nonEmpty) {
        expect(ours(N.unsafeFromArray(a), N.unsafeFromArray(b))).toEqual(array(a, b));
      }
    });
  }
});
