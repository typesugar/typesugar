/**
 * Writes through an erased accessor in TypeScript's own emit (PEP-060 item 3
 * W2): the expansion asserts the target (`(q as unknown as number)++`), and
 * the CommonJS and private-field transforms look for a bare name or field
 * there. Each case runs the emitted JavaScript. The watch case reuses the
 * SourceFile of an unchanged file, as a rebuild does.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import typesugar, { macroTransformerFactory } from "../src/index.js";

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
    return [...before, this.#a.value, this.#b.value];
  }
}
export const r = new P().run();`,
          },
          { target, lib: ["lib.es2022.d.ts"] }
        )
      );
      expect(load(out, "main.js").r, out["main.js"]).toEqual([2, 3, 8, 9]);
    }
  );

  it("keeps the assertion in the printed expansion", () => {
    const program = programOf(
      { "main.ts": `import { Box } from "./box.js";\nexport let q = Box(1);\nq.value++;` },
      {}
    );
    const { transformed } = ts.transform(program.getSourceFile(at("main.ts"))!, [
      macroTransformerFactory(program),
    ]);
    expect(ts.createPrinter().printFile(transformed[0])).toContain("(q as unknown as number)++");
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
    expect(rebuilt).toMatch(/\(b \?\? undefined\)/);
  });
});
