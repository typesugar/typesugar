import * as path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  packageEntriesOf,
  packageFolderOf,
  packageVersionOfSourceFile,
  registerProgramHost,
} from "../src/index.js";

/** The program of a file in `graph/dist/esm`, with what the package.json files there say. */
function graphWith(exports: unknown, nested?: string): { program: ts.Program; sf: ts.SourceFile } {
  const root = path.resolve("/node_modules/graph");
  const file = `${root}/dist/esm/index.d.ts`;
  const files = new Map([
    [file, "export {};"],
    [`${root}/package.json`, JSON.stringify({ name: "graph", version: "1.2.0", exports })],
    ...(nested ? [[`${root}/dist/esm/package.json`, nested] as const] : []),
  ]);
  const options: ts.CompilerOptions = { noLib: true, types: [] };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => files.has(name),
    readFile: (name) => files.get(name),
    getSourceFile: (name, version) => {
      const text = files.get(name);
      return text === undefined ? undefined : ts.createSourceFile(name, text, version);
    },
  };
  const program = ts.createProgram([file], options, host);
  registerProgramHost(program, host);
  return { program, sf: program.getSourceFile(file)! };
}

describe("what a package can be imported by", () => {
  it.each<[string, unknown, string[]]>([
    ["paths", { ".": "./a.js", "./links": { import: "./b.js" } }, ["graph", "graph/links"]],
    ["a pattern and package.json", { "./*": "./*", "./package.json": "./package.json" }, []],
    ["a file", "./a.js", ["graph"]],
    ["only conditions", { types: "./a.d.ts", default: "./a.js" }, ["graph"]],
    ["nothing", undefined, []],
  ])("%s", (_, exports, entries) => {
    const { program, sf } = graphWith(exports);
    expect(packageEntriesOf(program, sf)).toEqual(entries);
  });

  it.each(['{ "type": "module" }', "{"])("beside a package.json that names none: %s", (nested) => {
    const { program, sf } = graphWith("./a.js", nested);
    expect(packageEntriesOf(program, sf)).toEqual(["graph"]);
    expect(packageVersionOfSourceFile(program, sf)).toBe("1.2.0");
    expect(packageFolderOf(program, sf)).toBe(path.resolve("/node_modules/graph"));
  });
});
