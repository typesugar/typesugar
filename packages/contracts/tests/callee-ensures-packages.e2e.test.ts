/**
 * A callee's `ensures` across packages (PEP-069 Wave 4): `@contract` writes it
 * into the `.d.ts` as JSDoc tags, and a consumer's build reads it back.
 *
 * The package here is built by the real transformer and declaration emitter,
 * under each contracts configuration, and consumed as `.js` and `.d.ts`.
 */

import { describe, it, expect, afterAll, afterEach } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor, type ContractConditionRecord } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const FULL = { mode: "full", proveAtCompileTime: true, strip: {} } as const;
const projects: ContractProject[] = [];
const newProject = (files: Record<string, string>): ContractProject => {
  const project = new ContractProject(files);
  projects.push(project);
  return project;
};
afterEach(() => contracts.setContractConfig({ ...FULL, proveAtCompileTime: false }));
afterAll(() => projects.forEach((p) => p.dispose()));

const GEOMETRY = `import "@typesugar/contracts/syntax";
import { contract, forall, old } from "@typesugar/contracts";
import { pure } from "@typesugar/type-system";
import type { Finite, Positive, Vec } from "@typesugar/type-system";

/** Keeps \`x\` between two bounds. */
export function clamp(x: Finite, lo: number, hi: number): number {
  requires: { lo <= hi; }
  ensures: { result >= lo; result <= hi; }
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}
export function volumePercent(level: Finite): number {
  ensures: { (result >= 0 && result <= 100, "volume out of range"); }
  const v = clamp(level, 0, 100);
  return v;
}
/** Has a bug: it returns what it is given. */
@contract
@pure
export function level(n: number): number { ensures: (r) => { r >= 0; r >= old(n); } return n; }
export async function later(n: number): Promise<number> { ensures: { result >= 0; } return n; }
export function first(xs: Vec<Positive, number>): number { ensures: { result >= 0; } for (const x of xs) return x; return 0; }
export function above(xs: readonly number[], n: number): number {
  requires: { forall(xs, (x) => x > 0); }
  ensures: { result >= 0; forall(xs, (x) => x > 0); }
  for (const x of xs) { if (x > n) return x; }
  return 0;
}
export class Range {
  static up(n: number): number { ensures: { result > n; } return n; }
  down(n: number): number { ensures: { result < n; } return n; }
}
export function quoted(s: string): string { ensures: { result !== "@" && result !== "*/"; result.length > 1; } return s; }
const LEAST = 1;
export function local(n: number): number { ensures: { result >= LEAST; } return n; }
export function over(n: number): number;
export function over(n: number, k: number): number;
export function over(n: number): number { ensures: { result >= 0; } return n; }
export function sums(a: Positive, b: Positive): number { ensures: { result > 0; } return a + b; }
function unexported(n: number): number { ensures: { result >= 0; } return n; }
export { unexported as renamed };
function hidden(n: number): number { ensures: { result >= 0; } return n; }
export const use = hidden;
`;

const CONSUMER = `import "@typesugar/contracts/syntax";
import { forall } from "@typesugar/contracts";
import type { Finite, Positive, Vec } from "@typesugar/type-system";
import { above, first, clamp, volumePercent as volume, level, later, Range, quoted, local, over, sums, renamed, use } from "./geometry/index.js";
export function volumes(x: Finite): number { const v = volume(x); assert: { v <= 100; } return v; }
export function levels(n: number): number { const v = level(n); assert: { v >= 0; } return v; }
export async function laters(n: number): Promise<number> { const v = await later(n); assert: { v >= 0; } return v; }
export function ups(n: number): number { const v = Range.up(n); assert: { v > n; } return v; }
export function downs(r: Range, n: number): number { const v = r.down(n); assert: { v < n; } return v; }
export function quotes(s: string): string { const v = quoted(s); assert: { v.length > 1; } return v; }
export function locals(n: number): number { const v = local(n); assert: { v >= 1; } return v; }
export function overs(n: number): number { const v = over(n); assert: { v >= 0; } return v; }
export function renameds(n: number): number { const v = renamed(n); assert: { v >= 0; } return v; }
export function firsts(xs: Vec<Positive, number>): number { const v = first(xs); assert: { v >= 0; } return v; }
export function aboves(xs: readonly number[]): number { const v = above(xs, 1); assert: { v >= 0; } return v; }
export function alls(xs: readonly number[]): number { const v = above(xs, 1); assert: { forall(xs, (x) => x > 0); } return v; }
export function uses(n: number): number { const v = use(n); assert: { v >= 0; } return v; }
`;

