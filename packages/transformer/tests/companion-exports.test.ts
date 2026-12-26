/**
 * The companion that a `@derive` makes beside a type, where the type's module or another one exports
 * the type without a value: `summon` finds it where it can be imported (PEP-073). Runs the output.
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, type Files } from "./external-types-harness.js";

const point = (type: string): string => `import { derive, type Show } from "typesugar";
/** @derive(Show) */
${type} Point { x: number }
export const mk = (x: number): Point => ({ x });`;
const main = (imports: string): string => `import "typesugar/required";
import { type Show, summon } from "typesugar";
${imports}
const p = mk(1);
export const is = summon<Show<typeof p>>().show(p);`;

describe("summon finds the companion", () => {
  it.each<[string, Files]>([
    [
      "of a type that another module exports only as a type",
      {
        "point.ts": point("export interface"),
        "index.ts": `export type { Point } from "./point.js";\nexport { mk } from "./point.js";`,
        "main.ts": main(`import { mk } from "./index.js";`),
      },
    ],
    [
      "of an interface that is a default export",
      {
        "point.ts": point("export default interface"),
        "main.ts": main(`import type P from "./point.js";\nimport { mk } from "./point.js";`),
      },
    ],
    [
      "of that, exported again by another module",
      {
        "point.ts": point("export default interface"),
        "index.ts": `export { mk, type default as P } from "./point.js";`,
        "main.ts": main(`import { mk } from "./index.js";`),
      },
    ],
  ])("%s", (_name, files) => {
    const { code, diagnostics } = transformAll(files);
    expect(diagnostics["main.ts"].filter((d) => !d.startsWith("info"))).toEqual([]);
    expect(run(code, "main.ts", { "@typesugar/std": std }).is).toBe("Point(x = 1)");
  });
});
