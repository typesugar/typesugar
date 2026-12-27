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

// `export type { Point }` has no value, so nothing can import `Point.Show` from it.
describe("a type that every module that is imported exports without its value", () => {
  const POINT = `${point("interface")}\nexport type { Point };`;
  const uses = (from: string): string => `import "typesugar/required";
import { extend, type Show, summon } from "typesugar";
import "@typesugar/std/syntax/show";
import { mk } from "${from}";
import type { Point } from "${from}";
const p = mk(1);
export const derived = summon<Show<Point>>().show(p);
export const is = [
  extend(p).show(),
  p.show(),
];`;

  it.each<[string, Files]>([
    ["its own module", { "point.ts": POINT, "main.ts": uses("./point.js") }],
    [
      "a module that exports it again as a value",
      {
        "point.ts": POINT,
        "index.ts": `export { Point, mk } from "./point.js";`,
        "main.ts": uses("./index.js"),
      },
    ],
    [
      "one that imports it and exports it",
      {
        "point.ts": POINT,
        "index.ts": `import { mk, Point } from "./point.js";\nexport { Point, mk };`,
        "main.ts": uses("./index.js"),
      },
    ],
  ])("%s: an error for a method, and no import that fails when the file loads", (_name, files) => {
    const { code, located } = transformAll(files);
    expect(code["main.ts"]).not.toMatch(/import \{[^}]*\bPoint\b/);
    const errors = located["main.ts"].filter((d) => d.severity === "error");
    expect(errors.map((d) => d.line)).toEqual([9, 10]);
    for (const { message } of errors) {
      expect(message).toContain(
        "export 'Point' as a type only, so its companion can't be imported"
      );
      expect(message).toContain("Export it with 'export { Point }', not 'export type'");
    }
    // `summon` derives a copy, and says so.
    expect(located["main.ts"].some((d) => d.message.includes("TS9009"))).toBe(true);
  });
});
