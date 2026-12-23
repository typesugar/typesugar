/**
 * `assert:` blocks (PEP-069 Wave 3): where they may stand, what they become,
 * and what a removed one says it trusts. What gets proven is in
 * body-facts.e2e.test.ts.
 */

import { describe, it, expect, afterAll, afterEach, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor, type ContractConditionRecord } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { comptime } from "@typesugar/macros";
import { refinement, type Finite, type Positive } from "@typesugar/type-system";
interface Box { n: number }
`;

const project = new ContractProject({
  "places.ts": `${HEADER}
export function top(n: number): number { assert: { (n > 1, "too small"); n < 9; } return n; }
export function bare(n: number): number { if (n > 5) assert: { n > 7; } return n; }
export function single(n: number): number { assert: (n > 1, "one"); return n; }
export function inCase(n: number): number { switch (n) { case 1: assert: { n > 1; } default: return n; } }
export function inLoop(xs: number[]): number { let s = 0; for (const x of xs) { assert: { x > 0; } s += x; } return s; }
export function withPost(n: number): number { ensures: { result > 5; } if (n > 0) { assert: { n > 1; } } return n; }
export async function later(n: number): Promise<number> { await null; assert: { n > 1; } return n; }
export function* each(n: number): Generator<number> { yield n; assert: { n > 1; } }
export class C { m(n: number): number { while (n > 5) { assert: { n > 7; } n -= 1; } return n; } }
export function outer(n: number): number {
  function inner(k: number): number { assert: { k > n; } return k; }
  return inner(n + 1) + inner(n - 1);
}
`,
  "arrow.ts": `${HEADER}
export function f(n: number): number { assert: { n > 0; } return [n].map((x) => { assert: { x > 0; } return x; })[0]; }
`,
  "impure.ts": `${HEADER}
export function f(n: number): number { if (n > 0) { assert: { (n = -1) < 0; } } return n; }
`,
  "nested-requires.ts": `${HEADER}
export function f(n: number): number { if (n > 0) { requires: { n > 1; } } return n; }
export function g(n: number): number { for (;;) { ensures: { result > 1; } return n; } }
`,
  "lone.ts": `${HEADER}
export function pre(n: number): number { requires: n > 0; return n; }
export function post(n: number): number { ensures: result > 0; return n; }
export function point(n: number): number { if (n < 9) assert: n > 0; return n; }
`,
  "renamed.ts": `import { assert as check } from "@typesugar/contracts/syntax";
export function f(n: number): number { if (n > 0) { check: { n > 1; } } assert: { n > 100; } return n; }
`,
  "inactive.ts": `export function f(n: number): number { assert: { if (n < 0) break assert; } return n; }
`,
  "stripped.ts": `${HEADER}
export function f(n: number): number { requires: { n > 5; } assert: { n > 4; } ensures: { result > 3; } return n; }
`,
  "comptime.ts": `${HEADER}
const tick = comptime(() => Date.now() * 1000 + Math.floor(Math.random() * 1000));
export function f(n: number): boolean { if (n !== tick) return false; assert: { n === tick; } return true; }
export const value = tick;
`,
  "trusts.ts": `${HEADER}
