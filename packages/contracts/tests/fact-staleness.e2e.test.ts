/**
 * One EXECUTED case per way a prover fact can be false where it is used.
 *
 * A proven condition has its runtime check deleted, so each case calls a
 * contract function with a value that breaks the condition, reached without a
 * cast where TypeScript allows it, and expects the check to be there and
 * throw. `keeps proving` holds the counterpart: conditions whose facts do
 * hold, whose checks must still go (else the cases above pass vacuously).
 *
 * One program serves the whole file (and one more for the non-strict cases):
 * building a program parses the standard library, which is most of the time a
 * transformer test takes.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { requires, ensures } from "@typesugar/contracts";
import { unsafeRefine } from "@typesugar/type-system";
import type { Frozen, Refined, Positive, Port, Finite, NonEmpty, NonEmptyArray, MinLength, Vec } from "@typesugar/type-system";
`;

const project = new ContractProject({
  // --- a predicate's free names mean what they mean in ITS file -------------
  "lib.ts": `import { unsafeRefine, type Refined } from "@typesugar/type-system";
const MAX = 100;
const isValid = (n: number) => n > 0;
/** @refinement $ <= MAX && $ >= 0 */
export type Small = Refined<number, "Small">;
/** @refinement isValid($) */
export type Valid = Refined<number, "Valid">;
export const small = (n: number): Small => unsafeRefine<Small>(n);
export const valid = (n: number): Valid => unsafeRefine<Valid>(n);
`,
  "names.ts": `${HEADER}
import type { Small, Valid } from "./lib.js";
const MAX = 10;
/** @pure */
const isValid = (n: number) => n > 1000;
export function useConst(n: Small): number { requires: { n <= MAX; } return n; }
export function useParam(n: Small, MAX: number): number { requires: { n <= MAX; } return n; }
export function useFn(n: Valid): number { requires: { isValid(n); } return n; }
export function useInline(n: Small): number { requires(n <= MAX); return n; }
`,
  // A standard global the predicate names, shadowed where the fact is used.
  "shadowed-global.ts": `${HEADER}
const strict = { isFinite: (_: number) => false };
export function byParam(x: Finite, Number: { isFinite(n: number): boolean }): number {
  requires: { Number.isFinite(x); }
  return x;
}
export function byLocal(x: Finite): number {
  ensures: { Number.isFinite(x); }
  const Number = strict;
  return x;
}
`,
  "shadowed-global-module.ts": `${HEADER}
const Number = { isFinite: (_: number) => false };
export function byModule(x: Finite): number { requires: { Number.isFinite(x); } return x; }
export function byModuleInline(x: Finite): number { requires(Number.isFinite(x)); return x; }
`,
  // The library file itself shadows a global.
  "shadowing-lib.ts": `import type { Refined } from "@typesugar/type-system";
const Number = { isFinite: (_: number) => true };
/** @refinement Number.isFinite($) */
export type NotReally = Refined<number, "NotReally">;
export const ok = Number.isFinite(0);
`,
  "shadowing-lib-use.ts": `${HEADER}
import type { NotReally } from "./shadowing-lib.js";
export function f(x: NotReally): number { requires: { Number.isFinite(x); } return x; }
`,
  // --- the value changed after it was refined -------------------------------
  "mutable.ts": `${HEADER}
import { NonEmptyArray as NEA, MinLength as Min } from "@typesugar/type-system";
export function first(xs: NonEmptyArray<number>): number { requires: { (xs.length > 0, "empty"); } return xs[0] * 2; }
export function firstInline(xs: NonEmptyArray<number>): number { requires(xs.length > 0); return xs[0]; }
export function two(xs: MinLength<number, 2>): number { requires: { xs.length >= 2; } return xs[1]; }
/** @refinement $.n > 0 */
export type Counter = Refined<{ n: number }, "Counter">;
export function counter(c: Counter): number { requires: { c.n > 0; } return c.n; }
export function popped() { const xs = NEA<number>().refine([1]); xs.pop(); return first(xs); }
export function poppedInline() { const xs = NEA<number>().refine([1]); xs.pop(); return firstInline(xs); }
export function shrunk() { const xs = Min<number, 2>(2).refine([1, 2]); xs.length = 0; return two(xs); }
`,
  // Freezing fixes the value's own properties, not what they hold.
  "frozen.ts": `${HEADER}
