/**
 * Which files are checked in the program that has what the derives make: those that use such a value,
 * and all that import one of these. The others are checked as written (derived-values-check.test.ts).
 */

import { describe, it, expect } from "vitest";
import * as path from "node:path";
import * as ts from "typescript";
import { loadMacroPackages } from "../src/macro-loader.js";
import { filesWithDerivedValues } from "../src/derived-files.js";
import { cliProjects } from "./cli-project.js";

const LIB = `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { v: number }
/** @derive(Destructure) */
export interface Pt { x: number }
/** @derive(Eq) */
export class Box { size = 1; static zero = 0; }
export namespace Shop {
  /** @derive(Eq) */
  export class Item { n = 1 }
  export const open = () => new Item();
}
export { Shop as Store };
export let last = 1;
export interface Plain { n: number }
`;

/** Code that uses one, by what it uses. Each names it in its own way: the names are those of all files. */
const USES = {
  companion: `import { Vec } from "./lib.js"; export const all = Vec.Eq;`,
  "companion of a class": `import { Box } from "./lib.js"; export const all = [Box];`,
  "renamed import": `import { Vec as Renamed } from "./lib.js"; export const all = Renamed.Eq;`,
  "default import": `import Given from "./types that derive.js"; export const all = Given.Eq;`,
  "import with `=`": `import * as lib from "./lib.js"; import V = lib.Shop.Item; export type All = V;`,
  "default of a module": `import * as lib from "./types that derive.js"; export const all = [lib.default];`,
  "renamed export": `import * as lib from "./exported again.js"; export const all = [lib.B];`,
  "exported module": `import * as lib from "./exported again.js"; export const all = [lib.whole];`,
  "module that exports all of another": `import * as lib from "./exports all.js"; export const all = lib;`,
  constructor: `import { Pt } from "./lib.js"; export const all = [1].map(Pt);`,
  "constructor, with new": `import { Pt } from "./lib.js"; export const all = new Pt(1);`,
  "companion through a module": `import * as lib from "./lib.js"; export const all = lib.Shop.Item.Eq;`,
  "class to extend": `import { Box } from "./lib.js"; export class All extends Box {}`,
  "class to compare": `import { Box } from "./lib.js"; export const is = (v: unknown) => v === Box;`,
  "class to give": `import { Box } from "./lib.js"; export const all = new WeakSet(Box);`,
  "class to test": `import { Box } from "./lib.js"; export const is = Box instanceof Function;`,
  "class for what it derives, and has inherited": `import type { Eq } from "typesugar";
class Base { static Eq = 1; }
/** @derive(Eq) */
class Sub extends Base { n = 1; }
export const all = Sub.Eq;`,
  shorthand: `import { Pt } from "./lib.js"; export const all = { Pt };`,
  namespace: `import { Store } from "./lib.js"; export const all = { ...Store };`,
  "class of itself, in a static method": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Own { static all() { return [1].map(() => this.Eq); } }`,
  "class of itself, in a static block": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Own { static { console.log(this); } }`,
  "class of itself, in a type": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Own { static all(eq: typeof this.Eq) { return eq; } }`,
  "class of itself, when it is made": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Own { of = 1; constructor() { console.log(new.target); } }`,
  module: `import * as lib from "./lib.js"; export const all = lib;`,
  "module, when it runs": `export const all = import("./lib.js");`,
  "module, when it runs, in a template": "export const all = import(`./lib.js`);",
  "typeof import": `export type All = typeof import("./lib.js");`,
  typeof: `import { Vec } from "./lib.js"; export type All = typeof Vec;`,
  "constructor of a variant": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Round"; r: number } | { kind: "Dot" };
export const all = Round(1);`,
  "constructor of a variant, as a type": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Round"; r: number } | { kind: "Dot" };
export type All = Round;`,
  "constructor of a variant, set": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Round"; r: number } | { kind: "Dot" };
Round = 1;`,
  "namespace that has one of its own": `import type { Eq } from "typesugar";
namespace Around {
  /** @derive(Eq) */
  interface Item { n: number }
}
export const all = Around;`,
  "name of a global": `import type { Eq } from "typesugar";
/** @derive(Eq) */
interface Map { n: number }
export const all = new Map();`,
  "own namespace": `import type { Eq } from "typesugar";
export namespace Own {
  /** @derive(Eq) */
  export interface Item { n: number }
}
export const all = Own;`,
  "own namespace, two deep": `import type { Eq } from "typesugar";
export namespace Own {
  export namespace Inner {
    /** @derive(Eq) */
    export interface Item { n: number }
  }
}
export const all = Own;`,
};

/** Code that names one, or a type that has one, and uses none. */
const OTHERS = {
  nothing: `export const all = 1;`,
  type: `import { Vec, Shop } from "./lib.js"; export type All = [Vec, Shop.Item];`,
  "import type": `export type All = [import("./lib.js").Vec, import("./lib.js").Shop.Item];`,
  "value beside it": `import { last } from "./lib.js"; export const all = last;`,
  "class, for what it has": `import { Box, Shop } from "./lib.js"; import * as lib from "./lib.js";
export const all = [new Box(), new Shop.Item(), new lib.Box(), Box.zero, Shop.open(), lib.Shop.open()];
export const is = (v: unknown) => v instanceof Box || v instanceof lib.Shop.Item;`,
  "own class, for what it has": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export class Own {
  static zero = 0; static two = () => this.zero; static meta = () => import.meta;
  n = this.of(); of() { return this.n; } self() { return this; }
}
export const all = [new Own(), Own.zero];`,
  "own type, whose constructor has its name": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export interface Own { n: number }
export type All = Own;`,
  "class of itself, which derives nothing": `export class Box { static all() { return this; } }`,
  "module that exports itself": `export * from "./module that exports itself.js"; import * as lib from "./module that exports itself.js"; export const all = lib;`,
  "type, as a value": `import { Plain } from "./lib.js"; export const all = Plain;`,
  "exported again": `export { Vec, Pt, Shop, Box as B } from "./lib.js"; export * from "./lib.js"; export * as whole from "./lib.js";`,
  "types that derive": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Own { n: number }
/** @derive(Eq) */
export class Two { n = 1 }
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}
/** @derive(Eq) */
export default class Main { n = 1 }`,
  shapes: `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Round"; r: number } | { kind: "Dot" };`,
  "exports all": `export * from "./shapes.js";`,
};

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  strict: true,
  skipLibCheck: true,
  noUnusedLocals: true,
  types: [],
  noEmit: true,
};

