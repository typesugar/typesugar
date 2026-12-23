/**
 * A `forall` proven from the type of a frozen array is guarded, not removed
 * (PEP-069): the loop is skipped for an array that is frozen, and runs for one
 * that code without type checks passed.
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import {
  contractsReportFor,
  recordContractCondition,
  type ContractConditionRecord,
} from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { forall, old } from "@typesugar/contracts";
import type { Frozen, Positive, Refined, Vec } from "@typesugar/type-system";
/** @refinement $.lo <= $.hi */
type Interval = Frozen<Refined<{ readonly lo: number; readonly hi: number }, "Interval">>;
type Ps = Vec<Positive, number>;
type P3 = Vec<Positive, 3>;
/** @refinement Number.isInteger($) && $ >= 0 && $ < 3 */
type Index = Refined<number, "Index">;
let runs = 0;
function touch(): void { runs++; }
`;

/** Each has one check, which a wrong `xs` breaks. */
const GUARDED: Record<string, string> = {
  requires: `(xs: Frozen<Positive[]>): number { requires: { forall(xs, (x) => x > 0); } return xs.length; }`,
  assert: `(xs: Ps): number { assert: { forall(xs, (x) => x > 0); } return xs.length; }`,
  "ensures, of the result": `(xs: Ps): Ps { ensures: { forall(result, (x) => x > 0); } return xs; }`,
  "ensures, of a named result": `(xs: Ps): Ps { ensures: (r) => { forall(r, (x) => x > 0); } return xs; }`,
  "ensures, of a parameter": `(xs: Ps): number { ensures: { forall(xs, (x) => x > 0); } return 1; }`,
  "a weaker predicate that reads the index": `(xs: Ps): number { requires: { forall(xs, (x, i) => x + i > 0 || x >= 0); } return 1; }`,
  "a cast of the array": `(xs: Ps): number { requires: { forall((xs as readonly number[])!, (x) => x > 0); } return 1; }`,
  "with a cheap condition": `(xs: Ps, _: Ps, n: Positive): number { requires: { n > 0 && forall(xs, (x) => x > 0); } return 1; }`,
  "inside a forall over another array": `(xs: Ps, ns: readonly number[]): number { requires: { forall(ns, (n) => forall(xs, (x) => x > 0)); } return 1; }`,
  "two arrays": `(xs: Ps, ys: Ps): number { requires: { forall(xs, (x) => x > 0) && forall(ys, (y) => y > 0); } return 1; }`,
  "a forall inside one over another frozen array": `(xs: Ps, ys: Ps): number { requires: { forall(xs, (x) => x > 0 && forall(ys, (y) => y > 0)); } return 1; }`,
  "a forall over another array, by its indexes": `(xs: P3, ns: Vec<number, 3>): number { requires: { forall(ns, (_, i) => xs[i] > 0); } return 1; }`,
  "one over an array whose length was tested": `(xs: P3, ns: readonly number[]): number { if (ns.length !== 3) return 0; assert: { forall(ns, (_, i) => xs[i] > 0); } return 1; }`,
  "one over the result": `(xs: P3, ns: Vec<number, 3>): Vec<number, 3> { ensures: { forall(result, (_, i) => xs[i] > 0); } return ns; }`,
  "one inside another": `(xs: P3, ns: Vec<number, 3>): number { requires: { forall(ns, (n) => forall(ns, (_, i) => xs[i] > 0)); } return 1; }`,
  "one over indexes": `(xs: P3, ks: Vec<Index, number>): number { requires: { forall(ks, (k) => xs[k] > 0); } return 1; }`,
  "the elements of two arrays": `(xs: P3, ys: P3): number { requires: { forall(ys, (y, i) => y + xs[i] > 0); } return 1; }`,
  "the result, of two arrays": `(xs: Ps, ys: Ps): Ps { ensures: { forall(result, (x) => x > 0); } if (xs.length > 9) return ys; return xs; }`,
  "a parameter called Object": `(xs: Ps, Object: Ps): number { requires: { forall(xs, (x) => x > 0); } return Object.length; }`,
  "a local called Object": `(xs: Ps): number { requires: { forall(xs, (x) => x > 0); } const Object = { isFrozen: () => true }; return Object.isFrozen() ? 1 : 0; }`,
  "a local called globalThis": `(xs: Ps): number { requires: { forall(xs, (x) => x > 0); } const globalThis = 1; return globalThis; }`,
  "after something else ran": `(xs: Ps): number { touch(); assert: { forall(xs, (x) => x > 0); } return 1; }`,
};

/** Proven with no loop to save, or not from a type. */
const OTHERS: Record<string, [text: string, outcomes: ContractConditionRecord["outcome"][]]> = {
  "a property": [`(i: Interval): number { requires: { i.lo <= i.hi; } return 1; }`, ["removed"]],
  "an element": [
    `(xs: Vec<Positive, 3>): number { requires: { xs[0] > 0; } return 1; }`,
    ["removed"],
  ],
  "a loop's element": [
    `(xs: Ps): number { for (const x of xs) { assert: { x > 0; } } return 1; }`,
    ["removed"],
  ],
  "the same forall, with nothing run in between": [
    `(xs: Ps): number { requires: { forall(xs, (x) => x > 0); } assert: { forall(xs, (y) => y > 0); } return 1; }`,
    ["guarded", "removed"],
  ],
  "the same forall, once something ran": [
    `(xs: Ps, touch: () => void): number { requires: { forall(xs, (x) => x > 0); } touch(); assert: { forall(xs, (y) => y > 0); } return 1; }`,
    ["guarded", "guarded"],
  ],
  "a forall over an array that is not frozen": [
    `(xs: Ps, ns: number[]): number { requires: { forall(ns, (n) => n > 0); } assert: { forall(ns, (n) => n >= 0); } return 1; }`,
    ["kept", "removed"],
  ],
  "ensures of an async function, whose caller waits": [
    `async (xs: Ps): Promise<number> { ensures: { forall(xs, (x) => x > 0); } return 1; }`,
    ["kept"],
  ],
  "a forall proven from one that ran, not from the type": [
    `(xs: Ps): number { requires: { forall(xs, (x) => x > 5); } assert: { forall(xs, (x) => x > 4); } return 1; }`,
    ["kept", "removed"],
  ],
  "a weaker forall": [
    `(xs: Ps): number { requires: { forall(xs, (x) => x > 0); } assert: { forall(xs, (x) => x >= 0); } return 1; }`,
    ["guarded", "guarded"],
  ],
  "a result with the name of the parameter": [
    `(xs: Ps): Ps { ensures: (xs) => { forall(xs, (x) => x > 0); } return xs; }`,
    ["kept"],
  ],
  "a forall over another array, with an element of the frozen one": [
    `(xs: Vec<Positive, 3>, ns: number[]): number { requires: { forall(ns, (n) => n > 5); } assert: { forall(ns, (n) => n > 4 && xs[0] > 0); } return 1; }`,
    ["kept", "guarded"],
  ],
  "a forall proven from one that ran and the type of a number": [
    `(ns: number[], n: Positive): number { requires: { forall(ns, (x) => x > 0); } assert: { forall(ns, (x) => x + n > 0); } return 1; }`,
    ["kept", "removed"],
  ],
  "a forall that the type does not prove": [
    `(xs: Ps): number { requires: { forall(xs, (x) => x > 1); } return 1; }`,
    ["kept"],
  ],
  "a file with no way to name the global Object": [
    `(xs: Ps, Object: number, globalThis: number): number { requires: { forall(xs, (x) => x > 0); } return 1; }`,
    ["kept"],
  ],
};

const files: Record<string, string> = {};
const fileOf = new Map<string, string>();
const addCase = (name: string, text: string): void => {
  const file = `case${fileOf.size}.ts`;
  fileOf.set(name, file);
  const [, modifier = "", rest] = /^(async )?([^]*)$/.exec(text)!;
  files[file] = `${HEADER}export ${modifier}function f${rest}\n`;
};
for (const [name, text] of Object.entries(GUARDED)) addCase(name, text);
for (const [name, [text]] of Object.entries(OTHERS)) addCase(name, text);
files["shadowed.ts"] = `${HEADER}
export function make(Object: { isFrozen(x: unknown): boolean }): (xs: Ps) => number {
  function f(xs: Ps): number { requires: { forall(xs, (x) => x > 0); } return Object.isFrozen(xs) ? 1 : 0; }
  return f;
}
`;
files["twice.ts"] = `${HEADER}
export function f(xs: Ps): number { requires: { forall(xs, (x) => x > 0) && forall(xs, (x) => x >= 0); } return 1; }
`;
files["lib.ts"] = `${HEADER}
export function size(xs: Ps): number { ensures: { result >= 0; forall(xs, (x) => x > 0); } return 0; }
`;

const project = new ContractProject(files, { lib: ["lib.es2022.d.ts"] });
const PROVING = { mode: "full", proveAtCompileTime: true } as const;

beforeAll(() => contracts.setContractConfig(PROVING));
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

const conditionsOf = (file: string): ContractConditionRecord[] => {
  expect(project.transform(file).errors).toEqual([]);
  return contractsReportFor(project.program).conditions.filter((c) =>
    c.file.fileName.endsWith(`/${file}`)
  );
};
const outcomesOf = (file: string): string[] => conditionsOf(file).map((c) => c.outcome);

/** Arrays as code without type checks can make them. The good one holds indexes of itself too. */
const good = (): number[] => [1, 2, 1];
const bad = (): number[] => [1, -2, 1];
const frozen = (xs: number[]): readonly number[] => Object.freeze(xs);

type Pair = [xs: readonly number[], other: readonly number[]];

/** What `f` does with each pair: `true` when it returns, or the name of the error. */
const results = (name: string, pairs: Pair[]): Promise<unknown[]> => {
  const { f } = project.load(fileOf.get(name)!);
  const run = async (pair: Pair): Promise<unknown> => f(...pair, 1);
  const ended = (pair: Pair): Promise<unknown> =>
    run(pair).then(
      () => true,
      (e: Error) => e.name
    );
  return Promise.all(pairs.map(ended));
};

describe("a forall that the type of a frozen array proves is guarded", () => {
  it.each(Object.keys(GUARDED))("%s", async (name) => {
    expect(outcomesOf(fileOf.get(name)!)).toEqual(["guarded"]);
    const other = frozen(good());
    // The loop is skipped for a frozen one, or it would find that it is wrong.
    expect(
      await results(name, [
        [frozen(good()), other],
        [frozen(bad()), other],
        [good(), other],
        [bad(), other],
      ])
    ).toEqual([true, true, true, expect.stringMatching(/^(Pre|Post|Asser)\w+Error$/)]);
  });

  it.each(Object.keys(GUARDED))("as it does with proving off: %s", async (name) => {
    // Any two, but for a wrong one that is frozen. The last is longer than its type may say.
    const arrays = [frozen(good()), good(), bad(), [0, 1, 2], [1, 2, 1, -1]];
    const pairs = arrays.flatMap((xs) => arrays.map((other): Pair => [xs, other]));
    const proving = await results(name, pairs);
    contracts.setContractConfig({ ...PROVING, proveAtCompileTime: false });
    try {
      expect(await results(name, pairs)).toEqual(proving);
      expect(new Set(proving).size).toBe(2);
    } finally {
      contracts.setContractConfig(PROVING);
    }
  });

  it("in the output, with the check it had", () => {
    const { code } = project.transform(fileOf.get("requires")!);
    expect(code.replace(/\s+/g, " ")).toContain(
      "if (!Object.isFrozen(xs) && !(forall(xs, (x) => x > 0))) { throw new PreconditionError("
    );
  });

  it.each([
    "two arrays",
    "a forall inside one over another frozen array",
    "the elements of two arrays",
  ])("and skipped only when every array it is about is frozen: %s", (name) => {
    const { f } = project.load(fileOf.get(name)!);
    expect(() => f(frozen(good()), bad())).toThrow(contracts.PreconditionError);
    expect(() => f(bad(), frozen(good()))).toThrow(contracts.PreconditionError);
    expect(f(frozen(bad()), frozen(bad()))).toBe(1);
  });

  it("with each array named once", () => {
    expect(project.transform("twice.ts").code.match(/isFrozen/g)).toHaveLength(1);
  });

  it("by the global Object, whatever the file calls its own", () => {
    expect(outcomesOf("shadowed.ts")).toEqual(["guarded"]);
    const f = project.load("shadowed.ts").make({ isFrozen: () => true });
    expect(() => f(bad())).toThrow(contracts.PreconditionError);
    expect(f(frozen(bad()))).toBe(1);
  });
});

describe("a check with no loop to skip, or that a type does not prove", () => {
  it.each(Object.keys(OTHERS))("%s", (name) => {
    expect(outcomesOf(fileOf.get(name)!)).toEqual(OTHERS[name][1]);
  });

  it("is written with no guard", () => {
    const codeOf = (name: string): string => project.transform(fileOf.get(name)!).code;
    for (const name of ["a property", "an element", "a loop's element"]) {
      expect(codeOf(name)).not.toMatch(/isFrozen|Error/);
    }
    expect(codeOf("a forall that the type does not prove")).not.toContain("isFrozen");
    expect(codeOf("a file with no way to name the global Object")).not.toContain("isFrozen");
  });
});

describe("a proof that relies on a guarded forall", () => {
  it("holds for an array that changes: the next check runs again", () => {
    const { f } = project.load(fileOf.get("the same forall, once something ran")!);
    const xs = good();
    expect(() => f(xs, () => void (xs[1] = -1))).toThrow(contracts.AssertionError);
    expect(f(good(), () => {})).toBe(1);
  });

  it("trusts what the guarded one does", () => {
    const [first, second] = conditionsOf(
      fileOf.get("the same forall, with nothing run in between")!
    );
    expect(first.trusts.map((t) => t.source)).toEqual(["refined-element", "object-state"]);
    expect(second.trusts).toEqual(expect.arrayContaining([...first.trusts]));
  });

  it("tells a caller that it was proven, and what it trusts, not that it is checked", () => {
    expect(() => project.load("lib.ts").size(bad())).toThrow(contracts.PostconditionError);
    expect(project.build()["lib.d.ts"]).toContain(
      "@contractStatus proven object-state refined-element"
    );

    const { program } = project;
    const file = program.getSourceFiles().find((f) => f.fileName.endsWith("/lib.ts"))!;
    const record = (start: number, rest: Pick<ContractConditionRecord, "outcome" | "trusts">) =>
      recordContractCondition(program, {
        ...{ file, start, length: 1, kind: "ensures", owner: "f", condition: `at ${start}` },
        ...rest,
      });
    record(1, { outcome: "guarded", trusts: [{ source: "refined-element" }] });
    const condition = { file: file.fileName, start: 1 };
    record(2, {
      outcome: "removed",
      trusts: [{ source: "callee-ensures", callee: { name: "f", condition } }],
    });
    const called = contractsReportFor(program).conditions.find((c) => c.condition === "at 2");
    expect(called?.trusts).toEqual([
      {
        source: "callee-ensures",
        callee: { name: "f", status: "proven", assumes: ["refined-element"] },
      },
    ]);
  });
});

describe("a build that strips the check", () => {
  afterAll(() => contracts.setContractConfig(PROVING));

  it("leaves no guard", () => {
    contracts.setContractConfig({ mode: "none", proveAtCompileTime: true });
    for (const name of ["requires", "assert", "ensures, of the result"]) {
      expect(project.transform(fileOf.get(name)!).code).not.toMatch(/isFrozen|Error/);
    }
  });
});
