/**
 * TypeScript's library and `@types` are parsed once and shared by every
 * compiler host in the process, so these cover what sharing could break: a
 * file that changes, two sets of compiler options, two projects, and memory in
 * a long-lived process.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { TransformationPipeline } from "../src/pipeline.js";
import { VirtualCompilerHost, SharedDeclarationFiles } from "../src/virtual-host.js";
import "@typesugar/macros";

const root = `${import.meta.dirname}/__shared_declarations__`;
const bundler: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  types: [],
};

function hostFor(files: Record<string, string>, compilerOptions = bundler): VirtualCompilerHost {
  return new VirtualCompilerHost({
    compilerOptions,
    readFile: (f) => files[f] ?? ts.sys.readFile(f),
    fileExists: (f) => files[f] !== undefined || ts.sys.fileExists(f),
  });
}

/** `fieldNames<User>()` in a new pipeline, with `User` declared in `@types/user`. */
function namesOfUser(userDts: string, options = bundler, dir = root): string {
  const main = `${dir}/main.ts`;
  const files: Record<string, string> = {
    [main]:
      `import { fieldNames } from "@typesugar/macros";\n` +
      `import type { User } from "user";\nexport const names = fieldNames<User>();\n`,
    [`${dir}/node_modules/@types/user/index.d.ts`]: userDts,
    // node16 and nodenext find a package's types only through this.
    [`${dir}/node_modules/@types/user/package.json`]: `{ "name": "@types/user", "types": "index.d.ts" }`,
  };
  const pipeline = new TransformationPipeline(options, [main], {
    cacheDir: false,
    readFile: (f) => files[f] ?? ts.sys.readFile(f),
    fileExists: (f) => files[f] !== undefined || ts.sys.fileExists(f),
  });
  const { code } = pipeline.transform(main);
  return /names = (.*);/.exec(code)?.[1] ?? code;
}

describe("a library file is parsed once per process", () => {
  const file = `${root}/node_modules/@types/lib/index.d.ts`;
  const text = "export declare const a: number;";
  const es2022 = ts.ScriptTarget.ES2022;

  it("two hosts get the same SourceFile for the same text", () => {
    const a = hostFor({ [file]: text }).getSourceFile(file, es2022);
    expect(hostFor({ [file]: text }).getSourceFile(file, es2022)).toBe(a);
  });

  it.each([
    "main.ts",
    "user.d.ts",
    "node_modules/pkg/index.d.ts",
    "node_modules/@types/lib/node_modules/pkg/index.d.ts",
  ])("%s, which may use typesugar, is never shared", (name) => {
    const other = `${root}/${name}`;
    const a = hostFor({ [other]: text }).getSourceFile(other, es2022);
    expect(hostFor({ [other]: text }).getSourceFile(other, es2022)).not.toBe(a);
  });

  it("options that change parsing or binding get their own SourceFile", () => {
    const files = { [file]: text };
    const a = hostFor(files).getSourceFile(file, es2022);
    const jsx = hostFor(files, { ...bundler, jsx: ts.JsxEmit.ReactJSX }).getSourceFile(
      file,
      es2022
    );
    const cjs = hostFor(files).getSourceFile(file, {
      languageVersion: es2022,
      impliedNodeFormat: ts.ModuleKind.CommonJS,
    });
    expect(jsx).not.toBe(a);
    expect(cjs).not.toBe(a);
    expect(cjs?.impliedNodeFormat).toBe(ts.ModuleKind.CommonJS);
  });

  it("options that don't share it", () => {
    const files = { [file]: text };
    const a = hostFor(files).getSourceFile(file, es2022);
    const other = hostFor(files, { ...bundler, outDir: "/elsewhere", strict: false });
    expect(other.getSourceFile(file, es2022)).toBe(a);
  });

  it("a host keeps its SourceFile when another host reads a newer text", () => {
    const older = hostFor({ [file]: text });
    const a = older.getSourceFile(file, es2022);
    const b = hostFor({ [file]: text + "\nexport {};" }).getSourceFile(file, es2022);
    expect(b).not.toBe(a);
    expect(older.getSourceFile(file, es2022)).toBe(a);
  });
});

describe("pipelines that share .d.ts files don't see each other's state", () => {
  it("a .d.ts that changed between two pipelines", () => {
    expect(namesOfUser("export interface User { id: number }")).toBe('["id"]');
    expect(namesOfUser("export interface User { id: number; name: string }")).toBe(
      '["id", "name"]'
    );
    expect(namesOfUser("export interface User { id: number }")).toBe('["id"]');
  });

  it("two sets of options, in turn", () => {
    const user = "export interface User { id?: number }";
    const nodeNext: ts.CompilerOptions = {
      ...bundler,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: false,
    };
    const inBoth = () => [namesOfUser(user), namesOfUser(user, nodeNext)];
    expect(inBoth()).toEqual(['["id"]', '["id"]']);
    expect(inBoth()).toEqual(['["id"]', '["id"]']);
  });

  it("two projects that augment the same global interface differently", () => {
    const declare = (field: string) =>
      `export {};\ndeclare global { interface Array<T> { ${field}: T } }\n` +
      `export type User = Pick<number[], "${field}">;`;
    for (const _ of [1, 2]) {
      expect(namesOfUser(declare("inA"), bundler, `${root}/a`)).toBe('["inA"]');
      expect(namesOfUser(declare("inB"), bundler, `${root}/b`)).toBe('["inB"]');
    }
    // B's program has no `inA`: A's augmentation didn't stay on the shared lib file.
    const leak = `export type User = Pick<number[], Extract<keyof number[], "inA" | "inB">>;`;
    expect(namesOfUser(leak, bundler, `${root}/c`)).toBe("[]");
  });
});

describe("memory", () => {
  const parse = (name: string, text: string) =>
    ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);
  const get = (cache: SharedDeclarationFiles, name: string, text: string) =>
    cache.get(name, text, () => parse(name, text));

  it("drops the least recently used files past its size", () => {
    const cache = new SharedDeclarationFiles(100);
    const text = "x".repeat(40);
    const a = get(cache, "a.d.ts", text);
    const b = get(cache, "b.d.ts", text);
    expect(get(cache, "a.d.ts", text)).toBe(a);
    get(cache, "c.d.ts", text);
    expect(cache.size).toBe(80);
    expect(get(cache, "a.d.ts", text)).toBe(a);
    expect(get(cache, "b.d.ts", text)).not.toBe(b);
  });

  it("a changed file replaces its old text instead of adding to it", () => {
    const cache = new SharedDeclarationFiles(1000);
    for (let i = 0; i < 50; i++) get(cache, "a.d.ts", `x${i}`.padEnd(10, "x"));
    expect(cache.size).toBe(10);
  });

  it("a file larger than the whole cache isn't kept", () => {
    const cache = new SharedDeclarationFiles(10);
    get(cache, "a.d.ts", "x".repeat(11));
    expect(cache.size).toBe(0);
  });
});
