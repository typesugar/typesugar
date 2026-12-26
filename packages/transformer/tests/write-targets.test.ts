/**
 * Writes through an erased accessor in TypeScript's own emit (PEP-060 item 3
 * W2): the target has a node around it that says what was erased, or a cast of
 * the user's, and the CommonJS and private-field transforms look for a bare
 * name or field there. Each case runs the emitted JavaScript. The watch case reuses the
 * SourceFile of an unchanged file, as a rebuild does.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import typesugar from "../src/index.js";
import { TransformationPipeline, transpileExpanded } from "../src/pipeline.js";

const repoRoot = path.resolve(__dirname, "..", "..", "..");
let dir: string;
const at = (name: string) => path.join(dir, name);

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-writes-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), at("node_modules"), "dir");
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const BOX = `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
`;

/** A program of `files`, reusing `cache`'s SourceFiles for unchanged text. */
function programOf(
  files: Record<string, string>,
  options: ts.CompilerOptions,
  cache = new Map<string, ts.SourceFile | undefined>()
): ts.Program {
  const all = { "box.ts": BOX, ...files };
  for (const [name, text] of Object.entries(all)) fs.writeFileSync(at(name), text);
  const compilerOptions: ts.CompilerOptions = {
    strict: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    types: [],
    ...options,
  };
  const host = ts.createCompilerHost(compilerOptions, true);
  const parse = host.getSourceFile;
  host.getSourceFile = (name, ...rest) => {
    const key = `${name}\n${host.readFile(name)}`;
    if (!cache.has(key)) cache.set(key, parse.call(host, name, ...rest));
    return cache.get(key);
  };
  return ts.createProgram(Object.keys(all).map(at), compilerOptions, host);
}

/** The JavaScript of `program`, emitted as ts-patch does. */
function emit(program: ts.Program): Record<string, string> {
  const out: Record<string, string> = {};
  program.emit(undefined, (f, text) => (out[path.basename(f)] = text), undefined, false, {
    before: [typesugar(program)],
  });
  return out;
}

/** The exports of `main`, a CommonJS module, with the modules of `out` to require. */
function load(out: Record<string, string>, main: string): Record<string, unknown> {
  const exports: Record<string, unknown> = {};
  const require = (id: string) => (id.startsWith("./") ? load(out, path.basename(id)) : {});
  new Function("exports", "require", out[main])(exports, require);
  return exports;
}