/** Build the package under `config`, then a consumer under a full one. */
function publish(config: Parameters<typeof contracts.setContractConfig>[0]) {
  contracts.setContractConfig(config);
  const source = newProject({ "index.ts": GEOMETRY });
  expect(source.transform("index.ts").errors).toEqual([]);
  const built = source.build();
  contracts.setContractConfig(FULL);
  const consumer = newProject({
    "geometry/package.json": `{ "name": "geometry", "type": "module" }`,
    "geometry/index.js": built["index.js"],
    "geometry/index.d.ts": built["index.d.ts"],
    "app.ts": CONSUMER,
  });
  const { errors, warnings } = consumer.transform("app.ts");
  expect([errors, warnings]).toEqual([[], []]);
  const { conditions } = contractsReportFor(consumer.program);
  const outcomes = Object.fromEntries(conditions.map((c) => [c.owner, c.outcome]));
  return { dts: built["index.d.ts"], app: consumer.load("app.ts"), conditions, outcomes };
}

/** The tags on the declaration of `name`. */
const tagsOf = (dts: string, name: string): string[] => {
  const before = dts.slice(0, dts.search(new RegExp(`(function|static) ${name}\\b`)));
  const [, block = ""] =
    /\/\*\*((?:(?!\*\/)[^])*)\*\/\s*(?:export )?(?:declare )?$/.exec(before) ?? [];
  return block.match(/@contract.*$/gm) ?? [];
};

/** Those that a caller may not use, whatever the package's build did. */
const NEVER = { downs: "kept", locals: "kept", overs: "kept", uses: "kept", alls: "kept" };

describe("a package whose checks are proven or emitted", () => {
  it("says so in its .d.ts, and its consumer's checks go", () => {
    const { dts, app, outcomes, conditions } = publish(FULL);
    expect(tagsOf(dts, "clamp")).toEqual([
      "@contractRequires lo <= hi",
      "@contractEnsures result >= lo",
      "@contractEnsures result <= hi",
      "@contractStatus proven refined-parameter",
    ]);
    expect(dts).toContain("Keeps `x` between two bounds.");
    expect(tagsOf(dts, "volumePercent")).toEqual([
      "@contractEnsures result >= 0 && result <= 100",
      "@contractStatus proven callee-ensures refined-parameter",
    ]);
    expect(tagsOf(dts, "level")).toEqual([
      "@contractEnsures result >= 0",
      "@contractEnsures result >= n",
      "@contractStatus checked",
    ]);
    expect(dts).toMatch(/@pure\n(.*\n){1,4}export declare function level/);
    expect(tagsOf(dts, "quoted")).toEqual([
      "@contractEnsures result.length > 1",
      "@contractStatus checked",
    ]);
    expect(tagsOf(dts, "up")).toEqual(["@contractEnsures result > n", "@contractStatus checked"]);
    expect(tagsOf(dts, "sums")).toEqual([
      "@contractEnsures result > 0",
      "@contractStatus proven refined-parameter",
    ]);
    expect(tagsOf(dts, "first")).toEqual([
      "@contractEnsures result >= 0",
      "@contractStatus proven object-state refined-element",
    ]);
    // A `forall` is not something a caller is told of.
    expect(tagsOf(dts, "above")).toEqual([
      "@contractEnsures result >= 0",
      "@contractStatus checked object-state",
    ]);
    expect(tagsOf(dts, "unexported")).toHaveLength(2);
    for (const name of ["local", "over", "hidden"]) expect(tagsOf(dts, name)).toEqual([]);
    expect(dts.slice(dts.indexOf("class Range")).match(/@contractStatus/g)).toHaveLength(4);

    expect(outcomes).toEqual({
      ...{ volumes: "removed", levels: "removed", laters: "removed", ups: "removed" },
      ...{ quotes: "removed", renameds: "removed", firsts: "removed", aboves: "removed" },
      ...NEVER,
    });
    // The package's own check is there, and stops a wrong value.
    expect(() => app.levels(-1)).toThrow(contracts.PostconditionError);
    expect(() => app.ups(1)).toThrow(contracts.PostconditionError);
    expect(() => app.quotes("a")).toThrow(contracts.PostconditionError);
    expect(app.volumes(150)).toBe(100);
    const trusted = (owner: string) => conditions.find((c) => c.owner === owner)?.trusts;
    expect(trusted("volumes")).toEqual([
      {
        source: "callee-ensures",
        variable: "v",
        predicate: "v <= 100",
        callee: {
          name: "volumePercent",
          package: "geometry",
          status: "proven",
          assumes: ["callee-ensures", "refined-parameter"],
        },
      },
    ]);
  });

  it("says checked for all of them when it proves nothing", () => {
    const { dts, outcomes } = publish({ ...FULL, proveAtCompileTime: false });
    expect(new Set(dts.match(/@contractStatus .*/g))).toEqual(new Set(["@contractStatus checked"]));
    expect(outcomes.volumes).toBe("removed");
  });
});

