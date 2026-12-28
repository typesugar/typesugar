/**
 * `check` says of a derived value what TypeScript says of one that someone wrote by hand: the same
 * program with the values written out, on the same lines, is the measure. Where typesugar says
 * something else, or where the place of the value in the file matters, the errors are marked in
 * derived-by-hand.test.ts.
 *
 * Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect } from "vitest";
import { CLI_TIMEOUT, cliProjects, errorsIn, hasBuild, UNGUARDED } from "./cli-project.js";

const derivedLib = `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { v: number }
/** @derive(Destructure) */
export interface Point { x: number }
/** @derive(Eq) */
export class Both { constructor(readonly b: number) {} static origin = 1; }
export namespace Both { export type Eq = "a type of that name"; }
/** @derive(Destructure) */
export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
  /** @derive(Destructure) */
  export type Form = { kind: "Round"; r: number } | { kind: "Flat" };
  export const item = 1;
}
export namespace Shop {
  export const round = Round(1);
}
`;

const eq = (type: string) =>
  `export namespace ${type} { export const Eq = { equals: (a: ${type}, b: ${type}) => a === b, notEquals: (a: ${type}, b: ${type}) => a !== b }; }`;
const makers = (type: string, round: string, flat: string) =>
  `export function ${round}(r: number): Extract<${type}, { kind: "${round}" }> { return { kind: "${round}", r }; } export function ${flat}(): Extract<${type}, { kind: "${flat}" }> { return { kind: "${flat}" }; }`;
/** The values that the derives make, by the name of the type. */
const written: Record<string, string> = {
  Vec: eq("Vec"),
  Point: "export function Point(x: number): Point { return { x }; }",
  Both: eq("Both"),
  Shape: makers("Shape", "Circle", "Dot"),
  Way: makers("Way", "Up", "Down"),
  Item: eq("Item"),
  Form: makers("Form", "Round", "Flat"),
  Late: eq("Late"),
  Side: `export function Left(n: number): Left { return { kind: "Left", n }; } export function Right(): Right { return { kind: "Right" }; }`,
};

// Constructors with the names of the types that they make, which come only through an `export *`.
const sides = `import type { Destructure } from "@typesugar/std";
export interface Left { kind: "Left"; n: number }
export interface Right { kind: "Right" }
/** @derive(Destructure) */
export type Side = Left | Right;
`;

// Constructors with names of their own, and nothing else.
const ways = `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Way = { kind: "Up"; r: number } | { kind: "Down" };
`;

// An alias above what it reads.
const above = `import type { Eq } from "typesugar";
export namespace Above {
  import Late = Below.Late;
  export const isSame = (a: Late) => Late.Eq.equals(a, a);
}
export namespace Below {
  /** @derive(Eq) */
  export interface Late { n: number }
}
`;
/** What each derive makes, written below its type and on the line of it. */
const byHand = (source: string) =>
  source.replace(
    /\/\*\* @derive\(\w+\) \*\/(\n *export \w+ (\w+).*)/g,
    (_, type: string, name: string) => `${type} ${written[name]}`
  );
const asWritten = (source: string) => source;

/** Each stands in a block of its own, in a file that imports the types and in the file that has them. */
const uses = {
  right: [
    `({}) instanceof Point;`,
    `Vec["Eq"].equals({ v: 1 }, { v: 1 });`,
    `(Vec)!.Eq.equals({ v: 1 }, { v: 1 });`,
    `const { Eq, ...rest } = Vec; Eq.equals({ v: 1 }, { v: 1 }); rest;`,
    // Beside a value of the source, some with a name like it ("Did you mean 'item'?").
    `Shop.Item.Eq.equals({ n: 1 }, { n: Shop.item });`,
    `Shop["Item"].Eq; Shop["Round"](1);`,
    `const { Item, item } = Shop; Item.Eq; item;`,
    `const { ["Item"]: computed, round: { kind } } = Shop; computed.Eq; kind;`,
    `const { Item: { ["Eq"]: items } } = Shop; items;`,
    `const { Eq: own, origin } = Both; own; origin; Both["Eq"];`,
    `let same: unknown; ({ Item: { Eq: same } } = Shop); same;`,
    `async () => { const { Vec, Shop: s } = await import("./lib.js"); Vec.Eq; s.Item.Eq; };`,
    `type Of = [typeof Vec.Eq, (typeof Shop)["Item"]["Eq"], typeof Shop.Item.Eq]; ({}) as Of;`,
    `let make: unknown; ({ make = Point } = {} as { make?: unknown }); make;`,
    `new Set([Circle(1).kind, Dot().kind]);`,
  ],
  wrong: [
    `({}) instanceof Vec;`,
    `({}) instanceof (Shop.Item);`,
    `Vec.Ord;`,
    `Vec["Ord"];`,
    `(Vec).Ord;`,
    `Vec.Eq.none;`,
    `Vec.Eq.equals({ v: 1 });`,
    `Vec.Eq.equals({ n: 1 }, { v: 1 });`,
    `const { Ord } = Vec; Ord;`,
    `const { ["Ord"]: ord } = Vec; ord;`,
    `const { Item: { Ord: inner } } = Shop; inner;`,
    `let Ord: unknown; ({ Ord } = Vec); Ord;`,
    `(({ Ord } = Vec) => Ord)();`,
    `const [first] = Vec; first;`,
    `let one; [one] = Vec;`,
    `Vec\`x\`;`,
    `[...Vec];`,
    `for (const v of Shop.Item) v;`,
    `(function* () { yield* Vec; })();`,
    `new Shop.Round(1);`,
    `Shop.Item++;`,
    `delete Shop.Item;`,
    `delete Vec.Eq;`,
    `Shop.Item.Eq = Vec.Eq;`,
    `Vec = 1;`,
    `[Vec] = [1];`,
    `for ({ a: Vec } of [{ a: 1 }]);`,
    `class Extended extends (Vec) {} Extended;`,
    `@Vec class Decorated {} new Decorated();`,
    `Vec * 2;`,
    `Vec + 1;`,
    `({ [Vec]: 1 });`,
    `({} as Record<string, number>)[Vec];`,
    `Vec in { a: 1 };`,
    `enum E { A = Vec } E;`,
    `const n: number = Vec; n;`,
    `Point("one"); Shop.Round("one");`,
    `Point(1).y;`,
    `Circle("one");`,
    `Circle(1).none;`,
    `const circle = Circle(1); circle.none;`,
    `const make = Circle; make("one");`,
    `const { Round } = Shop; Round("one");`,
    `const { ["none"]: none } = Circle; none;`,
    `Both.Ord;`,
    `Shop.Itm.Eq;`,
    `type Of = (typeof Vec)["Ord"]; ({}) as Of;`,
    `(c: Dot) => c;`,
  ],
};