describe("a write through an erased accessor", () => {
  it.each([
    ["++", "q.value++;", 2],
    ["prefix --", "--q.value;", 0],
    ["=", "q.value = 5;", 5],
    ["+=", "q.value += 5;", 6],
    ["an array pattern", "[q.value] = [7];", 7],
    ["an object pattern", "({ a: q.value } = { a: 8 });", 8],
    ["a nested pattern with a default", "({ a: [q.value = 9] } = { a: [] });", 9],
    ["a written !", "q.value! += 2;", 3],
    ["a written cast", "(q.value as number)++;", 2],
    [
      "a write in a sum of 1,500 terms",
      `const a = 1; q.value = ${Array(1500).fill("a").join(" + ")};`,
      1500,
    ],
  ])("updates a CommonJS export: %s", (_name, write, expected) => {
    const out = emit(
      programOf(
        {
          "main.ts": `import { Box } from "./box.js";
let q: Box<number> = Box(1);
export { q, q as again };
export function write(): void { ${write} }`,
        },
        {}
      )
    );
    const main = load(out, "main.js") as { q: number; again: number; write(): void };
    expect(main.q).toBe(1);
    main.write();
    expect([main.q, main.again], out["main.js"]).toEqual([expected, expected]);
  });

  it.each([ts.ScriptTarget.ES2015, ts.ScriptTarget.ES2021])(
    "writes a private field at target %s",
    (target) => {
      const out = emit(
        programOf(
          {
            "main.ts": `import { Box } from "./box.js";
class P {
  #a = Box(1);
  #b = Box(2);
  run(): number[] {
    this.#a.value++;
    ++this.#b.value;
    const before = [this.#a.value, this.#b.value];
    [this.#a.value, this.#b.value] = [8, 9];
    (this.#b.value as number) *= 2;
    return [...before, this.#a.value, this.#b.value];
  }
}
export const r = new P().run();`,
          },
          { target, lib: ["lib.es2022.d.ts"] }
        )
      );
      expect(load(out, "main.js").r, out["main.js"]).toEqual([2, 3, 8, 18]);
    }
  );

  // TypeScript turns this one into an assignment. It leaves the target of a
  // plain `for…of` alone, even for `for (q of xs)` as written.
  it("updates a CommonJS export from for await", async () => {
    const out = emit(
      programOf(
        {
          "main.ts": `import { Box } from "./box.js";
export let q: Box<number> = Box(1);
export async function write(): Promise<void> { for await (q.value of [4, 5]); }`,
        },
        { target: ts.ScriptTarget.ES2017, lib: ["lib.es2022.d.ts"] }
      )
    );
    const main = load(out, "main.js") as { q: number; write(): Promise<void> };
    await main.write();
    expect(main.q, out["main.js"]).toBe(5);
  });

  // The loader, `typesugar run` and the bundler plugins print first and
  // transpile that text.
  it.each([
    ["ES2022", { target: ts.ScriptTarget.ES2022 }],
    ["ES2021", { target: ts.ScriptTarget.ES2021 }],
  ])("transpiles the printed expansion: %s", (_name, options) => {
    const main = `import { Box } from "./box.js";
let q = Box(1);
export { q };
class P { #a = Box(1); inc() { return ++(this.#a.value as number); } }
export const r = () => { (q.value as number)++; return new P().inc(); };`;
    const program = programOf({ "main.ts": main }, {});
    const pipeline = new TransformationPipeline(
      program.getCompilerOptions(),
      [at("main.ts"), at("box.ts")],
      {}
    );
    const out: Record<string, string> = {};
    for (const name of ["main", "box"]) {
      const { code } = pipeline.transform(at(`${name}.ts`));
      if (name === "main") expect(code).toContain("(q as number)++");
      out[`${name}.js`] = transpileExpanded(code, at(`${name}.ts`), options, {
        module: ts.ModuleKind.CommonJS,
      }).outputText;
    }
    const exports = load(out, "main.js") as { q: number; r(): number };
    expect(exports.r(), out["main.js"]).toBe(2);
    expect(exports.q).toBe(2);
  });
});

describe("a function that a macro's call gives", () => {
  // `exports.make = …` gives a function no name, so TypeScript sets a variable first.
  it.each([
    ["wrap of a function", `wrap<Newtype<() => number, "F">>(() => 1)`],
    ["unwrap of a class", "unwrap(class {})"],
    ["newtypeCtor", "newtypeCtor<Id>()"],
    ["Some", "Some(function () { return 1; })"],
  ])("has the name of its variable in CommonJS: %s", (_name, value) => {
    const main = `import { Some } from "@typesugar/fp";
import { type Newtype, newtypeCtor, unwrap, wrap } from "@typesugar/type-system";
type Id = Newtype<number, "Id">;
export const make = ${value};
export const other: [typeof make] = [make];`;
    const out = emit(
      programOf(
        { "main.ts": main },
        { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Bundler }
      )
    );
    const { make, other } = load(out, "main.js") as { make: () => unknown; other: unknown[] };
    expect([typeof make, make.name, other[0] === make], out["main.js"]).toEqual([
      "function",
      "make",
      true,
    ]);
  });
});

describe("a rebuild that reuses a SourceFile", () => {
  it("gives what a clean build does when an extension replaces a method", () => {
    const use = `import "typesugar";
import { Box } from "./box.js";
import { type P } from "./dep.js";
import /** @extension */ { dbl } from "./dep.js";
export const f = (b: Box<P> | null) => b?.value.dbl();
void dbl;`;
    const dbl = `export function dbl(x: P | undefined): string { return x ? "n" + x.n : "none"; }`;
    const before = {
      "use.ts": use,
      "dep.ts": `export interface P { n: number; dbl(): string }\n${dbl}`,
    };
    const after = { "use.ts": use, "dep.ts": `export interface P { n: number }\n${dbl}` };
    const cache = new Map<string, ts.SourceFile | undefined>();
    emit(programOf(before, {}, cache));
    const rebuilt = emit(programOf(after, {}, cache))["use.js"];
    expect(rebuilt).toBe(emit(programOf(after, {}))["use.js"]);
    expect(rebuilt).toMatch(/b == null \? undefined : /);
  });
});
