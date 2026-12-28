/** A file's answer is kept from program to program, for as long as what it can see is the same. */

import { join } from "node:path";
import { expect, it } from "vitest";
import * as ts from "typescript";
import { filesThatMayAsk } from "../src/deciding-files.js";

const at = (name: string): string => join(__dirname, "deciding-files", name);

/** The programs of one project, one after another: a file whose text is the same is the same object. */
function project() {
  const known = new Map<string, ts.SourceFile>();
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  return (texts: Record<string, string>): string[] => {
    const byPath = new Map(Object.entries(texts).map(([name, text]) => [at(name), text]));
    const program = ts.createProgram([...byPath.keys()], options, {
      ...host,
      directoryExists: () => true,
      fileExists: (path) => byPath.has(path) || host.fileExists(path),
      getSourceFile: (path, target) => {
        const text = byPath.get(path) ?? host.readFile(path);
        if (known.get(path)?.text !== text && text !== undefined) {
          known.set(path, ts.createSourceFile(path, text, target, true));
        }
        return text === undefined ? undefined : known.get(path);
      },
    });
    const mayAsk = filesThatMayAsk(program);
    return Object.keys(texts).filter((name) => mayAsk(program.getSourceFile(at(name))!));
  };
}

const PLAIN = "export function list<G, N>(g: G, ...nodes: N[]): N[] { return nodes; }";
const DECIDING = `import { implicit } from "@typesugar/macros";
/** @typeclass */ export interface GraphLike<G, N> { nodes(g: G): N[] }
export function list<G, N>(g: G, GL: GraphLike<G, N> = implicit()): N[] { return GL.nodes(g); }`;
const FILES = {
  "ops.ts": `import { list } from "./list.js"; export const ops = { list };`,
  "main.ts": `import { ops } from "./ops.js"; export const all = ops.list(1);`,
  "other.ts": "export const other = 1;",
};

it("a function that gets an instance parameter, or loses it, two imports away", () => {
  const next = project();
  expect(next({ ...FILES, "list.ts": PLAIN })).toEqual([]);
  expect(next({ ...FILES, "list.ts": DECIDING })).toEqual(["ops.ts", "main.ts", "list.ts"]);
  expect(next({ ...FILES, "list.ts": PLAIN })).toEqual([]);
});

it("a file that starts to import one", () => {
  const next = project();
  const files = { ...FILES, "list.ts": DECIDING };
  expect(next(files)).not.toContain("other.ts");
  expect(next({ ...files, "other.ts": `export * from "./ops.js";` })).toContain("other.ts");
});

it("a type that starts to be typesugar's, in a file that the function's file imports", () => {
  const next = project();
  const own = `import type { Given } from "./given.js";
/** @typeclass */ export interface GraphLike<G, N> { nodes(g: G): N[] }
export declare function list<G, N>(g: G, GL?: Given<GraphLike<G, N>>): N[];`;
  const files = { "list.ts": own, "main.ts": `import { list } from "./list.js"; list(1);` };
  expect(next({ ...files, "given.ts": "export type Given<T> = T;" })).toEqual([]);
  const given = `export type { Implicit as Given } from "@typesugar/macros";`;
  expect(next({ ...files, "given.ts": given })).toEqual(["list.ts", "main.ts"]);
});

it("a file that isn't there while something behind its imports changes", () => {
  const next = project();
  const given = (type: string) => ({
    "given.ts": type,
    "mid.ts": `export type { Given } from "./given.js";`,
  });
  const list = `import type { Given } from "./mid.js";
/** @typeclass */ export interface GraphLike<G, N> { nodes(g: G): N[] }
export declare function list<G, N>(g: G, GL?: Given<GraphLike<G, N>>): N[];`;
  const typesugars = given(`export type { Implicit as Given } from "@typesugar/macros";`);
  expect(next({ ...given("export type Given<T> = T;"), "list.ts": list })).toEqual([]);
  expect(next(typesugars)).toEqual([]);
  expect(next({ ...typesugars, "list.ts": list })).toEqual(["list.ts"]);
});

it("a global that comes, and one that goes", () => {
  const next = project();
  const files = { ...FILES, "list.ts": DECIDING };
  const global = `import type { list } from "./list.js"; declare global { var listOf: typeof list }`;
  expect(next(files)).not.toContain("other.ts");
  expect(next({ ...files, "global.ts": global })).toContain("other.ts");
  expect(next(files)).not.toContain("other.ts");
});

it("a package's global name for scripts", () => {
  const umd = `/** @typeclass */ export interface GraphLike<G, N> { nodes(g: G): N[] }
export declare function list<G, N>(g: G, GL?: import("@typesugar/macros").Implicit<GraphLike<G, N>>): N[];
export as namespace GL;`;
  expect(project()({ "umd.d.ts": umd, "other.ts": "export const other = 1;" })).toContain(
    "other.ts"
  );
});