// What stands only at the top of a file, and names that come through an `export *`.
const aliases = {
  "all.ts": `export * from "./lib.js";
`,
  "right-top.ts": `import { Circle, Shop, Vec } from "./all.js";
import * as all from "./all.js";
import V = Vec;
import Items = Shop.Item.Eq;
import Round = Shop.Round;
export import Flat = Shop.Flat;
const v: V = { v: 1 };
console.log(
  JSON.stringify([
    V.Eq.equals(v, v),
    Items.equals({ n: 1 }, { n: 1 }),
    Round(1).kind,
    Circle(1).kind,
    all.Circle(1).kind,
    all.Shop.Item.Eq.equals({ n: 1 }, { n: 1 }),
  ])
);
`,
  "all-sides.ts": `export * from "./sides.js";
`,
  "all-ways.ts": `export * from "./ways.js";
`,
  "right-sides.ts": `import * as all from "./all-sides.js";
import * as ways from "./all-ways.js";
const { Left } = all;
console.log(JSON.stringify([Left(1), all.Right(), ways.Up(2)]));
`,
  "wrong-sides.ts": `import * as all from "./all-sides.js";
import * as ways from "./all-ways.js";
const { Left, Lft } = all;
export const errors = [Left("one"), Lft, all.Left("one"), all.Rght()];
export const more = [ways.Up("two"), ways.Upp];
`,
  "wrong-top.ts": `import { Circle, Shop, Square } from "./all.js";
import None = Shop.Item.Ord;
import Rond = Shop.Rond;
export const errors = [None, Rond, Circle("one"), Square];
export type Wrong = [Shop.Item.Eq, Shop.Round];
`,
};

const imports = `import { Both, Circle, Dot, Point, Shop, Vec } from "./lib.js";\n`;
const inBlocks = (list: string[]) => list.map((use) => `{ ${use} }\n`).join("");

