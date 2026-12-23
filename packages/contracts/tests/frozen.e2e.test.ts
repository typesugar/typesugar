/**
 * Objects and arrays that are frozen when they are made: what the prover takes from
 * a `Frozen` type, and that nothing changes the value afterwards.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const INTERVAL = `import "@typesugar/contracts/syntax";
import { frozen, refinement, type Frozen, type Refined } from "@typesugar/type-system";
export type Bounds = { lo: number; hi: number };
/** @refinement $.lo <= $.hi */
export type Interval = Frozen<Refined<Bounds, "Interval">>;
export const Interval = frozen(refinement<Bounds, "Interval">((i) => i.lo <= i.hi, "Interval"));
export function width(i: Interval): number {
  requires: { (i.lo <= i.hi, "not an interval"); }
  return i.hi - i.lo;
}
`;

const project = new ContractProject(
  {
    "interval.ts": INTERVAL,
    "use.ts": `import "@typesugar/contracts/syntax";
import { forall } from "@typesugar/contracts";
import { freeze, Positive, unsafeFrozenRefine, type Frozen } from "@typesugar/type-system";
import { Interval, width } from "./interval.js";
export function changed(): number {
  const raw = { lo: 0, hi: 10 };
  const i = Interval.refine(raw);
  raw.hi = -5;
  return width(i);
}
export function changedByAlias(): number {
  const i = Interval.refine({ lo: 0, hi: 10 });
  const wide: { hi: number } = i;
  wide.hi = -5;
  return width(i);
}
export function changedUnsafe(): number {
  const raw = { lo: 0, hi: 10 };
  const i = unsafeFrozenRefine<Interval>(raw);
  raw.hi = -5;
  return width(i);
}
export function changedCopy(): number {
  const raw = { lo: 0, hi: 10 };
  const i = Interval.refine({ ...raw });
  raw.hi = -5;
  return width(i);
}
function total(xs: Frozen<Positive[]>): number {
  requires: { (forall(xs, (x) => x > 0), "not all positive"); }
  return xs.reduce((sum, x) => sum + x, 0);
}
export function changedElement(): number {
  const ps = [Positive.refine(1), Positive.refine(2)];
  const ns: number[] = ps;
  const xs = freeze(ps);
  ns[0] = -5;
  return total(xs);
}
export function changedElementOfCopy(): number {
  const ps = [Positive.refine(1), Positive.refine(2)];
  const ns: number[] = ps;
  const xs = freeze([...ps]);
  ns[0] = -5;
  return total(xs);
}
export function local(touch: () => void): number {
  const i = Interval.refine({ lo: 0, hi: 10 });
  if (i.hi > 5) {
    touch();
    assert: { i.hi > 5; }
  }
  return i.hi;
}
`,
    "plain.ts": `import "@typesugar/contracts/syntax";
import { refinement, type Refined } from "@typesugar/type-system";
import type { Bounds } from "./interval.js";
/**
 * @refinement $.lo <= $.hi
 * @frozen
 */
export type Plain = Refined<Bounds, "Plain">;
const Plain = refinement<Bounds, "Plain">((p) => p.lo <= p.hi, "Plain");
export function width(p: Plain): number {
  requires: { (p.lo <= p.hi, "not a plain interval"); }
  return p.hi - p.lo;
}
export function changed(): number {
  const raw = { lo: 0, hi: 10 };
  const p = Plain.refine(raw);
  raw.hi = -5;
  return width(p);
}
`,
    "either.ts": `import "@typesugar/contracts/syntax";
import type { Interval } from "./interval.js";
export function either(i: Interval | { hi: number }, touch: () => void): number {
  if (i.hi > 5) {
    touch();
    assert: { i.hi > 5; }
  }
  return i.hi;
}
`,
  },
  { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] }
);
/** Each statement is an error, or none is. */
const errorsOf = (statements: readonly string[]): string[] => {
  const source = (statement: string) => `import "@typesugar/contracts/syntax";
import { freeze, Vec, type Frozen, type Freezable, type Refined } from "@typesugar/type-system";
import { Interval, type Bounds } from "./interval.js";
declare const anyv: any;
declare const raw: Bounds;
declare const draft: Bounds;
declare const saved: Bounds | null;
declare const i: Interval;
export {};
${statement}
`;
  const files = Object.fromEntries(statements.map((s, n) => [`s${n}.ts`, source(s)]));
  const many = new ContractProject(
    { "interval.ts": INTERVAL, ...files },
    { lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] }
  );
  try {
    return statements.filter((_, n) => many.transform(`s${n}.ts`).errors.length > 0);
  } finally {
    many.dispose();
  }
};
const configure = (proveAtCompileTime: boolean) =>
  contracts.setContractConfig({ mode: "full", proveAtCompileTime });
beforeAll(() => configure(true));
afterAll(() => {
  configure(false);
  project.dispose();
});

describe("a check that a frozen type proves", () => {
  it("is removed, with the shape and the brand written once", () => {
    const { code, errors, warnings } = project.transform("interval.ts");
    expect([errors, warnings]).toEqual([[], []]);
    expect(code).not.toContain("not an interval");
  });

  it.each([true, false])("nothing can change the value first (proving: %s)", (isProving) => {
    configure(isProving);
    expect(project.transform("use.ts").errors).toEqual([]);
    const use = project.load("use.ts");
    expect(use.changed).toThrow(TypeError);
    expect(use.changedByAlias).toThrow(TypeError);
    expect(use.changedUnsafe).toThrow(TypeError);
    expect(use.changedCopy()).toBe(10);
    expect(use.changedElement).toThrow(TypeError);
    expect(use.changedElementOfCopy()).toBe(3);
    configure(true);
  });

  it("lasts for a local too, whatever runs", () => {
    expect(project.transform("use.ts").code).not.toContain("Assertion failed");
  });

  it("is removed in another package, by the .d.ts", () => {
    const built = project.build();
    expect(built["interval.d.ts"]).toContain('Frozen<Refined<Bounds, "Interval">>');
    const consumer = new ContractProject({
      "lib/interval.js": built["interval.js"],
      "lib/interval.d.ts": built["interval.d.ts"],
      "app.ts": `import "@typesugar/contracts/syntax";
