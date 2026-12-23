/**
 * `frozen(refinement)` and `freeze(value)`: their values are frozen, and no value that isn't
 * has their type.
 */
import { describe, it, expect } from "vitest";
import {
  composeRefinements,
  freeze,
  frozen,
  refinement,
  unsafeFrozenRefine,
  type Frozen,
  type Refined,
} from "../src/index.js";
import { typeErrorsOf } from "./helpers.js";

type Bounds = { lo: number; hi: number };
const Plain = refinement<Bounds, "Interval">((i) => i.lo <= i.hi, "Interval");
const Interval = frozen(Plain);
const Short = refinement<Bounds, "Short">((i) => i.hi - i.lo < 10, "Short");

describe("frozen(refinement)", () => {
  it.each(["refine", "from"] as const)("%s freezes the value it is given", (method) => {
    const raw = { lo: 0, hi: 5 };
    expect(Interval[method](raw)).toBe(raw);
    expect(() => (raw.hi = -5)).toThrow(TypeError);
  });

  it("safe freezes a value that passed", () => {
    const raw = { lo: 0, hi: 5 };
    expect(Interval.safe(raw)).toEqual({ ok: true, value: raw });
    expect(Object.isFrozen(raw)).toBe(true);
  });

  it("freezes nothing that fails", () => {
    const wrong = { lo: 5, hi: 0 };
    expect(() => Interval.refine(wrong)).toThrow(/not a valid Interval/);
    expect(Interval.from(wrong)).toBeUndefined();
    expect(Interval.safe(wrong)).toMatchObject({ ok: false });
    expect(Object.isFrozen(wrong)).toBe(false);
  });

  it("is: only for a value that is frozen already", () => {
    const raw = { lo: 0, hi: 5 };
    expect(Interval.is(raw)).toBe(false);
    expect(Object.isFrozen(raw)).toBe(false);
    expect(Interval.is(Object.freeze(raw))).toBe(true);
    expect(Interval.is(Object.freeze({ lo: 5, hi: 0 }))).toBe(false);
  });

  it("refuses a typed array, which can't be frozen", () => {
    const Bytes = refinement<object, "Bytes">(() => true, "Bytes");
    expect(() => frozen(Bytes).refine(new Uint8Array(1))).toThrow(TypeError);
  });

  it("unsafeFrozenRefine freezes, and tests nothing", () => {
    const raw = { lo: 5, hi: 0 };
    expect(unsafeFrozenRefine<Frozen<Refined<Bounds, "Interval">>>(raw)).toBe(raw);
    expect(Object.isFrozen(raw)).toBe(true);
  });
});

describe("freeze", () => {
  it("freezes the array itself, not a copy", () => {
    const xs = [1, 2];
    expect(freeze(xs)).toBe(xs);
    expect(() => xs.push(3)).toThrow(TypeError);
  });
});

it("a composition tests both, then freezes", () => {
  const Both = frozen(composeRefinements(Plain, Short, "Both"));
  expect(Object.isFrozen(Both.refine({ lo: 0, hi: 5 }))).toBe(true);
  expect(Both.from({ lo: 0, hi: 50 })).toBeUndefined();
  expect(Both.from({ lo: 5, hi: 0 })).toBeUndefined();
});

const HEADER = `import {
  composeRefinements, freeze, frozen, refinement, unsafeFrozenRefine, unsafeRefine, Vec, widen, widenTo,
  type BaseOf, type Freezable, type Frozen, type NonEmptyArray, Positive, type Refined,
} from "@typesugar/type-system";
type Bounds = { lo: number; hi: number };
type Interval = Frozen<Refined<Bounds, "Interval">>;
const Plain = refinement<Bounds, "Interval">((i) => i.lo <= i.hi, "Interval");
const Interval = frozen(Plain);
type Wide = Frozen<Refined<Bounds, "Wide">>;
const Wide = frozen(refinement((i: Bounds) => i.lo < i.hi + 9, "Wide"));
type Names = Frozen<Refined<string[], "Names">>;
const Names = frozen(refinement<string[], "Names">((ns) => ns.length > 0, "Names"));
type Pair = Frozen<Refined<[number, string], "Pair">>;
const Pair = frozen(refinement<[number, string], "Pair">(([n, s]) => s.length === n, "Pair"));
type Levels = Frozen<Positive[]>;
type List<T> = Frozen<T[]>;
declare const raw: Bounds;
declare const i: Interval;
declare const names: Names;
declare const pair: Pair;
declare const ps: Positive[];
declare const levels: Levels;
declare function take(i: Interval): void;
interface Other { readonly other: string }
declare function total(xs: Levels): number;
`;

