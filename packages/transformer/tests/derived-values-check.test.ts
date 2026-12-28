/**
 * What `check` says of a file that uses a value which a derive makes: the errors of the source with
 * the value in it, where `--strict` gives those of the expansion. Here the projects that the check
 * corpus can't have, in which both say the same: files that switch derives off, a derive that
 * fails, JavaScript, CommonJS, compiler options, a syntax error, `watch`. What only the source can
 * say is in derived-by-hand.test.ts.
 *
 * Spawns the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect } from "vitest";
import {
  CLI_TIMEOUT,
  cliProjects,
  errorsIn,
  hasBuild,
  UNGUARDED,
  type CliProject,
} from "./cli-project.js";

const LIB = `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { v: number }
/** @derive(Destructure) */
export interface Pt { x: number }
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
`;

/** `check` and `check --strict` both find `errors`, each said once. */
async function expectBoth({ cli }: CliProject, errors: string[]): Promise<string> {
  const [plain, strict] = await Promise.all([cli("check"), cli("check", "--strict")]);
  expect(errorsIn(plain.output), plain.output).toEqual(errors);
  expect(errorsIn(strict.output), strict.output).toEqual(errors);
  return plain.output;
}

describe.skipIf(!hasBuild)("a file that uses derived values", { timeout: CLI_TIMEOUT }, () => {
  const project = cliProjects();

  it("a derive that is switched off makes nothing, in its file and in another", async () => {
    const off = (directive: string, comment = "") => `${directive}
import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Off { v: number } ${comment}
export const p: Off = { v: 1 };
export { Off as Other };
`;
    const use = (name: string) => `import { summon, type Eq } from "typesugar";
import "@typesugar/std/syntax/eq";
import { Off, p } from "./${name}.js";
export { Off } from "./${name}.js";
export const eq = summon<Eq<Off>>();
console.log(JSON.stringify([eq.equals(p, { v: 1 }), eq.equals(p, { v: 2 })]));
`;
    const right: Record<string, string> = {};
    const wrong: Record<string, string> = {};
    const errors: string[] = [];
    const offs = {
      all: [`"use no typesugar";`],
      macros: [`"use no typesugar macros";`],
      derive: [`"use no typesugar derive";`],
      line: ["", "// @ts-no-typesugar derive"],
    };
    for (const [name, [directive, comment]] of Object.entries(offs)) {
      right[`${name}.ts`] = off(directive, comment);
      right[`use-${name}.ts`] = use(name);
      wrong[`wrong-${name}.ts`] = `import "@typesugar/std/syntax/eq";
import { Off, p } from "./${name}.js";
export const errors = [Off.Eq, p.equals(p), Off.nope];
`;
      wrong[`own-${name}.ts`] = `${right[`${name}.ts`]}export const errors = [Off.Eq, p.nope];
`;
      errors.push(`own-${name}.ts(7,24) TS2693`, `own-${name}.ts(7,34) TS2339`);
      errors.push(`wrong-${name}.ts(3,24) TS2693`, `wrong-${name}.ts(3,34) TS2339`);
      errors.push(`wrong-${name}.ts(3,45) TS2693`);
    }
    const built = project("off", right);
    expect((await built.cli("build")).failed).toBe(false);
    for (const name of Object.keys(offs))
      expect(built.run(`use-${name}.js`)).toEqual([true, false]);
    // A type is no value of the module that is left.
    await expectBoth(project("off-wrong", { ...right, ...wrong }), errors.sort());
  });

  it("a derive that fails says why, once, and what uses its value is an error as well", async () => {
    const used = project(
      "fails",
      {
        "lib.ts": LIB,
        "main.ts": `import { comptime, summon, type Eq } from "typesugar";
import { Vec } from "./lib.js";
/** @derive(Eq) */
export interface Fails { u: Unknown }
export const right = Vec.Eq.equals({ v: 1 }, { v: 1 });
export const errors = [Fails.Eq, Fails.nope, Vec.Ord];
export const text: string = comptime(() => { throw new Error("no"); });
export const wrong: string = comptime(() => 1 + 1);
export const none = summon<Eq<symbol[]>>();
`,
        // The tag uses the import, also where the derive then writes nothing.
        "only.ts": `import type { Eq } from "typesugar";