describe("a package that strips its checks", () => {
  it.each([
    ["mode none", { ...FULL, mode: "none" } as const],
    ["postconditions only", { ...FULL, strip: { postconditions: true } }],
  ])("gives facts only from what it proved: %s", async (_, config) => {
    const { dts, app, outcomes } = publish(config);
    expect(tagsOf(dts, "level").at(-1)).toBe("@contractStatus stripped");
    expect(tagsOf(dts, "sums").at(-1)).toBe("@contractStatus proven refined-parameter");
    expect(outcomes).toMatchObject({ levels: "kept", laters: "kept", ups: "kept", ...NEVER });
    expect(() => app.levels(-1)).toThrow(contracts.AssertionError);
    expect(() => app.ups(1)).toThrow(contracts.AssertionError);
    expect(() => app.quotes("a")).toThrow(contracts.AssertionError);
    expect(() => app.renameds(-1)).toThrow(contracts.AssertionError);
    await expect(app.laters(-1)).rejects.toThrow(contracts.AssertionError);
  });

  it("proves nothing from a precondition it stripped", () => {
    const { dts, outcomes } = publish({ ...FULL, mode: "none" });
    // `clamp` needs `lo <= hi`, which nothing checks here.
    expect(tagsOf(dts, "clamp").at(-1)).toBe("@contractStatus stripped");
    expect(outcomes.volumes).toBe("kept");
    // Nor does `above` know of a `forall` that did not run.
    expect(outcomes).toMatchObject({ firsts: "removed", aboves: "kept" });
  });
});

/** Declarations written by hand, or by another version. `f` asserts the last condition named. */
const tagged = (...tags: string[]): string =>
  `/**\n${tags.map((t) => ` * @contract${t}`).join("\n")}\n */\n`;
const N = "export declare function g(n: number, lo: number): number;";
const F = "(n: number, lo: number): number { const v = g(n, lo); assert: { v >= lo; } return v; }";
const DECLARED: Record<string, [dts: string, f: string, outcome: "removed" | "kept"]> = {
  "readable tags": [`${tagged("Ensures result >= lo", "Status checked")}${N}`, F, "removed"],
  "tags in any order": [`${tagged("Status checked", "Ensures result >= lo")}${N}`, F, "removed"],
  "a proven status with its sources": [
    `${tagged("Ensures result >= lo", "Status proven plugin:z3 custom-rule:my-rule")}${N}`,
    F,
    "removed",
  ],
  "one unreadable condition beside a readable one": [
    `${tagged("Ensures result >=", "Ensures result >= lo", "Status checked")}${N}`,
    F,
    "removed",
  ],
  "a static method": [
    `export declare class C {
${tagged("Ensures result >= lo", "Status checked")} static g(n: number, lo: number): number; }`,
    F.replace("g(n", "C.g(n"),
    "removed",
  ],
  "a promise, awaited": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(n: number, lo: number): Promise<number>;`,
    F.replace("g(n", "await g(n").replace(": number {", ": Promise<number> {"),
    "removed",
  ],
  "an optional parameter that is given": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(n: number, lo?: number): number;`,
    F,
    "removed",
  ],
  "no status": [`${tagged("Ensures result >= lo")}${N}`, F, "kept"],
  "two statuses": [
    `${tagged("Ensures result >= lo", "Status checked", "Status proven")}${N}`,
    F,
    "kept",
  ],
  "a status of a later version": [
    `${tagged("Ensures result >= lo", "Status sampled")}${N}`,
    F,
    "kept",
  ],
  "a stripped status": [`${tagged("Ensures result >= lo", "Status stripped")}${N}`, F, "kept"],
  "a status with a sentence after it": [
    `${tagged("Ensures result >= lo", "Status checked, mostly.")}${N}`,
    F,
    "kept",
  ],
  "a condition with a sentence after it": [
    `${tagged("Ensures result >= lo unless n is odd", "Status checked")}${N}`,
    F,
    "kept",
  ],
  "a condition that is two": [
    `${tagged("Ensures (result >= lo) || (n", "Status checked")}${N}`,
    F,
    "kept",
  ],
  "a renamed parameter": [`${tagged("Ensures result >= least", "Status checked")}${N}`, F, "kept"],
  "a parameter with the name of the result": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(result: number, lo: number): number;`,
    F,
    "kept",
  ],
  "a parameter that is a rest": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(n: number, ...lo: any): number;`,
    F,
    "kept",
  ],
  "a parameter of a type variable": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g<T extends number>(n: number, lo: T): number;`,
    F,
    "kept",
  ],
  "a parameter of another type": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(n: number, lo: string): number;`,
    F,
    "kept",
  ],
  "a result of another type": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(n: number, lo: number): any;`,
    F,
    "kept",
  ],
  "a promise that is not awaited": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare function g(n: number, lo: number): Promise<number>;`,
    F.replace("g(n, lo)", "g(n, lo) as unknown as number"),
    "kept",
  ],
  "tags on an overload": [
    `${tagged("Ensures result >= lo", "Status checked")}${N}\nexport declare function g(n: string, lo: number): number;`,
    F,
    "kept",
  ],
  "tags on a function in a variable": [
    `${tagged("Ensures result >= lo", "Status checked")}export declare const g: (n: number, lo: number) => number;`,
    F,
    "kept",
  ],
  "tags on an instance method": [
    `declare class C {
${tagged("Ensures result >= lo", "Status checked")} g(n: number, lo: number): number; }\nexport declare const c: C;`,
    F.replace("g(n", "c.g(n"),
    "kept",
  ],
  "tags in an example": [
    `/**\n * \`\`\`\n * x @contractEnsures result >= lo\n * x @contractStatus checked\n * \`\`\`\n */\n${N}`,
    F,
    "kept",
  ],
  "a call of a function of the package": [
    `${tagged("Ensures result >= max(lo, lo)", "Status checked")}${N}`,
    F,
    "kept",
  ],
  "code that assigns": [
    `${tagged("Ensures (result = lo) >= lo", "Status checked")}${N}`,
    F,
    "kept",
  ],
};

