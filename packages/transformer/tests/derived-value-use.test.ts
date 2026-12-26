/**
 * Which files count as using a value that a derive makes. `check` takes all the errors of such a
 * file from its expansion, and those of any other from the source (derived-values-check.test.ts).
 */

import { describe, it, expect } from "vitest";
import * as path from "node:path";
import * as ts from "typescript";
import { filterDiagnostics } from "@typesugar/core";
import { registerAllDiagnosticSuppressionRules } from "@typesugar/macros";
import { loadMacroPackages } from "../src/macro-loader.js";
import { expandedCheckRegions } from "../src/strict-check.js";
import { cliProjects } from "./cli-project.js";

const LIB = `import type { Eq } from "typesugar";
import type { Destructure } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { v: number }
/** @derive(Destructure) */
export interface Pt { x: number }
/** @derive(Eq) */
export class Box { size = 1 }
export namespace Shop {
  /** @derive(Eq) */
  export class Item { n = 1 }
}
export { Shop as Store };
export const shop = Shop;
export const of = Pt;
export let last = 1;
`;

/** Code that uses one, by what it uses. */
const USES = {
  companion: `import { Vec } from "./lib.js"; export const all = Vec.Eq;`,
  "companion of a class": `import { Box } from "./lib.js"; export const all = [Box];`,
  constructor: `import { Pt } from "./lib.js"; export const all = [1].map(Pt);`,
  shorthand: `import { Pt } from "./lib.js"; export const all = { Pt };`,
  namespace: `import { Store } from "./lib.js"; export const all = { ...Store };`,
  "member of another name": `import { shop } from "./lib.js"; export const all = shop.Item;`,
  "constant with no type yet": `import { of } from "./lib.js"; export const all = of;`,
  module: `import * as lib from "./lib.js"; export const all = lib;`,
  "module, when it runs": `export const all = import("./lib.js");`,
  "typeof import": `export type All = typeof import("./lib.js");`,
  typeof: `import { Vec } from "./lib.js"; export type All = typeof Vec;`,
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
  "exported again": `export { Vec, Pt, Shop } from "./lib.js"; export * from "./lib.js";`,
  "types that derive": `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Own { n: number }
/** @derive(Eq) */
export class Two { n = 1 }
export namespace Shop {
  /** @derive(Eq) */
  export interface Item { n: number }
}`,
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

describe("the files that use a value which a derive makes", () => {
  const project = cliProjects();

  /** The program of LIB and `texts`, which are named without their `.ts`. */
  function programOf(name: string, texts: Record<string, string>, options: ts.CompilerOptions) {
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

  /** The files of `program` that take their errors from the expansion, sorted. */
  function wholeFilesOf(program: ts.Program): string[] {
    registerAllDiagnosticSuppressionRules();
    const suppressed: Array<{ diagnostic: ts.Diagnostic; rule: string }> = [];
    const reported = filterDiagnostics(
      ts.getPreEmitDiagnostics(program),
      program.getTypeChecker(),
      (file) => program.getSourceFile(file),
      { program },
      (diagnostic, rule) => suppressed.push({ diagnostic, rule })
    );
    const { whole } = expandedCheckRegions(suppressed, reported, program);
    return [...whole].map((file) => path.basename(file, ".ts")).sort();
  }

  it("are those whose code names one", () => {
    const texts: Record<string, string> = {};
    for (const [name, code] of Object.entries({ ...USES, ...OTHERS }))
      texts[name] = `${code}\nexport const wrong: number = "text";\n`;
    expect(wholeFilesOf(programOf("named", texts, {}))).toEqual(
      ["lib", ...Object.keys(USES)].sort()
    );
  });

  it("are those that import or export one again, though a rule hides the only error of that", () => {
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
      type: `import type { Vec } from "./lib.js"; export const all: Vec = { v: 1 };`,
    };
    const program = programOf("imported", texts, { verbatimModuleSyntax: true });
    expect(wholeFilesOf(program)).toEqual(["exported again", "lib", "use"]);
  });

  it("asking doesn't make a variable used, for the program that is made of the same files", () => {
    const uses = `import { Vec } from "./lib.js";
let written = 1;
written = 2;
export const v: Vec = Vec.Eq;
`;
    const program = programOf("marked", { uses }, {});
    const unusedIn = (p: ts.Program) =>
      ts
        .getPreEmitDiagnostics(p)
        .flatMap(({ code, file, start }) =>
          code === 6133 && file?.text === uses ? [uses.slice(start).split(" ", 1)[0]] : []
        );
    expect(unusedIn(program)).toEqual(["written"]);
    expect(wholeFilesOf(program)).toEqual(["lib", "uses"]);
    const host = ts.createCompilerHost(OPTIONS);
    host.getSourceFile = (file) => program.getSourceFile(file);
    const next = ts.createProgram(program.getRootFileNames(), OPTIONS, host, program);
    expect(unusedIn(next)).toEqual(["written"]);
  });
});