/** All files of the comparison, with their types as `as` gives them. */
const programOf = (as: (source: string) => string) => {
  const lib = as(derivedLib);
  return {
    "lib.ts": lib,
    "sides.ts": as(sides),
    "ways.ts": as(ways),
    "right-above.ts": as(above),
    "wrong.ts": imports + inBlocks(uses.wrong),
    "right.ts": imports + inBlocks(uses.right),
    "beside-wrong.ts": lib + inBlocks(uses.wrong),
    "beside-right.ts": lib + inBlocks(uses.right),
    ...aliases,
  };
};

describe.skipIf(!hasBuild)(
  "a derived value, beside one written by hand",
  { timeout: CLI_TIMEOUT },
  () => {
    const project = cliProjects();

    it.each(["check", "check --strict"])(
      "`%s` says of a use what TypeScript says of it with the companion written by hand",
      async (command) => {
        const options = { declaration: true, experimentalDecorators: true };
        const hand = project(`${command}, by hand`, programOf(byHand), { options });
        const derived = project(command, programOf(asWritten), { options });
        const expected = errorsIn((await hand.cli("check")).output);
        const lineOf = (said: string) => Number(/\((\d+)/.exec(said)![1]);
        const linesIn = (file: string) =>
          new Set(expected.filter((s) => s.startsWith(`${file}.ts`)).map(lineOf));
        expect(linesIn("wrong")).toEqual(new Set(uses.wrong.map((_, i) => i + 2)));
        expect(linesIn("beside-wrong").size).toBe(uses.wrong.length);
        expect(linesIn("wrong-top").size).toBe(5);
        expect(linesIn("wrong-sides").size).toBe(3);
        const right = ["right", "beside-right", "right-top", "right-sides", "right-above"];
        for (const file of [...right, "lib", "sides", "ways"]) {
          expect(linesIn(file).size).toBe(0);
        }
        const { output } = await derived.cli(...command.split(" "));
        expect(errorsIn(output), output).toEqual(expected);
      }
    );

    it("each right use runs", async () => {
      const files = {
        "lib.ts": derivedLib,
        "beside.ts": derivedLib + inBlocks(uses.right),
        "main.ts": `import type { Eq } from "typesugar";
import "./beside.js";
import { Point, Shop, Vec } from "./lib.js";
export namespace Use {
  // TypeScript says nothing of an alias above what it reads.
  import F = Form;
  export const same = (a: F.State, b: F.State) => F.State.Eq.equals(a, b);
}
export function Form() {}
export namespace Form {
  /** @derive(Eq) */
  export interface State { n: number }
}
const v = { v: 1 }, item = { n: 1 };
const { Eq: vecs, ...rest } = Vec;
const { Item, item: one } = Shop;
const { Item: { ["Eq"]: items } } = Shop;
console.log(
  JSON.stringify([
    ({}) instanceof Point,
    vecs.equals(v, v),
    Object.keys(rest).length,
    Item.Eq.equals(item, item),
    one,
    items.equals(item, item),
    Vec["Eq"].equals(v, v),
    (Vec)!.Eq.equals(v, v),
    Shop.round.kind,
    Use.same(item, item),
  ])
);
`,
        // `Point` is used only as a default.
        "default.ts": `import { Point } from "./lib.js";
let make: unknown;
({ make = Point } = {} as { make?: unknown });
console.log(JSON.stringify(typeof make));
`,
        "all.ts": aliases["all.ts"],
        "top.ts": aliases["right-top.ts"],
        "sides.ts": sides,
        "all-sides.ts": aliases["all-sides.ts"],
        "ways.ts": ways,
        "all-ways.ts": aliases["all-ways.ts"],
        "right-sides.ts": aliases["right-sides.ts"],
      };
      const { cli, run } = project("runs", files, { pkg: UNGUARDED });
      expect((await cli("build")).output).toBe("");
      expect(run("main.js")).toEqual([false, true, 0, true, 1, true, true, true, "Round", true]);
      expect(run("default.js")).toEqual("function");
      expect(run("top.js")).toEqual([true, true, "Round", "Circle", "Circle", true]);
      const made = [{ kind: "Left", n: 1 }, { kind: "Right" }, { kind: "Up", r: 2 }];
      expect(run("right-sides.js")).toEqual(made);
    });
  }
);