const declared = Object.entries(DECLARED);
const handWritten = newProject(
  Object.fromEntries(
    declared.flatMap(([, [dts, f]], i) => [
      [`pkg/m${i}.d.ts`, dts],
      [
        `f${i}.ts`,
        `import "@typesugar/contracts/syntax";
import * as m from "./pkg/m${i}.js";
import { ${/\b(C|c)\.g/.exec(f)?.[1] ?? "g"} } from "./pkg/m${i}.js";
export ${f.includes("await") ? "async " : ""}function f${f}
`,
      ],
    ])
  )
);

describe("tags in a .d.ts", () => {
  it.each(declared.map(([name, [, , outcome]], i) => [outcome, name, i] as const))(
    "%s: %s",
    (outcome, _, i) => {
      contracts.setContractConfig(FULL);
      const { errors, warnings } = handWritten.transform(`f${i}.ts`);
      expect([errors, warnings]).toEqual([[], []]);
      const conditions: readonly ContractConditionRecord[] = contractsReportFor(
        handWritten.program
      ).conditions;
      expect(
        conditions.filter((c) => c.file.fileName.endsWith(`/f${i}.ts`)).map((c) => c.outcome)
      ).toEqual([outcome]);
    }
  );
});

describe("a function its own file replaces", () => {
  const K = `export class K { static m(n: number): number { ensures: { result >= 0; } return Math.abs(n); } }`;
  it.each([
    ["a static method", `${K}\nK.m = () => -1;`],
    ["by Object.assign", `${K}\nObject.assign(K, { m: () => -1 });`],
    ["in a static block", K.replace(/}$/, "static { this.m = () => -1; } }")],
    [
      "in a static block of a class with no name",
      K.replace("class K", "default class").replace(/}$/, "static { this.m = () => -1; } }"),
    ],
    ["a method named by a string", `${K.replace("static m", 'static "m"')}\nK.m = () => -1;`],
    [
      "a function",
      `export function g(n: number): number { ensures: { result >= 0; } return Math.abs(n); }\n(g as any) = () => -1;`,
    ],
  ])("has no tags: %s", (_, text) => {
    contracts.setContractConfig(FULL);
    const source = newProject({ "index.ts": `import "@typesugar/contracts/syntax";\n${text}\n` });
    expect(source.transform("index.ts").errors).toEqual([]);
    expect(source.build()["index.d.ts"]).not.toContain("@contract");
  });
});

describe("another package's source in the program", () => {
  it("gives nothing: its own build decides whether its checks run", () => {
    contracts.setContractConfig(FULL);
    const project = newProject({
      "lib/package.json": `{ "name": "lib", "type": "module" }`,
      "lib/index.ts": GEOMETRY,
      "app.ts": `import "@typesugar/contracts/syntax";
import { level } from "./lib/index.js";
export function f(n: number): number { const v = level(n); assert: { v >= 0; } return v; }
`,
    });
    expect(project.transform("app.ts").errors).toEqual([]);
    const { conditions } = contractsReportFor(project.program);
    expect(conditions.filter((c) => c.owner === "f").map((c) => c.outcome)).toEqual(["kept"]);
  });
});
