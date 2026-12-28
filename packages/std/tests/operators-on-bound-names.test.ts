/**
 * An operator on a value whose type a macro decides: a name that a comprehension or a `match` arm
 * binds, what a comprehension gives, or what a derived constructor makes. To the checker each is
 * `any`, so `===` compared references without a word, and `<` and `+` were JavaScript's own.
 */
import { describe, it, expect } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const HEAD = `
import "@typesugar/std/syntax/do";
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

function expand(body: string, head = HEAD) {
  const { code, diagnostics } = transformShared(head + body);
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
      "eqPt.equals(",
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
      "eqPt.equals(",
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
      expect.stringContaining("The types of 'b' and 'c' aren't known here"),
    ]);
    const stated = inYield(binds, "(b as Pt) === c");
    expect(stated.code).toContain("eqPt.equals(");
    expect(stated.warnings).toEqual([]);
  });

  it("leaves a value that is declared `any` to JavaScript", () => {
    const { code, warnings } = expand(`declare const any: any;\nexport const r = any === p;`);
    expect(code).toContain("any === p");
    expect(warnings).toEqual([]);
  });
});