import { Vec } from "./lib.js";
/** @derive(Eq) */
export interface Fails { u: Unknown }
export const right = Vec.Eq;
`,
      },
      { options: { noUnusedLocals: true } }
    );
    const said = await expectBoth(used, [
      "main.ts(4,18) TS9106",
      "main.ts(4,29) TS2304",
      "main.ts(6,24) TS2693",
      "main.ts(6,34) TS2693",
      "main.ts(6,50) TS2339",
      "main.ts(7,29) TS9209",
      "main.ts(8,14) TS2322",
      "main.ts(9,21) TS9001",
      "only.ts(4,18) TS9106",
      "only.ts(4,29) TS2304",
    ]);
    // It is written.
    expect(said).not.toContain("exists when");
  });

  it("a type that doesn't derive what is asked of it is told how", async () => {
    const text = `import type { Eq } from "typesugar";
export interface Vec { v: number }
export const same = Vec.Eq;
`;
    const said = await expectBoth(project("hint", { "main.ts": text }), ["main.ts(3,21) TS2693"]);
    expect(said).toContain("`Vec.Eq` exists when `Vec` derives it: write `/** @derive(Eq) */`");
  });

  it("an argument that doesn't go with the instance of a call is said once", async () => {
    const has = `import { type Eq, implicit } from "typesugar";
import { Pt, Vec } from "./lib.js";
/** @typeclass */
export interface GraphLike<G, N> { nodes(graph: G): N[] }
/** @impl */
const linksGraph: GraphLike<Map<number, number>, number> = { nodes: (graph) => [...graph.keys()] };
/** @impl */
export function listGraph<A>(): GraphLike<A[], A> { return { nodes: (graph) => graph }; }
export function has<G, N>(graph: G, node: N, GL: GraphLike<G, N> = implicit()): boolean {
  return GL.nodes(graph).includes(node);
}
const links = new Map([[1, 2]]);
`;
    const own = `/** @derive(Eq) */ interface Own { n: number }\n`;
    const typed = `${has}export const eqs = [Vec.Eq];
export const right = [has(links, 1), has([Pt(1)], Pt(1)), has(links, Pt(1).x)];
export const wrong = has(links, "one");
`;
    const said = await expectBoth(project("argument", { "lib.ts": LIB, "own.ts": own + typed }), [
      "own.ts(16,33) TS9014",
    ]);
    expect(said).toContain("`string` where `linksGraph` has `number`");
    // Here only the program with the derived code has the type of the argument.
    const derived = `${typed}class Box<G> {
  constructor(private readonly graph: G) {}
  has<N>(node: N, GL: GraphLike<G, N> = implicit()): boolean {
    return GL.nodes(this.graph).includes(node);
  }
}
/** @typeclass */
interface Sized<A> { size(a: A): number }
export const wrongs = [
  has(links, Pt(1)),
  has([1], Pt(1)),
  new Box([1]).has(Pt(1)),
];
/** @impl */
const linksSized: Sized<typeof links> = { size: () => Number(has([1], Pt(1))) };
export const expected = has(
  [1],
  // @ts-expect-error a number is wanted
  Pt(1)
);
`;
    const script = `import { has } from "./use.js";
import { Pt } from "./lib.js";
export const wrong = has([1], Pt(1));
`;
    const wrong = project(
      "argument-derived",
      { "lib.ts": LIB, "own.ts": own + derived, "use.ts": derived, "script.js": script },
      { options: { noUnusedParameters: true, allowJs: true, checkJs: true } }
    );
    const { output } = await wrong.cli("check");
    expect(errorsIn(output), output).toEqual([
      "own.ts(16,33) TS9014",
      "own.ts(26,19) TS2345",
      "own.ts(27,17) TS2345",
      "own.ts(28,25) TS2345",
      "own.ts(31,76) TS2345",
      "script.js(3,22) TS2345",
      "use.ts(15,33) TS9014",
      "use.ts(25,19) TS2345",
      "use.ts(26,17) TS2345",
      "use.ts(27,25) TS2345",
      "use.ts(30,76) TS2345",
    ]);
    expect(output).toContain("Give the value a type annotation");
  });

  it("an import that typesugar added for a call offers the user nothing", async () => {
    const used = project(
      "added-import",
      {
        "lib.ts": LIB,
        "graph.ts": `import { implicit } from "typesugar";
/** @typeclass */
export interface GraphLike<G, N> { nodes(graph: G): N[] }
export const nodeList = <G, N>(graph: G, GL: GraphLike<G, N> = implicit()): N[] => GL.nodes(graph);
`,
        "bag.ts": `import type { GraphLike } from "./graph.js";
