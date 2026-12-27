/**
 * The companion that a `@derive` makes beside a type, where the type's module or another one exports
 * the type without a value: `summon`, `extend` and a method find it where it can be imported (PEP-073).
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import * as syntax from "@typesugar/std/syntax/show";
import { ran, transformAll, type Files } from "./external-types-harness.js";

const PACKAGES = { "@typesugar/std": std, "@typesugar/std/syntax/show": syntax };

/** A module with a type that has a derived instance. */
const point = (type: string): string => `import { derive, type Show } from "typesugar";
/** @derive(Show) */
${type} Point { x: number }
export const mk = (x: number): Point => ({ x });`;

describe("the companion of a type that no import gives a value for", () => {
  const USES = `const p = mk(1);
export const is = [summon<Show<typeof p>>().show(p), extend(p).show(), p.show()];`;
  const main = (imports: string): string =>
    `import "typesugar/required";
import { extend, type Show, summon } from "typesugar";
import "@typesugar/std/syntax/show";\n${imports}\n${USES}`;

  it.each<[string, Files]>([
    [
      "a module that exports only the type",
      {
        "point.ts": point("export interface"),
        "index.ts": `export type { Point } from "./point.js";\nexport { mk } from "./point.js";`,
        "main.ts": main(`import { mk } from "./index.js";`),
      },
    ],
    [
      "an interface that is a default export",
      {
        "point.ts": point("export default interface"),
        "main.ts": main(`import type P from "./point.js";\nimport { mk } from "./point.js";`),
      },
    ],
    [
      "that, exported again by another module",
      {
        "point.ts": point("export default interface"),
        "index.ts": `export { mk, type default as P } from "./point.js";`,
        "main.ts": main(`import { mk } from "./index.js";`),
      },
    ],
  ])("is found for %s", (_name, files) => {
    expect(ran(files, PACKAGES).is).toEqual(Array(3).fill("Point(x = 1)"));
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
        "Point.Show (point.ts:3) is Show<Point>, and this file can't import Point"
      );
      expect(message).toContain("Export Point from its module, and not as a type only");
    }
    // `summon` derives a copy, and says so.
    expect(located["main.ts"].some((d) => d.message.includes("TS9009"))).toBe(true);
  });
});
