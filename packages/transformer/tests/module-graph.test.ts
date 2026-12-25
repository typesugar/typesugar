/** `module-graph.ts` says what TypeScript's builder does about which files a file can see. */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { afterAll, expect, it } from "vitest";
import { moduleGraphOf } from "../src/module-graph.js";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "module-graph-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const files: Record<string, string> = {
  "leaf.ts": `export interface Leaf { n: number }`,
  "barrel.ts": `export * from "./leaf";`,
  "imports.ts": `import type { Leaf } from "./barrel"; export const leaf: Leaf = { n: 1 };`,
  "dynamic.ts": `export const later = () => import("./leaf"); export type B = typeof import("./barrel");`,
  "adds.ts": `import "./leaf"; declare module "./leaf" { interface Leaf { m?: string } }`,
  "global.ts": `export {}; declare global { interface Window { mine: 1 } }`,
  "script.ts": `declare const everywhere: string;`,
  "refers.ts": `/// <reference path="./script.ts" />\nexport const e = everywhere;`,
  "typed.ts": `/// <reference types="typed" />\nexport const t = 1;`,
  "ambient.d.ts": `declare module "made-up" { export const a: 1 }\ndeclare module "*.css" { const c: string; export default c }`,
  "twice.d.ts": `declare module "twice" { export const a: 1 }`,
  "again.d.ts": `declare module "twice" { export const b: 1 }`,
  "uses.ts": `import { a } from "made-up"; import css from "./x.css"; export const both = [a, css];`,
  "adds-made-up.ts": `import "made-up"; declare module "made-up" { export const more: 1 }`,
  "alone.ts": `export const alone = 1;`,
  "node_modules/@types/typed/index.d.ts": `declare const typed: 1;`,
  "node_modules/pkg/package.json": `{ "name": "pkg", "types": "index.d.ts" }`,
  "node_modules/pkg/index.d.ts": `export * from "./part";`,
  "node_modules/pkg/part.d.ts": `export declare const part: 1;`,
  "package-user.ts": `import { part } from "pkg"; export const p = part;`,
};

function programOf(names: readonly string[], options: ts.CompilerOptions = {}) {
  const all: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts"],
    types: [],
    ...options,
  };
  const host = ts.createIncrementalCompilerHost(all);
  return ts.createSemanticDiagnosticsBuilderProgram(names, all, host);
}

for (const [name, text] of Object.entries(files)) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}
const written = Object.keys(files)
  .filter((name) => name.endsWith(".ts") && !name.startsWith("node_modules"))
  .map((name) => path.join(root, name));

const seen = (names: readonly string[]) =>
  [...new Set(names)].filter((n) => n.startsWith(root)).sort();

it.each([
  ["", {}],
  ["without modules", { module: ts.ModuleKind.None, moduleResolution: undefined }],
])("finds the files that the builder finds %s", (_, options) => {
  // Without the two that every file sees, and with them.
  for (const names of [written.filter((n) => !/twice|again/.test(n)), written]) {
    const builder = programOf(names, options);
    const program = builder.getProgram();
    const graph = moduleGraphOf(program);
    for (const name of names) {
      const file = program.getSourceFile(name)!;
      const found = [...graph.behind(file)].map((f) => f.fileName);
      const expected = seen(builder.getAllDependencies(file));
      expect({ name, files: seen(found) }).toEqual({ name, files: expected });
    }
  }
});

it("tells apart what a file can't see", () => {
  const program = programOf(written.filter((n) => !/twice|again/.test(n))).getProgram();
  const behind = (name: string) =>
    [...moduleGraphOf(program).behind(program.getSourceFile(path.join(root, name))!)]
      .map((f) => path.relative(root, f.fileName))
      .filter((n) => !n.startsWith(".."))
      .sort();
  expect(behind("alone.ts")).toEqual(["alone.ts"]);
  expect(behind("imports.ts")).toEqual(["adds.ts", "barrel.ts", "imports.ts", "leaf.ts"]);
});
