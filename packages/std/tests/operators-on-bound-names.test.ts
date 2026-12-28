/**
 * An operator uses the instance for the type of a name that a comprehension binds, although the
 * checker says `any` for it. Where the left operand's type isn't known and an instance may be meant,
 * as for what a comprehension gives or a name that a `match` arm binds, it is a warning.
 */
import { describe, it, expect } from "vitest";
import type * as ts from "typescript";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const HEAD = `
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/match";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
import "@typesugar/std/syntax/numeric/ops";
import { match, type Destructure, type Eq, type Numeric, type Ord } from "@typesugar/std";
interface Pt { x: number }
/** @impl */
export declare const eqPt: Eq<Pt>;
/** @impl */
export declare const ordPt: Ord<Pt>;
interface V { v: number }
/** @impl */
export declare const numV: Numeric<V>;
declare const p: Pt;
declare const v: V;
declare const pts: Pt[];
declare const vs: V[];
declare function copies<T>(value: T): T[];
`;

function expand(body: string, options: ts.CompilerOptions = {}) {
  const { code, diagnostics } = transformShared(HEAD + body, { options });
  const messages = (severity: string) =>
    diagnostics.filter((d) => d.severity === severity).map((d) => d.message);
  return {
    code: code.slice(code.indexOf("copies")),
    errors: messages("error"),
    warnings: messages("warning"),
  };
}

const inYield = (binds: string, value: string) =>
  expand(`export const r = seq: { ${binds} } yield: { ${value} };`);

describe("an operator on a name that a comprehension binds", () => {
  it.each([
    ["two names", "a << pts; b << pts;", "a === b", "eqPt.equals(a, b)"],
    ["an order", "a << pts; b << pts;", "a < b", "ordPt.lessThan(a, b)"],
    ["a sum", "a << vs; b << vs;", "a + b * a", "numV.add(a, numV.mul(b, a))"],
    ["a name on the left", "a << pts;", "a !== p", "eqPt.notEquals(a, p)"],
    ["a name for a value", "a << pts; k = a;", "k === p", "eqPt.equals(k, p)"],
    ["an operator's result", "a << vs; d = a * a;", "d + a", "numV.add(d, a)"],
    ["a property", "a << [{ at: p }];", "a.at === p", "eqPt.equals(a.at, p)"],
    ["an element", "a << [[p]];", "a[0] === p", "eqPt.equals(a[0], p)"],
    ["an element by its place", "a << ([] as [V, Pt][]);", "a[1] === p", "eqPt.equals(a[1], p)"],
    ["an entry", "a << ([] as Record<string, Pt>[]);", "a.k === p", "eqPt.equals(a.k, p)"],
    [
      "a callback's parameter",
      "a << [pts]; b << pts;",
      "a.filter((q) => q === b)",
      "eqPt.equals(q, b)",
    ],
    [
      "what a callback that reads one finds",
      "a << pts;",
      "pts.find((q) => q === a) === p",
      "eqPt.equals(pts.find(",
    ],
    ["a function that states its type", "a << vs; d = twice(a);", "d + a", "numV.add(d, a)"],
    [
      "a function that returns another type",
      "a << vs; d = seen(a);",
      "d === p",
      "eqPt.equals(d, p)",
    ],
    ["an overload of two arguments beside it", "a << [1];", "at(a) === p", "eqPt.equals(at(a), p)"],
  ])("%s", (_what, binds, value, expected) => {
    const { code, errors, warnings } = expand(`
const twice = (x: V): V => x + x;
const seen = (x: V) => { const y = x + x; return y ? p : p; };
declare function at(i: number): Pt;
declare function at(i: number, other: string): V;
export const r = seq: { ${binds} } yield: { ${value} };`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(code).toContain(expected);
  });

  it("goes by what the block binds, not by an outer variable of that name", () => {
    const outerPoint = expand(
      `const a = p;\nexport const r = seq: { a << [1]; } yield: { a === 1 };`
    );
    expect(outerPoint.code).toContain("a === 1");
    const outerNumber = expand(
      `const a = 1;\nexport const r = seq: { a << pts; } yield: { a === p };`
    );
    expect(outerNumber.code).toContain("eqPt.equals(a, p)");
    const outerSum = expand(
      `const a = v + v;\nexport const r = seq: { a << pts; } yield: { a === p };`
    );
    expect(outerSum.code).toContain("eqPt.equals(a, p)");
  });

  it.each([
    ["an optional chain", "a << ([] as ({ at: Pt } | undefined)[]);", "a?.at === p"],
    ["an element that may not be there", "a << [pts];", "a[0] === p"],
  ])("doesn't give the instance an absent value: %s", (_what, binds, value) => {
    const { code, errors } = expand(`export const r = seq: { ${binds} } yield: { ${value} };`, {
      strict: true,
      noUncheckedIndexedAccess: true,
    });
    expect(errors).toEqual([]);
    expect(code).toMatch(/l === r \|\| \(?l != null && eqPt\.equals\(l, r\)/);
  });

  it("follows a long row of steps, each made from the one before", () => {
    const steps = Array.from({ length: 14 }, (_, i) => `d${i + 1} = d${i} * d${i};`).join(" ");
    const { code, errors } = inYield(`d0 << vs; ${steps}`, "d14 + d0");
    expect(errors).toEqual([]);
    expect(code).toContain("numV.add(d14, d0)");
  });

  it("stops at a value whose own type rests on it", () => {
    const { code, errors } = expand(`
interface Server { port: number }
declare function create(handler: () => unknown): Server;
declare const lib: any;
export const known: Server = create(() => known.port + 1);
export const server = create(() => server.port + 1);
export const untyped = lib.create(() => untyped.port + 1);`);
    expect(errors).toEqual([]);
    expect(code).toContain("server.port + 1");
  });

  it("doesn't give the instance an absent value of a type that isn't known", () => {
    const { code, errors } = expand(`
const xs = seq: { a << pts; } yield: { a };
export const r = seq: { a << pts; } yield: { a === xs[9] };
export const s = p === xs[9];`);
    expect(errors).toEqual([]);
    expect(code).toMatch(/r != null && eqPt\.equals\(l, r\)\)\)\(a, xs\[9\]\)/);
    expect(code).toContain("s = eqPt.equals(p, xs[9])");
  });

  it("leaves primitives alone", () => {
    const { code, warnings } = inYield("a << [1]; b << [2];", "[a === b, a < b, a + b]");
    expect(code).toContain("[a === b, a < b, a + b]");
    expect(warnings).toEqual([]);
    const steps = inYield(
      "a << [1]; b = a + 1; c = a + 2; s = a + `:`;",
      "[b === c, b + c, s + b]"
    );
    expect(steps.code).toContain("[b === c, b + c, s + b]");
    expect(steps.warnings).toEqual([]);
  });

  it("finds the instance of an inner block's binds, made with a function that uses an operator", () => {
    const { errors } = expand(`
const sums = (x: V) => [x + x, x];
export const r = seq: { a << vs; t = sums(a); b << (seq: { c << t; } yield: { c }); } yield: { b };
export const s = seq: { a << vs; b << (seq: { c << [a * a]; } yield: { c }); } yield: { b };`);
    expect(errors).toEqual([]);
  });
});