import { Interval } from "./lib/interval.js";
export function app(i: Interval): number { requires: { i.lo <= i.hi; } return i.hi; }
`,
    });
    const { code, errors } = consumer.transform("app.ts");
    consumer.dispose();
    expect(errors).toEqual([]);
    expect(code).not.toContain("PreconditionError");
  });
});

describe("a value that may not be frozen", () => {
  it("keeps its check, and a @frozen tag on its type is reported", () => {
    const { code, warnings } = project.transform("plain.ts");
    expect(code).toContain("not a plain interval");
    expect(warnings).toEqual([expect.stringContaining("@frozen does nothing")]);
    expect(project.load("plain.ts").changed).toThrow("not a plain interval");
  });

  it("keeps its check where only one member of its union is", () => {
    const { either } = project.load("either.ts");
    const i = { hi: 10 };
    expect(() => either(i, () => (i.hi = 0))).toThrow("Assertion failed");
  });
});

describe("a value with a type that says it is frozen, and that nothing froze", () => {
  const WRONG = [
    // copies
    "export const c = structuredClone(i);",
    "export const c = structuredClone({ all: [i] });",
    "export const c = structuredClone(Vec.from([1, 2]));",
    "export const c = Object.assign({}, i, { hi: -5 });",
    "export const [c] = structuredClone([i]);",
    "export const { a: c } = structuredClone({ a: i });",
    "export const c = structuredClone(i) satisfies Bounds;",
    "export const c = [structuredClone(i)] satisfies Bounds[];",
    "export const c = saved ?? structuredClone(i);",
    "export const c = raw.lo ? structuredClone(i) : i;",
    "for (const c of structuredClone([i])) c.hi;",
    // copies of a type parameter's value
    "export const f = <T extends Interval>(x: T) => ({ ...x, hi: -5 });",
    "export const f = <T extends Interval>(x: T) => { const { ...c } = x; return c; };",
    "export const f = <T extends Interval>(x: T) => structuredClone(x);",
    "export const f = <T extends Interval>(x: T) => Object.assign({}, x, { hi: -5 });",
    "export const f = <T extends Freezable>(x: Frozen<T>) => ({ ...x });",
    // casts and any
    "export const c = raw as Frozen<Bounds>;",
    "export const c = raw as Interval;",
    "export const c: Frozen<Bounds> = anyv;",
    "export const c: { f: Frozen<Bounds> } = { f: anyv };",
    "export const c: Interval = { ...anyv };",
    "export const c: Interval = { ...anyv, lo: 0, hi: -5 };",
    "export const c = { ...anyv } as Interval;",
    "export const c: Frozen<number[]> = freeze(anyv);",
  ];
  const RIGHT = [
    "export const c = Interval.refine(structuredClone(i));",
    "export const c = Interval.from(Object.assign({}, i, { hi: 5 }));",
    "export const c = freeze(structuredClone([1, 2]));",
    "export const c: Bounds = structuredClone(i);",
    "export const c: Bounds = saved ?? structuredClone(i);",
    "export const c: { a: Bounds } = structuredClone({ a: i });",
    "export const { a: { hi } } = structuredClone({ a: i });",
    "Object.assign(draft, i);",
    "export class Copy { lo = 0; hi = 0; constructor(v: Interval) { Object.assign(this, v); } }",
    "export const c = Object.assign(i, {});",
    "export const c = Object.assign({}, { i });",
    "export const c = structuredClone([raw]);",
    "export const c = { ...i, hi: 5 };",
    "export const { ...c } = i;",
    "export const f = <T extends Bounds>(x: T) => ({ ...x });",
    "export const c = i as Bounds;",
    "export const c = i as Frozen<Bounds>;",
    "export const c: { f: Frozen<Bounds> } = { f: i };",
  ];

  it("is an error", () => expect(errorsOf(WRONG)).toEqual(WRONG));

  it("is none of a value that is frozen, or has a type of its own", () => {
    expect(errorsOf(RIGHT)).toEqual([]);
  });

  it("the error says what to do with it", () => {
    const of = (code: string) => {
      const one = new ContractProject({ "interval.ts": INTERVAL, "a.ts": code });
      const { errors } = one.transform("a.ts");
      one.dispose();
      return errors;
    };
    const IMPORTS = `import type { Frozen } from "@typesugar/type-system";\n`;
    expect(of(`${IMPORTS}export const c = [1] as Frozen<number[]>;`)).toEqual([
      expect.stringMatching(/the frozen type Frozen<number\[\]>.*Use freeze\(value\)/),
    ]);
  });
});

describe("the contracts report", () => {
  it("lists where a refined type is defined, and where a value is not tested", () => {
    for (const file of ["interval.ts", "plain.ts", "use.ts"]) project.transform(file);
    const { uncheckedRoutes } = contractsReportFor(project.program);
    const routes = uncheckedRoutes.map((r) => [r.route, r.type]).sort();
    expect(routes).toEqual([
      ["refinement", expect.stringContaining("Refinement<")],
      ["refinement", expect.stringContaining("Refinement<")],
      ["unsafeFrozenRefine", expect.stringContaining("Interval")],
    ]);
  });
});