export class Bag { is = [5]; }
/** @impl */
export const bagGraph: GraphLike<Bag, number> = { nodes: (bag) => bag.is };
`,
        "main.ts": `import { nodeList } from "./graph.js";
import { Bag } from "./bag.js";
import { Vec } from "./lib.js";
export const right = [nodeList(new Bag())[0].toFixed(1), Vec.Eq];
export const wrong = new Bag().nodes();
`,
      },
      { options: { noUnusedLocals: true } }
    );
    const said = await expectBoth(used, ["main.ts(5,32) TS2339"]);
    expect(said).not.toContain("didn't call the extension");
  });

  it("JavaScript that is checked", async () => {
    const right = `import { Pt, Shop, Vec } from "./lib.js";
export const all = [Vec.Eq.equals({ v: 1 }, { v: 1 }), Pt(1).x, Shop.Item.Eq.equals({ n: 1 }, { n: 2 })];
console.log(JSON.stringify(all));
`;
    const wrong = `import { Pt, Vec } from "./lib.js";
export const errors = [Vec.Ord, Pt("one"), Pt(1).y];
/** @type {string} */
export const text = Pt(1).x;
`;
    const options = { allowJs: true, checkJs: true };
    const built = project("js", { "lib.ts": LIB, "right.js": right }, { options });
    expect((await built.cli("build")).failed).toBe(false);
    expect(built.run("right.js")).toEqual([true, 1, false]);
    const files = { "lib.ts": LIB, "right.js": right, "wrong.js": wrong };
    await expectBoth(project("js-wrong", files, { options }), [
      "wrong.js(2,28) TS2339",
      "wrong.js(2,36) TS2345",
      "wrong.js(2,50) TS2339",
      "wrong.js(4,14) TS2322",
    ]);
  });

  it("a CommonJS file that imports the module when it runs", async () => {
    const right = `const load = async () => {
  const { Vec, Pt } = await import("./lib.cjs");
  const lib = await import("./lib.cjs");
  const { Eq } = (await import("./lib.cjs")).Vec;
  return [Vec.Eq.equals({ v: 1 }, { v: 1 }), Pt(2).x, lib.Shop.Item.Eq.equals({ n: 1 }, { n: 2 }), Eq.equals({ v: 1 }, { v: 1 })];
};
void load().then((all) => console.log(JSON.stringify(all)));
`;
    const wrong = `export const errors = async () => [
  (await import("./lib.cjs")).Vec.Ord,
  (await import("./lib.cjs")).Pt("one"),
  (await import("./lib.cjs")).Vex,
];
`;
    const built = project("cjs", { "lib.cts": LIB, "right.cts": right });
    expect((await built.cli("build")).failed).toBe(false);
    expect(built.run("right.cjs")).toEqual([true, 2, false, true]);
    const files = { "lib.cts": LIB, "right.cts": right, "wrong.cts": wrong };
    const errors = ["wrong.cts(2,35) TS2339", "wrong.cts(3,34) TS2345", "wrong.cts(4,31) TS2339"];
    await expectBoth(project("cjs-wrong", files), errors);
  });

  it("names that nothing uses, and none that a derive wrote", async () => {
    const files = {
      "lib.ts": LIB,
      "main.ts": `import type { Destructure } from "@typesugar/std";
import { Pt, Shop, Vec } from "./lib.js";
/** @derive(Destructure) */
interface Own { x: number }
/** @derive(Destructure) */
type Way = { kind: "Up"; r: number } | { kind: "Down" };
const unused = Vec.Eq;
export const f = (a: number, b: number) => { const { x } = Own(a); return Pt(1); };
export const up = Up(1);
let written = Vec.Eq;
written = Vec.Eq;
`,
    };
    const options = { noUnusedLocals: true, noUnusedParameters: true };
    await expectBoth(project("unused", files, { options }), [
      "main.ts(10,5) TS6133",
      "main.ts(2,14) TS6133",
      "main.ts(7,7) TS6133",
      "main.ts(8,30) TS6133",
      "main.ts(8,52) TS6133",
    ]);
  });

  it("`erasableSyntaxOnly` is about the source, not about the namespaces that a derive writes", async () => {
    const files = {
      "main.ts": `${LIB}export const same = Vec.Eq;