describe("an operator on a value whose type isn't known", () => {
  // The other operand doesn't say it: the instance for that would be given a value of another type.
  it.each([
    ["a comprehension's result", "const xs = seq: { a << pts; } yield: { a };", "xs[0] === p"],
    ["a sum with one", "const xs = seq: { a << vs; } yield: { a };", "xs[0] + v"],
    ["a match arm's name", "", "match(pts).case([one]).then(one === p).else(false)"],
  ])("is JavaScript's own, with a warning: %s", (_what, before, value) => {
    const { code, errors, warnings } = expand(`${before}\nexport const r = ${value};`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/\[TS9238\].*'(xs\[0\]|one)' isn't known/)]);
    expect(code).toMatch(/(xs\[0\]|one) (===|\+) [pv]/);
  });

  it.each([
    ["a branch", "a << pts;", "(p ? a : p) === p"],
    ["a call that an overload is guessed for", "a << [1];", "get(a) === p"],
    ["a bind that an overload is guessed for", "a << [1]; b << all(a);", "b === p"],
    ["a spread that may be one argument or two", "a << ([] as [number][]);", "sq(...a) === p"],
    ["a type parameter", "a << pts; b << copies(a);", "same(b) === p"],
  ])("made from a bound name: %s", (_what, binds, value) => {
    const { warnings } = expand(`
declare function get(x: string): V;
declare function get(x: number): Pt;
declare function all(x: string): V[];
declare function all(x: number): Pt[];
declare function sq(i: number): V;
declare function sq(i: number, other: number): Pt;
declare function same<T>(value: T): T;
export const r = seq: { ${binds} } yield: { ${value} };`);
    expect(warnings).toEqual([expect.stringContaining("[TS9238]")]);
  });

  it("isn't warned about beside a primitive, or a type without an instance", () => {
    const { warnings } = expand(`
declare const other: { y: string };
const xs = seq: { a << pts; } yield: { a };
export const r = [xs[0] === other, xs.length === 1, xs[0] === null];`);
    expect(warnings).toEqual([]);
  });

  it("names both operands when neither's type is known", () => {
    const binds = "a << pts; b << copies(a); c << copies(a);";
    const { code, warnings } = inYield(binds, "b === c");
    expect(code).toContain("b === c");
    expect(warnings).toEqual([
      expect.stringMatching(/\[TS9238\].* the type of 'b' and 'c' isn't known/),
    ]);
    const stated = inYield(binds, "(b as Pt) === c");
    expect(stated.code).toContain("eqPt.equals(");
    expect(stated.warnings).toEqual([]);
  });

  it("warns for an operator with one operand too", () => {
    const { code, warnings } = expand(`
/** @typeclass */
export interface Neg<A> {
  /** @op - */
  negate(a: A): A;
}
/** @impl */ export declare const negV: Neg<V>;
const xs = seq: { a << vs; } yield: { a };
export const r = [-xs[0], -(xs[0] as V)];
export const s = seq: { a << vs; } yield: { -a };
`);
    expect(code).toContain("[-xs[0], negV.negate((xs[0] as V))]");
    expect(code).toContain("=> negV.negate(a)");
    expect(warnings).toEqual([expect.stringContaining("the type of 'xs[0]' isn't known")]);
  });

  // The macro rebuilds what a guard compares, and that has no text of its own.
  it("reads a match in the guard of a `match:` arm", () => {
    const { errors, warnings } = expand(`
interface Pin { kind: "a"; at: Pt }
export function f(q: Pin | { kind: "b" }): number {
  match: switch (q) {
    case { kind: "a", at } && match(at).case({ x }).then(x).else(at) === p: return 1;
    default: return 0;
  }
}`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("the type of '...' isn't known")]);
  });

  it("leaves a value that is declared `any` to JavaScript", () => {
    const { code, warnings } = expand(`declare const any: any;\nexport const r = any === p;`);
    expect(code).toContain("any === p");
    expect(warnings).toEqual([]);
  });
});