// In plain TypeScript, with no plugin.
describe("the type of a frozen value", () => {
  const RIGHT = [
    "take(Interval.refine(raw)); take(Interval.refine(i));",
    "if (Interval.is(raw)) take(raw);",
    "const all: Interval[] = [raw, i].filter((x) => Interval.is(x)); if (!Interval.is(raw)) raw.hi = 1;",
    "const r = Interval.safe(raw); if (r.ok) take(r.value);",
    "const wide: Bounds = i; const base: BaseOf<Interval> = raw;",
    "take(unsafeFrozenRefine<Interval>(raw));",
    "const w: Wide = widen<Wide>(i); const t: Wide = widenTo(i, Wide);",
    'const b: Frozen<Refined<Bounds, "Both">> = frozen(composeRefinements(Plain, Plain, "Both")).refine(raw);',
    "Names.refine(names); const first: string = names[0]; const some: string[] = names.map((n) => n);",
    "const n: number = pair[0]; const s: string = pair[1]; Pair.refine([1, 'a']); const two: 2 = pair.length;",
    "const v: Vec<number, 2> = unsafeFrozenRefine<Vec<number, 2>>([1, 2]);",
    "const p: Positive = unsafeRefine<Positive>(1);",
    "const xs: Levels = freeze(ps); total(freeze([Positive.refine(1)])); total(freeze([...levels]));",
    "for (const p of levels) p.toFixed(); const ns: readonly number[] = levels; const p: Positive = levels[0];",
    "const c: Frozen<Bounds> = freeze({ lo: 1, hi: 2 }); const d: Frozen<Bounds> = i;",
    "const t: Frozen<[number, string]> = freeze<[number, string]>([1, 'a']); const n: number = t[0];",
    "const again: Levels = freeze(levels); const same: Frozen<Levels> = levels;",
    "const v = Vec.from([1, 2]); const f: Frozen<typeof v> = v; const xs: Frozen<number[]> = v;",
    "declare const e: Frozen<NonEmptyArray<number>>; const n: number = e[0]; for (const x of e) x.toFixed();",
    "function f<T>(xs: List<T>): readonly T[] { for (const x of xs) return [x]; return xs.map((x) => x); } f(levels);",
    "function g<T>(xs: T[]): List<T> { return freeze(xs); } const xs: Levels = g(ps);",
    "function h<T extends Freezable & { readonly name?: string }>(x: T): Frozen<T> { return freeze(x); }",
    "function show<T extends object>(x: Frozen<T>): void {} show(i); show(levels); show(freeze(raw));",
    "declare const either: Frozen<Bounds | string[]>; if (!('length' in either)) either.lo;",
  ];
  const WRONG = [
    "take(raw);",
    "take(Plain.refine(raw)); // the same base and brand, not frozen",
    "take(freeze(raw)); // frozen, not tested",
    "freeze(Plain.refine(raw)); // may have changed since it was tested",
    "const mk = <T extends Freezable>(x: T): Frozen<T> => freeze(x); mk(Plain.refine(raw));",
    "const mk = <T extends Freezable>(x: T) => freeze({ ...x }); mk({ ...Plain.refine(raw), hi: -5 });",
    "take({ ...i });",
    "take({ ...i, hi: -5 });",
    "declare const m: { -readonly [K in keyof Interval]: Interval[K] }; take(m);",
    "declare const m: Required<Interval>; take(m);",
    'declare const m: Omit<Interval, "x">; take(m);',
    "i.hi = 3;",
    'names.push("a");',
    "const mutable: string[] = names;",
    "pair[0] = 3;",
    "total(ps);",
    "total([Positive.refine(1)]);",
    "total(levels.map((p) => p));",
    "total([...levels]);",
    "total(freeze([1, 2]));",
    "levels[0] = Positive.refine(1);",
    "levels.push(Positive.refine(1));",
    "const ns: number[] = levels;",
    "const c: Frozen<Bounds> = raw;",
    "freeze(new Map<string, number>());",
    "type M = Frozen<Set<number>>;",
    "freeze(new Date());",
    "freeze(new Uint8Array(1));",
    "freeze(() => 1);",
    'frozen(refinement((m: Map<string, number>) => m.size > 0, "Full"));',
    "take(unsafeRefine<Interval>(raw));",
    "const u: Interval = unsafeRefine(raw);",
    "const v = unsafeRefine<Vec<number, 1>>([1]);",
    "take(widen<Interval>(Plain.refine(raw)));",
    "take(widenTo(Plain.refine(raw), Interval));",
    'composeRefinements(Interval, Plain, "Both"); // its test asks for a frozen value',
    "frozen(Interval);",
    'frozen(refinement<Interval, "Tight">((x) => x.hi < 100, "Tight")); // would be never',
    // what makes a value gives it a type, not `never`, which can be used for any
    "const o: Other = Interval.refine(raw);",
    "const o: Other = Interval.from(raw)!;",
    "const r = Interval.safe(raw); if (r.ok) { const o: Other = r.value; }",
    "if (Interval.is(raw)) { const o: Other = raw; }",
    "const o: Other = freeze(raw);",
    "const o: Other = widen<Wide>(i);",
    "const o: Other = widenTo(i, Wide);",
    "const o: Other = unsafeFrozenRefine<Interval>(raw);",
    'const o: Other = frozen(composeRefinements(Plain, Plain, "Both")).refine(raw);',
    "function f<T extends Freezable>(x: T): Other { return freeze(x); }",
    "unsafeFrozenRefine<Positive>(1);",
    "unsafeFrozenRefine<Levels>(ps);",
  ];
  const errors = (statements: readonly string[]) => {
    const messages = typeErrorsOf(statements.map((statement) => HEADER + statement));
    return Object.fromEntries(statements.map((statement, i) => [statement, messages[i].length]));
  };

  it("is that of a value which was frozen", () => {
    expect(errors(RIGHT)).toEqual(Object.fromEntries(RIGHT.map((statement) => [statement, 0])));
  });

  it("is that of nothing else, and only for reading", () => {
    expect(errors(WRONG)).toEqual(Object.fromEntries(WRONG.map((statement) => [statement, 1])));
  });
});