/** @refinement $.size > 0 */
export type Sized = Frozen<Refined<{ readonly size: number }, "Sized">>;
/** @refinement $.items.length > 0 */
export type Deep = Frozen<Refined<{ readonly items: number[] }, "Deep">>;
/**
 * A box whose size, unlike a @frozen type's, can change.
 * @refinement $.size > 0
 */
export type Prose = Refined<{ size: number }, "Prose">;
export function sized(s: Sized): number { requires: { s.size > 0; } return s.size; }
export function prose(p: Prose): number { requires: { p.size > 0; } return p.size; }
export function deep(d: Deep): number { requires: { d.items.length > 0; } return d.items[0]; }
`,
  // --- the parameter's name is something else at exit ------------------------
  "redeclared.ts": `${HEADER}
export function varRedeclares(x: Positive): number { ensures: { x > 0; } var x: Positive = unsafeRefine<Positive>(-5); return x; }
export function varInBlock(x: Positive): number { ensures: { x > 0; } if (x > 1) { var x: Positive = unsafeRefine<Positive>(-5); } return x; }
export function reassigned(x: Positive, o: Positive[]): number { ensures: { x > 0; } for (x of o); return x; }
export function destructured(x: Positive, o: { x: Positive }): number { ensures: { x > 0; } ({ x } = o); return x; }
export function popInBody(xs: NonEmptyArray<number>): number { ensures: { xs.length > 0; } return xs.pop()!; }
`,
  // --- arithmetic the solver must not do -------------------------------------
  "literals.ts": `${HEADER}
/** @refinement $ <= 1e999 */
export type NotNaN = Refined<number, "NotNaN">;
export function huge(x: NotNaN): number { requires: { x < 1e999; } return x; }
`,
  "keeps-proving.ts": `${HEADER}
/** @refinement $ >= 0 && Math.floor($) === $ */
export type Floored = Refined<number, "Floored">;
export function positive(x: Positive): number { requires: { x > 0; } return x; }
export function inline(x: Positive): number { requires(x > 0); return x; }
export function port(p: Port): number { requires: { Number.isInteger(p); p <= 65535; } return p; }
export function text(s: NonEmpty): string { requires: { s.length > 0; } return s; }
export function vec(v: Vec<number, 3>): number { requires: { v.length === 3; } return v[0]; }
export function floored(x: Floored): number { requires: { Math.floor(x) === x; } return x; }
export function atExit(x: Positive): number { ensures: { x > 0; } return x; }
`,
});

const loose = new ContractProject(
  {
    "loose.ts": `${HEADER}
