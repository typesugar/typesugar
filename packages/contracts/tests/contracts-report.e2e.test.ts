/**
 * Every contract condition is recorded with what became of it, and a removed
 * check with what its proof trusts (PEP-069 Wave 2).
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
import { requires, ensures, invariant, old } from "@typesugar/contracts";
import { unsafeRefine, refinement, Vec } from "@typesugar/type-system";
import type { Refined, Positive, Finite, Port } from "@typesugar/type-system";
`;

const project = new ContractProject({
  "proofs.ts": `${HEADER}
export function one(x: Positive, y: Positive, z: Finite): number { requires: { x > 0; } return x + y + z; }
export function both(x: Positive, y: Positive, z: Finite): number { requires: { x + y > 0; } return z; }
export function widened(p: Port): number { requires: { p > 0; } return p; }
export function constant(x: number): number { requires: { 1 < 2; } return x; }
export function kept(x: number, s: string): number { requires: { x > 0; s.length > 0; } ensures: (r) => { r > old(x); } return x + 1; }
export function atExit(x: Positive): number { ensures: { x > 0; } return x; }
export function ruled(quite: Finite): number { requires: { quite !== 12345; } return quite; }
export function plugged(x: Finite): number { requires: { x !== 54321; } return x; }
export class Account {
  constructor(public balance: number) {}
  withdraw(amount: Positive): void { requires: { amount > 0; } this.balance -= amount; }
}
`,
  "inline.ts": `${HEADER}
export const f = (x: number): number => { requires(x > 1); return x; };
export function g(x: Positive): number { requires(x > 0); ensures(x > 2); return x; }
@invariant((self) => self.n > 0)
export class C { n = 1; }
`,
  "routes.ts": `${HEADER}
export type Even = Refined<number, "Even">;
export const Even = refinement<number, "Even">((n) => n % 2 === 0, "Even");
export const port = unsafeRefine<Port>(80);
export const three = Vec.from<number, 3>([1, 2, 3]);
export const checked = Vec.from([1, 2, 3], 3);
`,
  "direct.ts": `export * as TS from "@typesugar/type-system";
export { unsafeRefine as trust } from "@typesugar/type-system";
`,
  "by-other-ways.ts": `${HEADER}
import * as Direct from "@typesugar/type-system";
import { TS, trust } from "./direct.js";
export const renamed = trust<Port>(1);
export const reexported = TS.unsafeRefine<Port>(2);
export const quoted = Direct["unsafeRefine"]<Port>(3);
const { unsafeRefine: pulled } = Direct;
export const taken = pulled<Port>(4);
export const loaded = async () => (await import("@typesugar/type-system")).unsafeRefine<Port>(5);
const own = { unsafeRefine: (n: number) => n };
export const unrelated = own.unsafeRefine(6);
`,
  "kit.ts": `import { unsafeRefine } from "@typesugar/type-system";
export const kit = { unsafeRefine };
`,
  "held.ts": `${HEADER}
import * as Direct from "@typesugar/type-system";
import { kit } from "./kit.js";
import equal = Direct.unsafeRefine;
export const fromObject = kit.unsafeRefine<Port>(1);
export const byImportEquals = equal<Port>(2);
const key = "unsafeRefine";
export const byConst = Direct[key]<Port>(3);
let assigned!: typeof Direct.unsafeRefine;
({ unsafeRefine: assigned } = Direct);
export const byAssignment = assigned<Port>(4);
`,
  "vec.ts": `${HEADER}
const V = Vec;
const { from } = Vec;
export const a = Vec["from"]<number, 3>([1, 2, 3]);
export const b = (Vec.from)<number, 3>([1, 2, 3]);
export const c = V.from<number, 3>([1, 2, 3]);
export const d = from<number, 3>([1, 2, 3]);
export const checked = V.from([1, 2, 3], 3);
`,
});

beforeAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
  contracts.registerAlgebraicRule({
    name: "report-test-rule",
    description: "claims what the test needs",
    match: (goal, facts) => goal === "quite !== 12345" && facts.length > 0,
  });
  contracts.registerProverPlugin({
    name: "report-test-plugin",
    prove: (goal) => ({ proven: goal === "x !== 54321" }),
  });
});
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false, proverPlugins: [] });
  project.dispose();
});

const conditionsOf = (rel: string): ContractConditionRecord[] => {
  expect(project.transform(rel).errors).toEqual([]);
  return contractsReportFor(project.program).conditions.filter((c) =>
    c.file.fileName.endsWith(rel)
  );
};
const of = (rel: string, owner: string) => conditionsOf(rel).filter((c) => c.owner === owner);

describe("a removed check names what its proof used", () => {
  const trusts = (owner: string) => {
    const [record] = of("proofs.ts", owner);
    expect(record.outcome).toBe("removed");
    return record.trusts;
  };

  it("the one fact it needed, not every fact there was", () => {
    expect(trusts("one")).toEqual([
      {
        source: "refined-parameter",
        variable: "x",
        type: "Positive",
        predicate: expect.stringContaining("x > 0"),
      },
    ]);
    expect(trusts("widened")).toHaveLength(1);
  });

  it("each fact, where it needed several", () => {
    const facts = trusts("both");
    expect(new Set(facts.map((f) => f.variable))).toEqual(new Set(["x", "y"]));
    expect(facts.every((f) => f.source === "refined-parameter")).toBe(true);
  });

  it("nothing, for a constant", () => {
    expect(trusts("constant")).toEqual([]);
    expect(of("proofs.ts", "constant")[0].method).toBe("constant");
  });

  it("a rule from registerAlgebraicRule, and a prover plugin", () => {
    expect(trusts("ruled")[0]).toEqual({ source: "custom-rule:report-test-rule" });
    expect(trusts("plugged").map((f) => f.source)).toEqual([
      "plugin:report-test-plugin",
      "refined-parameter",
    ]);
  });
});

describe("every condition is recorded once", () => {
  it("with its kind, owner, text and place", () => {
    expect(of("proofs.ts", "kept").map((c) => [c.kind, c.condition, c.outcome])).toEqual([
      ["requires", "x > 0", "kept"],
      ["requires", "s.length > 0", "kept"],
      ["ensures", "r > old(x)", "kept"],
    ]);
    const [post] = of("proofs.ts", "atExit");
    expect([post.kind, post.outcome]).toEqual(["ensures", "removed"]);
    expect(post.file.text.substr(post.start, post.length)).toBe("x > 0");
    expect(of("proofs.ts", "Account.withdraw")).toHaveLength(1);
  });

  it("for requires(), ensures() and @invariant", () => {
    expect(conditionsOf("inline.ts").map((c) => [c.owner, c.kind, c.condition, c.outcome])).toEqual(
      [
        ["f", "requires", "x > 1", "kept"],
        ["g", "requires", "x > 0", "removed"],
        ["g", "ensures", "x > 2", "kept"],
        ["C", "invariant", "(self) => self.n > 0", "kept"],
      ]
    );
  });

  it("as stripped, when the configuration drops it", () => {
    contracts.setContractConfig({ mode: "none", proveAtCompileTime: true });
    try {
      const all = [...conditionsOf("proofs.ts"), ...conditionsOf("inline.ts")];
      expect(all.length).toBeGreaterThan(10);
      expect(new Set(all.map((c) => c.outcome))).toEqual(new Set(["stripped"]));
    } finally {
      contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
    }
  });
});

describe("conditions that share a place", () => {
  it("are recorded one by one: a generated one is placed at its owner", () => {
    const { program } = project;
    const file = program.getSourceFiles().find((f) => f.fileName.endsWith("direct.ts"))!;
    const record = (condition: string, outcome: "removed" | "kept") =>
      recordContractCondition(program, {
        ...{ file, start: 0, length: 1, kind: "requires", owner: "f", trusts: [] },
        condition,
        outcome,
      });
    record("x > 0", "removed");
    record("y > 0", "kept");
    record("y > 0", "kept"); // the same file, transformed again
    record("x > 0", "kept"); // another one with the same text, which was not proved
    const found = contractsReportFor(program).conditions.filter((c) => c.file === file);
    expect(found.map((c) => [c.condition, c.outcome])).toEqual([
      ["x > 0", "removed"],
      ["y > 0", "kept"],
      ["x > 0", "kept"],
    ]);
  });
});

describe("the places a refined value is made unchecked", () => {
  const written = (rel: string) => {
    expect(project.transform(rel).errors).toEqual([]);
    return contractsReportFor(project.program)
      .uncheckedRoutes.filter((r) => r.file.fileName.endsWith(`/${rel}`))
      .map((r) => r.file.text.slice(r.start, r.start + r.length));
  };

  it("are found in an object, an import = and a destructuring assignment", () => {
    expect(written("held.ts")).toEqual([
      "kit.unsafeRefine",
      "equal",
      "Direct[key]",
      "unsafeRefine: assigned",
    ]);
  });

  it("are found for Vec.from by its signature, whatever it is called", () => {
    expect(written("vec.ts")).toEqual(['Vec["from"]', "(Vec.from)", "V.from", "from"]);
  });

  it("are found by what is called, however the file reaches it", () => {
    expect(project.transform("by-other-ways.ts").errors).toEqual([]);
    const { uncheckedRoutes } = contractsReportFor(project.program);
    const lines = uncheckedRoutes
      .filter((r) => r.file.fileName.endsWith("by-other-ways.ts"))
      .map((r) => r.file.text.slice(r.start, r.start + r.length));
    expect(lines).toEqual([
      "trust",
      "TS.unsafeRefine",
      'Direct["unsafeRefine"]',
      "unsafeRefine: pulled",
      expect.stringContaining("import("),
    ]);
  });

  it("are recorded, with the refined type", () => {
    expect(project.transform("routes.ts").errors).toEqual([]);
    const { uncheckedRoutes } = contractsReportFor(project.program);
    expect(
      uncheckedRoutes.filter((r) => r.file.fileName.endsWith("routes.ts")).map((r) => r.route)
    ).toEqual(["refinement", "unsafeRefine", "Vec.from"]);
    expect(uncheckedRoutes.find((r) => r.route === "unsafeRefine")?.type).toBe("Port");
  });
});
