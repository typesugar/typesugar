/**
 * A call that breaks a `requires` in another package, or in a file that has
 * changed since (PEP-069 Wave 6). `@contract` writes the conditions into the
 * `.d.ts` as `@contractRequires` tags, and a consumer's build reads them back.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor } from "@typesugar/core";
import { TransformationPipeline } from "../../transformer/src/pipeline.js";
import { ContractProject } from "./helpers/contract-project.js";

const FULL = { mode: "full", proveAtCompileTime: true, strip: {} } as const;
const projects: ContractProject[] = [];
const newProject = (files: Record<string, string>): ContractProject => {
  const project = new ContractProject(files);
  projects.push(project);
  return project;
};
beforeEach(() => contracts.setContractConfig(FULL));
afterEach(() => contracts.setContractConfig({ ...FULL, proveAtCompileTime: false }));
afterAll(() => projects.forEach((p) => p.dispose()));

const LABELS = `import "@typesugar/contracts/syntax";\n`;
const GEOMETRY = `${LABELS}import { forall } from "@typesugar/contracts";
export function clamp(x: number, lo: number, hi: number): number {
  requires: { lo <= hi; }
  return Math.min(Math.max(x, lo), hi);
}
const LEAST = 1;
export function mixed(n: number, xs: readonly number[]): number {
  requires: {
    n >= LEAST;
    forall(xs, (x) => x > 0);
    (n < 10, "too many");
  }
  return n;
}
export class Range {
  static of(lo: number, hi: number): number { requires: { lo <= hi; } return hi - lo; }
}
`;
const APP = `import { clamp as keep, mixed, Range } from "geometry";
export const proven = (x: number): number => keep(x, 0, 100);
export const unknown = (x: number, lo: number): number => keep(x, lo, 100);
export const broken = (x: number): number => keep(x, 100, 0);
export const alsoBroken = (): number => mixed(10, []);
export const unread = (): number => mixed(0, []);
export const range = (): number => Range.of(2, 1);
`;

describe("a call of a function in another package", () => {
  it.each([
    ["whose checks run", FULL],
    ["that strips its checks", { ...FULL, mode: "none" }],
    ["that proves nothing", { ...FULL, proveAtCompileTime: false }],
  ] as const)("%s", (_, config) => {
    contracts.setContractConfig(config);
    const built = newProject({ "index.ts": GEOMETRY }).build();
    // The conditions a caller can read, and no others.
    expect(built["index.d.ts"].match(/@contract.*/g)).toEqual([
      "@contractRequires lo <= hi",
      "@contractRequires n < 10",
      "@contractRequires lo <= hi",
    ]);

    contracts.setContractConfig(FULL);
    // Under `src`: the project's own `node_modules` is a link to the repo's.
    const consumer = newProject({
      "src/node_modules/geometry/package.json": `{ "name": "geometry", "type": "module", "main": "index.js", "types": "index.d.ts" }`,
      "src/node_modules/geometry/index.js": built["index.js"],
      "src/node_modules/geometry/index.d.ts": built["index.d.ts"],
      "src/app.ts": APP,
    });
    const { errors, warnings } = consumer.transform("src/app.ts");
    expect(warnings).toEqual([]);
    expect(errors.map((e) => e.split("\n")[0])).toEqual([
      "[typesugar] [TS9901] This call breaks a precondition of clamp: it requires lo <= hi, but lo is 100 and hi is 0",
      "[typesugar] [TS9901] This call breaks a precondition of mixed: it requires n < 10, but n is 10",
      "[typesugar] [TS9901] This call breaks a precondition of Range.of: it requires lo <= hi, but lo is 2 and hi is 1",
    ]);
    const found = contractsReportFor(consumer.program).publishedRequires;
    expect(found).toHaveLength(3);
    expect(found).toEqual(
      expect.arrayContaining([
        {
          package: "geometry",
          owner: "clamp",
          condition: "lo <= hi",
          callSites: { proven: 1, unknown: 1, violated: 1 },
        },
        {
          package: "geometry",
          owner: "mixed",
          condition: "n < 10",
          callSites: { proven: 1, unknown: 0, violated: 1 },
        },
        {
          package: "geometry",
          owner: "Range.of",
          condition: "lo <= hi",
          callSites: { proven: 0, unknown: 0, violated: 1 },
        },
      ])
    );
  });

  it.each([
    ["a condition with a sentence after it", "lo <= hi unless x is odd"],
    ["a name that is no parameter", "lo <= most"],
    ["code that assigns", "(lo = hi) <= 0"],
    ["two conditions in one", "(lo > 200) || (x"],
  ])("with a tag that can't be read says nothing: %s", (_, tag) => {
    const consumer = newProject({
      "geometry.d.ts": `/** @contractRequires ${tag} */\nexport declare function clamp(x: number, lo: number, hi: number): number;`,
      "app.ts": `import { clamp } from "./geometry.js";\nexport const f = (): number => clamp(1, 100, 0);`,
    });
    expect(consumer.transform("app.ts").errors).toEqual([]);
  });
});

describe("a pipeline looks at the calls again", () => {
  const LIB = `${LABELS}export function lib(n: number): number { requires: { n > 0; } return n; }\n`;
  const errorsIn = (pipeline: TransformationPipeline, file: string): string[] =>
    pipeline
      .transform(file)
      .diagnostics.filter((d) => d.severity === "error")
      .map((d) => d.message.split("\n")[0]);
  const open = (): [dir: string, open: (diskCache?: string) => TransformationPipeline] => {
    const { dir, options } = newProject({
      "lib.ts": LIB,
      "app.ts": `import { lib } from "./lib.js";\nexport const f = (): number => lib(5);\n`,
    });
    return [
      dir,
      (diskCache) =>
        new TransformationPipeline(options, [path.join(dir, "app.ts")], {
          cacheDir: false,
          ...(diskCache && { diskCache }),
        }),
    ];
  };

  it("when the callee requires something else, and when that is undone", () => {
    const [dir, pipelineFor] = open();
    const [lib, app] = [path.join(dir, "lib.ts"), path.join(dir, "app.ts")];
    const pipeline = pipelineFor();
    expect(errorsIn(pipeline, app)).toEqual([]);
    fs.writeFileSync(lib, LIB.replace("n > 0", "n > 5"));
    expect(errorsIn(pipeline, app)).toEqual([expect.stringContaining("it requires n > 5")]);
    fs.writeFileSync(lib, LIB);
    expect(errorsIn(pipeline, app)).toEqual([]);
  });

  it("and not from a disk cache that is out of date", () => {
    const [dir, pipelineFor] = open();
    const [lib, app] = [path.join(dir, "lib.ts"), path.join(dir, "app.ts")];
    const build = (): string[] => {
      const pipeline = pipelineFor(path.join(dir, "cache"));
      pipeline.transform(lib);
      const errors = errorsIn(pipeline, app);
      pipeline.cleanup();
      return errors;
    };
    expect(build()).toEqual([]);
    fs.writeFileSync(lib, LIB.replace("n > 0", "n > 5"));
    expect(build()).toHaveLength(1);
    // The error is there each time, though nothing has changed.
    expect(build()).toHaveLength(1);
  });
});
