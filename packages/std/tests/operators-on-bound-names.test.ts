/**
 * An operator uses the instance for a value whose type a macro decides, although the checker says
 * `any` for it: a name that a comprehension or a `match` arm binds, what a comprehension gives, or
 * what a derived constructor makes. Where no operand's type is known, it is a warning.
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
  ])("%s", (_what, binds, value, expected) => {
    const { code, errors, warnings } = inYield(binds, value);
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

  it("leaves primitives alone", () => {
    const { code, warnings } = inYield("a << [1]; b << [2];", "[a === b, a < b, a + b]");
    expect(code).toContain("[a === b, a < b, a + b]");
    expect(warnings).toEqual([]);
  });
});

describe("an operator on a value that has no type until a macro is expanded", () => {
  it.each([
    [
      "a comprehension's result",
      "const xs = seq: { a << pts; } yield: { a };",
      "xs[0] === p",
      "((l, r) => l === r || (l != null && eqPt.equals(l, r)))(xs[0], p)",
    ],
    [
      "one on the right",
      "const xs = seq: { a << pts; } yield: { a };",
      "p === xs[0]",
      "((l, r) => l === r || (r != null && eqPt.equals(l, r)))(p, xs[0])",
    ],
    [
      "a sum of one",
      "const xs = seq: { a << vs; } yield: { a };",
      "xs[0] + v + v",
      "numV.add(numV.add(xs[0], v), v)",
    ],
    [
      "a match arm's name",
      "",
      "match(pts).case([one]).then(one === p).else(false)",
      "one === p || (one != null && eqPt.equals(one, p))",
    ],
  ])("takes the instance for the other operand: %s", (_what, before, value, expected) => {
    const { code, errors, warnings } = expand(`${before}\nexport const r = ${value};`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(code).toContain(expected);
  });

  it("knows what a derived constructor makes", () => {
    const { code, errors } = expand(`
/** @derive(Destructure, Eq) */ export interface W { v: number }
const a = W(1);
export const r = seq: { x << Promise.resolve(W(1)); } yield: { [x === a, a === W(1)] };
`);
    expect(errors).toEqual([]);
    expect(code.match(/W\.Eq\.equals\(/g)).toHaveLength(2);
    expect(code).not.toContain("[x === a");
  });

  it("warns when neither operand's type is known", () => {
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
    const { code, errors } = expand(`
interface Pin { kind: "a"; at: Pt }
export function f(q: Pin | { kind: "b" }): number {
  match: switch (q) {
    case { kind: "a", at } && match(at).case({ x }).then(x).else(at) === p: return 1;
    default: return 0;
  }
}`);
    expect(errors).toEqual([]);
    expect(code).toContain("eqPt.equals(");
  });

  it("leaves a value that is declared `any` to JavaScript", () => {
    const { code, warnings } = expand(`declare const any: any;\nexport const r = any === p;`);
    expect(code).toContain("any === p");
    expect(warnings).toEqual([]);
  });
});