export enum Color { Red }
export class A { constructor(public x: number) {} }
`,
    };
    const errors = ["main.ts(12,13) TS1294", "main.ts(13,30) TS1294"];
    await expectBoth(project("erasable", files, { options: { erasableSyntaxOnly: true } }), errors);
  });

  it("a file with a syntax error keeps the other errors that aren't about a derived value", async () => {
    const files = {
      "lib.ts": LIB,
      "main.ts": `import { Vec } from "./lib.js";
export const right = Vec.Eq.equals({ v: 1 }, { v: 1 });
export const wrong: number = "text";
export const unfinished = ;
export const used = [Vec.Eq, ;
`,
    };
    const { output } = await project("syntax", files).cli("check");
    expect(errorsIn(output), output).toEqual([
      "main.ts(3,14) TS2322",
      "main.ts(4,27) TS1109",
      "main.ts(5,30) TS1137",
    ]);
  });

  it("code that a macro leaves out is judged as written, but for what derives and imports make", async () => {
    const files = {
      "lib.ts": `${LIB}/** @extension */
export const twice = (n: number): number => n * 2;
`,
      "main.ts": `import { staticAssert } from "typesugar";
import { Vec, twice } from "./lib.js";
export const used = [Vec.Eq, (1).twice()];
staticAssert(Vec.Eq === undefined, "derived");
staticAssert((2).twice() === 4, "imported");
staticAssert((3).thrice() === 9, "neither");
`,
    };
    // The assertions, which can't be evaluated, and the one error in them.
    await expectBoth(project("left-out", files), [
      "main.ts(4,1) TS9219",
      "main.ts(5,1) TS9219",
      "main.ts(6,1) TS9219",
      "main.ts(6,18) TS2339",
    ]);
  });

  it("an error that is in no file of the program", async () => {
    const files = {
      "main.ts": `${LIB}export const wrong: number = Vec.Eq;
`,
    };
    const { cli } = project("config", files, { options: { rootDir: "none" } });
    for (const args of [["check"], ["check", "--strict"]]) {
      const { output } = await cli(...args);
      expect(output).toContain("'rootDir' is expected to contain all source files");
      expect(errorsIn(output), output).toContain("main.ts(11,14) TS2322");
      expect(output).toContain("Found 2 errors");
    }
  });

  it("`watch`, when a file starts and stops using one", async () => {
    const plain = `import { type Vec } from "./lib.js";
export const wrong: number = "text";
export const v: Vec = { v: 1 };
`;
    const uses = `import { Vec } from "./lib.js";
export const wrong: number = "text";
export const errors = [Vec.Eq.equals({ v: 1 }, { v: 1 }), Vec.Ord];
`;
    const { write, watch } = project(
      "watch",
      { "lib.ts": LIB, "main.ts": plain },
      { pkg: UNGUARDED }
    );
    const { finds, stop } = watch();
    try {
      await finds(["main.ts(2,14) TS2322"]);
      write("main.ts", uses);
      await finds(["main.ts(2,14) TS2322", "main.ts(3,63) TS2339"]);
      // The derive goes from the other file, and comes back.
      write(
        "lib.ts",
        LIB.replace("/** @derive(Eq) */\nexport interface Vec", "export interface Vec")
      );
      await finds(["main.ts(2,14) TS2322", "main.ts(3,24) TS2693", "main.ts(3,59) TS2693"]);
      write("lib.ts", LIB);
      await finds(["main.ts(2,14) TS2322", "main.ts(3,63) TS2339"]);
      write("main.ts", plain);
      await finds(["main.ts(2,14) TS2322"]);
    } finally {
      stop();
    }
  });

  it("`watch`, after an edit to a file that has nothing to do with it", async () => {
    // Each call of the chain is written as one of `twice` in a text of its own.
    const main = `import { twice } from "./twice.js";
import { Vec } from "./lib.js";
export const same = Vec.Eq.equals({ v: 1 }, { v: 2 });
export const n = (1).twice().twice();
`;
    const files = {
      "lib.ts": LIB,
      "twice.ts": `/** @extension */
export function twice(n: number): number { return n * 2; }
`,
      "other.ts": "export {};\n",
      "main.ts": main,
    };
    const { write, watch } = project("watch-other", files, { pkg: UNGUARDED });
    const { finds, stop } = watch();
    try {
      await finds([]);
      write("other.ts", `export const wrong: string = 1;\n`);
      await finds(["other.ts(1,14) TS2322"]);
      write("other.ts", "export {};\n");
      await finds([]);
      write("main.ts", main.replace("{ v: 2 }", "2"));
      await finds(["main.ts(3,45) TS2345"]);
    } finally {
      stop();
    }
  });
});