export function optional(x?: Positive): string { requires: { x > 0; } return "x=" + x; }
export function optionalInline(x?: Positive): string { requires(x > 0); return "x=" + x; }
export function nullable(x: Positive): string { requires: { x > 0; } return "x=" + x; }
`,
  },
  { strict: false }
);

beforeAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
});
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
  loose.dispose();
});

const { PreconditionError, PostconditionError } = contracts;

describe("a predicate's free names", () => {
  it("never match the caller's names: the check stays", () => {
    const m = project.load("names.ts");
    expect(() => m.useConst(50)).toThrow(PreconditionError);
    expect(() => m.useParam(50, 5)).toThrow(PreconditionError);
    expect(() => m.useFn(1)).toThrow(PreconditionError);
    expect(() => m.useInline(50)).toThrow(PreconditionError);
  });

  it("are reported, naming the name and what is allowed", () => {
    const { warnings } = project.transform("names.ts");
    expect(warnings.some((w) => /Small/.test(w) && /names MAX/.test(w))).toBe(true);
    expect(warnings.some((w) => /Valid/.test(w) && /names isValid/.test(w))).toBe(true);
  });

  it("a standard global shadowed at the use gives no fact", () => {
    const m = project.load("shadowed-global.ts");
    expect(() => m.byParam(1, { isFinite: () => false })).toThrow(PreconditionError);
    const module = project.load("shadowed-global-module.ts");
    expect(() => module.byModule(1)).toThrow(PreconditionError);
    expect(() => module.byModuleInline(1)).toThrow(PreconditionError);
  });

  it("a standard global shadowed at the declaration is reported and gives no fact", () => {
    const m = project.load("shadowing-lib-use.ts");
    expect(() => m.f(Infinity)).toThrow(PreconditionError);
    const { warnings } = project.transform("shadowing-lib-use.ts");
    expect(warnings.some((w) => /NotReally/.test(w) && /names Number/.test(w))).toBe(true);
  });
});

describe("a mutable value may have changed since it was refined", () => {
  it("array refinements give no facts", () => {
    const m = project.load("mutable.ts");
    expect(() => m.popped()).toThrow("empty");
    expect(() => m.poppedInline()).toThrow(PreconditionError);
    expect(() => m.shrunk()).toThrow(PreconditionError);
  });

  it("nor do object refinements", () => {
    const m = project.load("mutable.ts");
    expect(() => m.counter({ n: 0 })).toThrow(PreconditionError);
  });

  it("a frozen type gives facts about the value's own properties only", () => {
    const m = project.load("frozen.ts");
    expect(m.sized({ size: 0 })).toBe(0); // proven from the type
    expect(() => m.deep({ items: [] })).toThrow(PreconditionError);
    expect(() => m.prose({ size: 0 })).toThrow(PreconditionError);
    // The word in a sentence is not the tag.
    const { warnings } = project.transform("frozen.ts");
    expect(warnings.some((w) => /Deep.*more than the value's own properties/.test(w))).toBe(true);
    expect(warnings.some((w) => /Sized|Prose/.test(w))).toBe(false);
  });
});

describe("a parameter that changes in the body", () => {
  it("keeps the postcondition's check, `var x` included", () => {
    // `var x` in the body is the parameter itself, so its facts end there too.
    const { code } = project.transform("redeclared.ts");
    expect(code.match(/new \w*PostconditionError\w*\(/g)).toHaveLength(5);
  });

  it.each([
    ["reassigned", [5, [-5]]],
    ["destructured", [5, { x: -5 }]],
    ["popInBody", [[1]]],
  ] as const)("%s fails its postcondition", (name, args) => {
    const m = project.load("redeclared.ts");
    expect(() => m[name](...args)).toThrow(PostconditionError);
  });
});

describe("literals beyond the range of a double", () => {
  it("give no bound: Infinity <= 1e999 does not make Infinity < 1e999", () => {
    expect(() => project.load("literals.ts").huge(Infinity)).toThrow(PreconditionError);
  });
});

describe("without strictNullChecks", () => {
  it("a refined parameter may be null or undefined, so it gives no facts", () => {
    const m = loose.load("loose.ts");
    expect(() => m.optional()).toThrow(PreconditionError);
    expect(() => m.optionalInline()).toThrow(PreconditionError);
    expect(() => m.nullable(null)).toThrow(PreconditionError);
  });
});

describe("keeps proving", () => {
  it("conditions whose facts hold lose their checks, with no diagnostics", () => {
    const out = project.transform("keeps-proving.ts");
    expect(out.errors).toEqual([]);
    expect(out.warnings).toEqual([]);
    expect(out.code).not.toMatch(/PreconditionError|PostconditionError/);
  });
});