/** `P`, which derives, beside what has its name or the one of its member. */
const CLASHES = {
  constant: `export const P = 1;`,
  "class expression": `export const P = class {};`,
  "function declaration": `export function P() {}`,
  import: `import { P } from "./values.js"; export { P };`,
  "default import": `import P from "./values.js"; export { P };`,
  "import of a module": `import * as P from "./values.js"; export { P };`,
};

describe("the files checked with what the derives make", () => {
  const project = cliProjects();

  /** The program of LIB and `texts`, which are named without their `.ts`. */
  function programOf(
    name: string,
    texts: Record<string, string>,
    options: ts.CompilerOptions = {}
  ) {
    const files = Object.entries({ lib: LIB, ...texts }).map(([file, text]) => [
      `${file}.ts`,
      text,
    ]);
    const { dir } = project(name, Object.fromEntries(files));
    const program = ts.createProgram(
      files.map(([file]) => path.join(dir, file)),
      { ...OPTIONS, ...options }
    );
    loadMacroPackages(program);
    return program;
  }

  /** Those files of `program`, sorted. */
  function foundIn(program: ts.Program): string[] {
    const files = [...filesWithDerivedValues(program)];
    return files.map((file) => path.basename(file).replace(/(\.d)?\.ts$/, "")).sort();
  }

  it("are those whose code uses one", () => {
    const program = programOf("uses", { ...USES, ...OTHERS });
    expect(foundIn(program)).toEqual(Object.keys(USES).sort());
  });

  it("are those that import one of these, whatever for, directly or through others", () => {
    const texts = {
      origin: `import { Vec } from "./lib.js"; export const origin = () => Vec.Eq; export let n = 1;`,
      value: `import { origin } from "./origin.js"; export const all = [origin()];`,
      type: `import type { origin } from "./origin.js"; export type All = ReturnType<typeof origin>;`,
      "import type": `export type All = import("./origin.js").none;`,
      "another value": `import { n } from "./origin.js"; export const all = n;`,
      "side effect": `import "./origin.js"; export {};`,
      "when it runs": `export const all = async () => (await import("./origin.js")).origin;`,
      "exported again": `export * from "./origin.js";`,
      through: `import { origin } from "./exported again.js"; export const all = origin;`,
      "through two": `import { all } from "./through.js"; export const two = all;`,
      apart: `import { last } from "./lib.js"; export const all = last;`,
    };
    const { apart: _, ...found } = texts;
    expect(foundIn(programOf("importers", texts))).toEqual(Object.keys(found).sort());
  });

  it("are those that import or export a constructor that the source doesn't have", () => {
    const shapes = `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Circle"; r: number } | { kind: "Dot" };
`;
    const texts = {
      shapes,
      off: `"use no typesugar derive";\n${shapes}`,
      "export of none": `export { Circle } from "./off.js";`,
      use: `import { Circle } from "./shapes.js"; export const all = Circle(1);`,
      "exported again": `export { Circle } from "./shapes.js"; export { Vec } from "./lib.js";`,
      "without an error": `// @ts-ignore\nimport { Circle } from "./shapes.js"; export const all = Circle(1);`,
      type: `import type { Vec } from "./lib.js"; export const all: Vec = { v: 1 };`,
      "type, as a value is": `import { Vec } from "./lib.js"; export const all: Vec = { v: 1 };`,
    };
    const program = programOf("imported", texts, { verbatimModuleSyntax: true });
    const found = ["export of none", "exported again", "use", "without an error"];
    expect(foundIn(program)).toEqual(found);
  });

  it("are all, if one of these has something for files that don't import it", () => {
    const uses = `import { Vec } from "./lib.js"; export const all = Vec.Eq;`;
    const other = `export const other = 1;`;
    const ways = {
      global: { uses: `${uses}\ndeclare global { var made: typeof all; }`, other },
      module: {
        uses: `${uses}\ndeclare module "./lib.js" { interface Plain { of: typeof all } }`,
        other,
      },
      script: { uses: `var all = import("./lib.js");`, other },
    };
    // Without it, each file here is a module.
    const scripts = { moduleDetection: ts.ModuleDetectionKind.Legacy };
    for (const [name, texts] of Object.entries(ways))
      expect(foundIn(programOf(name, texts, scripts)), name).toEqual(["lib", "other", "uses"]);
    const apart = `export {}; declare global { var one: number; }`;
    expect(foundIn(programOf("no use", { uses, apart }))).toEqual(["uses"]);
  });

  it("are found through the declaration files of the project too", () => {
    const uses = `import { Vec } from "./lib.js"; export const all = Vec.Eq;`;
    const texts = {
      uses,
      "between.d": `export { all } from "./uses.js";`,
      importer: `import { all } from "./between.js"; export const one = all;`,
      other: `export const other = 1;`,
    };
    expect(foundIn(programOf("between", texts))).toEqual(["between", "importer", "uses"]);
    const env = { uses, "env.d": `declare var made: typeof import("./uses.js").all;` };
    expect(foundIn(programOf("env", env))).toEqual(["env", "lib", "uses"]);
  });

  it("are none where nothing derives", () => {
    const pair = `export interface P { n: number }\nexport const P = { of: (n: number): P => ({ n }) };\n`;
    const unresolved = `import { a } from "./none.js"; export const all = a;`;
    const lib = `import type { Eq } from "typesugar";\n`;
    expect(foundIn(programOf("none", { lib, pair, unresolved }))).toEqual([]);
  });

  it("are those with another value of the name that a derive makes", () => {
    const type = `/** @derive(Eq) */\ninterface P { n: number }\n`;
    const eq = `import type { Eq } from "typesugar";\n`;
    const clashes: Record<string, string> = {
      "in a namespace": `${eq}export namespace Shop {\n${type}export const P = 1;\n}`,
      "member of a class": `${eq}/** @derive(Eq) */\nexport class P { static Eq = 1; }`,
      "namespace that isn't exported": `${eq}/** @derive(Eq) */
export interface P { n: number }
namespace P { export const of = 1; }`,
      "namespace that is exported": `${eq}${type}export namespace P { export const of = 1; }`,
      "member of a namespace": `${eq}${type}namespace P { export const Eq = 1; }`,
    };
    for (const [name, code] of Object.entries(CLASHES)) clashes[name] = `${eq}${type}${code}`;
    const others = {
      values: `export const P = 1; export default P;`,
      "of a type that derives nothing": `${eq}${type}export type Q = 1;\nexport const Q = 1;`,
      // The derive itself says so of a constructor, and makes nothing.
      "beside a union, or a constructor of it": `import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "Round"; r: number } | { kind: "Dot" };
export const [Shape, Round] = [1, 1];`,
      "exported, merged with it": `${eq}/** @derive(Eq) */
export interface P { n: number }
export namespace P { export const of = 1; }`,
      "merged with it": `${eq}${type}interface P { m: number }\nnamespace P { export const of = 1; }`,
    };
    const program = programOf("clashes", { ...clashes, ...others });
    expect(foundIn(program)).toEqual(Object.keys(clashes).sort());
  });

  it("asking doesn't make a variable used, for the program that is made of the same files", () => {
    const uses = `import { Vec } from "./lib.js";
let Pt = 1;
Pt = 2;
export const v: Vec = Vec.Eq;
`;
    const program = programOf("marked", { uses });
    const unusedIn = (p: ts.Program) =>
      ts
        .getPreEmitDiagnostics(p)
        .flatMap(({ code, file, start }) =>
          code === 6133 && file?.text === uses ? [uses.slice(start).split(" ", 1)[0]] : []
        );
    expect(unusedIn(program)).toEqual(["Pt"]);
    expect(foundIn(program)).toEqual(["uses"]);
    const host = ts.createCompilerHost(OPTIONS);
    host.getSourceFile = (file) => program.getSourceFile(file);
    const next = ts.createProgram(program.getRootFileNames(), OPTIONS, host, program);
    expect(unusedIn(next)).toEqual(["Pt"]);
  });
});