const LIMIT = 10;
export function branch(n: number): number { if (n > 0) { assert: { n >= 0; } } return n; }
export function property(b: Box): number { if (b.n > 0) { assert: { b.n >= 0; } } return 1; }
export function refined(p: Positive): number { assert: { p >= 0; } return p; }
export function through(p: Positive): number { requires: { p > 0; } assert: { p >= 0; } return p; }
export function constant(n: number): number { if (!(n < LIMIT)) return 0; assert: { n < 11; } return n; }
export function chained(b: Box, k: number): number {
  if (b.n > k) { assert: { b.n >= k; } }
  return 1;
}
`,
});

const configure = (config: Parameters<typeof contracts.setContractConfig>[0]) =>
  contracts.setContractConfig(config);
beforeAll(() => configure({ mode: "full", proveAtCompileTime: true }));
afterEach(() => configure({ mode: "full", proveAtCompileTime: true }));
afterAll(() => {
  configure({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

const conditionsOf = (rel: string): ContractConditionRecord[] => {
  expect(project.transform(rel).errors).toEqual([]);
  return contractsReportFor(project.program).conditions.filter((c) =>
    c.file.fileName.endsWith(`/${rel}`)
  );
};

describe("assert:", () => {
  it("throws AssertionError, a ContractError, with its message", () => {
    const { top, single } = project.load("places.ts");
    expect(top(2)).toBe(2);
    expect(() => top(1)).toThrow(contracts.AssertionError);
    expect(() => top(1)).toThrow("too small");
    expect(() => top(9)).toThrow("Assertion failed: n < 9");
    expect(() => single(1)).toThrow("one");
    const error = new contracts.AssertionError("x");
    expect(error).toBeInstanceOf(contracts.ContractError);
    expect([error.name, error.contractType]).toEqual(["AssertionError", "assertion"]);
  });

  it("stands in any block of the function", async () => {
    const m = project.load("places.ts");
    const fails = (run: () => unknown) => expect(run).toThrow(contracts.AssertionError);
    expect(m.bare(1)).toBe(1);
    fails(() => m.bare(6));
    expect(m.inCase(2)).toBe(2);
    fails(() => m.inCase(1));
    expect(m.inLoop([1, 2])).toBe(3);
    fails(() => m.inLoop([1, -2]));
    fails(() => m.withPost(1));
    expect(() => m.withPost(2)).toThrow(contracts.PostconditionError);
    fails(() => new m.C().m(7));
    fails(() => [...m.each(1)]);
    expect(await m.later(2)).toBe(2);
    await expect(m.later(1)).rejects.toThrow(contracts.AssertionError);
  });

  it("belongs to the function it is in", () => {
    expect(() => project.load("places.ts").outer(1)).toThrow("Assertion failed: k > n");
    const owners = conditionsOf("places.ts").filter((c) => c.condition === "k > n");
    expect(owners.map((c) => c.owner)).toEqual(["inner"]);
  });

  it("in an arrow function is an error", () => {
    expect(project.transform("arrow.ts").errors.join()).toMatch(/assert:/);
  });

  it("has a pure condition", () => {
    expect(project.transform("impure.ts").errors.join()).toMatch(/must be pure: this one assigns/);
  });

  it("goes by the name it is imported under, and is a plain label without the import", () => {
    const { f } = project.load("renamed.ts");
    expect(() => f(1)).toThrow(contracts.AssertionError);
    expect(f(2)).toBe(2);
    expect(project.transform("inactive.ts").errors).toEqual([]);
    expect(project.load("inactive.ts").f(-1)).toBe(-1);
  });
});

describe("a condition without a block", () => {
  it("is checked, also when it is the function's only contract", () => {
    const m = project.load("lone.ts");
    expect(() => m.pre(0)).toThrow(contracts.PreconditionError);
    expect(() => m.post(0)).toThrow(contracts.PostconditionError);
    expect(() => m.point(0)).toThrow(contracts.AssertionError);
  });
});

describe("requires: and ensures: below the top of the body", () => {
  it("are errors: they were never checked there", () => {
    const { errors } = project.transform("nested-requires.ts");
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/`requires:` belongs at the top of the function body/);
    expect(errors[1]).toMatch(/`ensures:` belongs at the top of the function body/);
  });
});

describe("a check that is not there gives no fact", () => {
  it("in mode none and assertions", () => {
    for (const mode of ["none", "assertions"] as const) {
      configure({ mode, proveAtCompileTime: true });
      expect(conditionsOf("stripped.ts").map((c) => c.outcome)).toEqual(Array(3).fill("stripped"));
    }
  });

  it("with preconditions alone stripped", () => {
    configure({
      mode: "full",
      proveAtCompileTime: true,
      strip: { preconditions: true, postconditions: false, invariants: false },
    });
    try {
      expect(conditionsOf("stripped.ts").map((c) => [c.kind, c.outcome])).toEqual([
        ["requires", "stripped"],
        ["assert", "stripped"],
        ["ensures", "kept"],
      ]);
      expect(() => project.load("stripped.ts").f(1)).toThrow(contracts.PostconditionError);
    } finally {
      configure({ strip: {} });
    }
  });
});

describe("a comptime constant", () => {
  it("is evaluated once, so the fact is about the value that is emitted", () => {
    expect(conditionsOf("comptime.ts").map((c) => c.outcome)).toEqual(["removed"]);
    const { f, value } = project.load("comptime.ts");
    expect(f(value)).toBe(true);
  });
});

describe("what a check proven in the body trusts", () => {
  const sources = (owner: string) =>
    conditionsOf("trusts.ts")
      .filter((c) => c.owner === owner && c.kind === "assert")
      .map((c) => {
        expect(c.outcome).toBe("removed");
        return [...new Set(c.trusts.map((t) => t.source))].sort();
      })[0];

  it("the control flow, and the constants", () => {
    expect(sources("branch")).toEqual(["body"]);
    expect(sources("constant")).toEqual(["body"]);
  });

  it("that an object keeps its state while nothing runs", () => {
    expect(sources("property")).toEqual(["body", "object-state"]);
    expect(sources("chained")).toEqual(["body", "object-state"]);
  });

  it("the parameter's type, itself or behind a requires it removed", () => {
    expect(sources("refined")).toEqual(["refined-parameter"]);
    expect(sources("through")).toContain("refined-parameter");
  });
});
