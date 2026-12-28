/**
 * An `@impl` in a namespace, such as its type's own: `Point.show`. The tests load what they built. The
 * macro wrote a `namespace Point` for it into that namespace, and no file with one could be loaded.
 */
import { describe, expect, it } from "vitest";
import { mainOf, ran, transformAll, run, typecheck } from "./external-types-harness.js";
import * as std from "@typesugar/std";

const HEAD = `import "typesugar/required";
import { extend, implicit, summon, type Eq, type Show } from "typesugar";\n`;

/** A `Show<type>` in `namespace name`, below what declares the type. */
const showIn = (name: string, type = name): string => `export namespace ${name} {
  /** @impl */
  export const text: Show<${type}> = { show: (p) => "P" + p.x };
}\n`;
const USES = `const shown = <A>(a: A, S: Show<A> = implicit()): string => S.show(a);
export const all = [summon<Show<Point>>().show(p), extend(p).show(), shown(p)];`;

const TYPES: readonly [string, string, string][] = [
  ["an interface", "export interface Point { x: number }", "{ x: 1 }"],
  ["a type alias", "export type Point = { x: number };", "{ x: 1 }"],
  ["a class", "export class Point { constructor(readonly x: number) {} }", "new Point(1)"],
];

describe.each(TYPES)("in the namespace of %s", (_, type, value) => {
  const point = `${type}\n${showIn("Point")}`;

  it("is found in the file itself", () => {
    const main = `${HEAD}${point}const p: Point = ${value};\n${USES}`;
    expect(ran({ "main.ts": main }).all).toEqual(["P1", "P1", "P1"]);
  });

  it.each([
    ["with its type", "p, Point"],
    ["with a value of it", "p, type Point"],
  ])("is found from another file: %s", (_, names) => {
    const files = {
      "point.ts": `${HEAD}${point}export const p: Point = ${value};`,
      "main.ts": `${HEAD}import { ${names} } from "./point.js";\n${USES}`,
    };
    expect(ran(files).all).toEqual(["P1", "P1", "P1"]);
  });
});

const POINT = "export interface Point { x: number }\n";
const P = "const p: Point = { x: 1 };\n";

describe("in the file itself", () => {
  it("is found in a namespace of another name, and in one of a namespace", () => {
    const tools = `${HEAD}${POINT}${showIn("Tools", "Point")}${P}${USES}`;
    expect(ran({ "main.ts": tools }).all).toEqual(["P1", "P1", "P1"]);
    const shop = `${HEAD}export namespace Shop {\n${POINT}${showIn("Point")}}
type Point = Shop.Point;\n${P}${USES}`;
    expect(ran({ "main.ts": shop }).all).toEqual(["P1", "P1", "P1"]);
  });

  it("is found as a function, with a long tag, and for an operator", () => {
    const main = `${HEAD}import "@typesugar/std/syntax/eq/ops";
export interface Box<A> { v: A }
export namespace Box {
  /** @impl */ export function show<A>(S: Show<A>): Show<Box<A>> {
    return { show: (b) => "Box(" + S.show(b.v) + ")" };
  }
}
${POINT}export namespace Point {
  /** @impl Eq<Point> */
  export const eq = { equals: (a: Point, b: Point) => a.x === b.x, notEquals: () => false };
}
const b: Box<number> = { v: 1 };
export const all = [extend(b).show(), { x: 1 } as Point === ({ x: 1 } as Point)];`;
    expect(ran({ "main.ts": main }).all).toEqual(["Box(1)", true]);
  });

  it("is the second instance beside one that the type derives", () => {
    const { said } = mainOf({
      "main.ts": `${HEAD}/** @derive(Show) */ ${POINT}${showIn("Point")}${P}${USES}`,
    });
    expect(said).toContain("Point.text (main.ts:6) and Point.Show (main.ts:3) are both for Point");
  });

  it("comes too late for a use above it, but not for one that runs later", () => {
    const { said } = mainOf({
      "main.ts": `${HEAD}${POINT}${P}export const is = extend(p).show();\n${showIn("Point")}`,
    });
    expect(said).toContain("Point.text is made at main.ts:8, below this");
    const later = `${HEAD}${POINT}${P}const f = () => extend(p).show();\n${showIn("Point")}
export const is = f();`;
    expect(ran({ "main.ts": later }).is).toBe("P1");
  });

  it("isn't found where the namespace doesn't export it", () => {
    const { said } = mainOf({
      "main.ts": `${HEAD}${POINT}${showIn("Point").replace("  export const", "  const")}${P}
export const is = extend(p).show();`,
    });
    expect(said).toContain("there is no Show instance for it in scope");
  });
});

it("a constant beside the type still makes the companion of its name", () => {
  const { code } = transformAll({
    "main.ts": `${HEAD}${POINT}/** @impl Show<Point> */ export const text: Show<Point> = { show: () => "mine" };`,
  });
  expect(typecheck(code)).toEqual([]);
  const { Point } = run(code, "main.ts", { "@typesugar/std": std });
  expect(Point.Show.show()).toBe("mine");
});

it("a constant in a function is used by no call, and the tag says so", () => {
  const files = {
    "main.ts": `${HEAD}/** @derive(Show) */ ${POINT}export const is = ((p: Point) => {
  /** @impl */
  const mine: Show<Point> = { show: () => "mine" };
  return [summon<Show<Point>>().show(p), extend(p).show(), mine.show(p)];
})({ x: 1 });`,
  };
  const { code, diagnostics } = transformAll(files);
  const { is } = run(code, "main.ts", { "@typesugar/std": std });
  expect(is).toEqual(["Point(x = 1)", "Point(x = 1)", "mine"]);
  expect(diagnostics["main.ts"]).toEqual([
    "warning: @impl Show<Point>: 'mine' is declared in a function or block, where no call finds it. " +
      "Declare it at the top level of the file, or remove the tag and pass it yourself.",
  ]);
});
