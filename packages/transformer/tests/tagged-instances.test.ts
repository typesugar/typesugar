/**
 * The `@impl` tag makes an instance, and nothing else does (PEP-073): bare or
 * long, on the file's own constants and on what it imports.
 */
import { describe, expect, it } from "vitest";
import { run, transformAll, type Files } from "./external-types-harness.js";

const EQ = "{ equals: () => true, notEquals: () => false }";

function said(files: Files): string[] {
  return transformAll(files).diagnostics["main.ts"];
}

describe("the methods that the import of an instance adds", () => {
  const files = (tag: string): Files => ({
    "money.ts": `import type { Show } from "@typesugar/std";
export interface Money { cents: number }
${tag}export const showMoney: Show<Money> = { show: (m) => "$" + m.cents / 100 };
`,
    "main.ts": `import { showMoney, type Money } from "./money.js";
const price: Money = { cents: 250 };
export const text = price.show();
`,
  });

  it.each(["/** @impl */ ", "/** @impl Show<Money> */ "])("with %s", (tag) => {
    expect(said(files(tag))).toEqual([]);
    expect(run(transformAll(files(tag)).code, "main.ts").text).toBe("$2.5");
  });

  it("made by derived<…>(), as in its published .d.ts", () => {
    const derived = {
      "point.ts": `import { derived } from "typesugar";
import type { Eq } from "@typesugar/std";
export class Point { constructor(readonly x: number) {} }
export const eqPoint = derived<Eq<Point>>();
`,
      "main.ts": `import { eqPoint, Point } from "./point.js";
export const same = new Point(1).equals(new Point(1));
`,
    };
    expect(transformAll(derived).code["main.ts"]).toContain("eqPoint.equals(new Point(1), ");
  });

  it("not without a tag", () => {
    expect(transformAll(files("")).code["main.ts"]).toContain("price.show()");
  });
});

describe("a value without the tag, for a type that a derive needs an instance of", () => {
  const files = (code: string): Files => ({
    "main.ts": `import { derive, derived } from "typesugar";
import type { Eq } from "@typesugar/std";
export class Size { constructor(readonly w: number) {} }
export const eqSize: Eq<Size> = ${EQ};
${code}`,
  });

  it("is named, with the tag to add", () => {
    for (const code of [
      "/** @derive(Eq) */ export interface Sizes { size: Size }",
      "export interface Sizes { size: Size }\nexport const eqSizes = derived<Eq<Sizes>>();",
    ]) {
      const [message, ...more] = said(files(code));
      expect(more).toEqual([]);
      expect(message).toMatch(/\[TS910[67]\]/);
      expect(message).toContain(
        "note: eqSize (main.ts:4) is an Eq<Size>, but has no @impl tag, so nothing uses it by itself"
      );
      expect(message).toContain("help: Add /** @impl */ above it");
    }
  });
});

describe("derived Clone of a field of an enum of numbers", () => {
  it("uses the file's Clone<number>, as Eq uses its Eq<number>", () => {
    const files: Files = {
      "main.ts": `import { derive } from "typesugar";
import type { Clone } from "@typesugar/std";
export enum Color { Red, Green }
/** @impl */ export const cloneNumber: Clone<number> = { clone: (n) => n };
/** @derive(Clone) */ export interface Pen { color: Color }
`,
    };
    expect(transformAll(files).code["main.ts"]).toContain("cloneNumber.clone(");
  });
});
