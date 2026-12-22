/**
 * PEP-060 D2: an `@opaque` type's method sugar is found from the VALUE'S
 * TYPE, resolved through the checker to the declaration that made it opaque.
 *
 * - Two modules that each declare an `@opaque Option` never collide: each
 *   value gets its own type's companions.
 * - A type alias or renamed import of an opaque type still rewrites.
 * - The order files are transformed in doesn't matter (a consumer
 *   transformed before the defining file still rewrites).
 * - A consumer that never imports the type name (it gets the value from a
 *   function's return) still rewrites.
 *
 * Drives the real `transformCode` pipeline over a real on-disk project, then
 * transpiles and EXECUTES every output: an un-rewritten `.map()` on a plain
 * number throws, and each module's companion marks its result, so the values
 * show which rewrite ran.
 */

import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import "@typesugar/macros";
import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** An `@opaque Option` module whose `map` companion tags its result with `tag`. */
function optionModule(tag: string): string {
  return `import "typesugar";

/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  getOrElse(d: () => A): A;
}
export function Some<A>(value: A): Option<A> {
  return value as unknown as Option<A>;
}
export const None: Option<never> = null as unknown as Option<never>;
export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  return (o == null ? null : "${tag}:" + String(f(o as unknown as A))) as unknown as Option<B>;
}
export function getOrElse<A>(o: Option<A>, d: () => A): A {
  return o == null ? d() : (o as unknown as A);
}
`;
}

const FILES: Record<string, string> = {
  "src/a/opt.ts": optionModule("a"),
  "src/b/opt.ts": optionModule("b"),
  // Both Options in one file, one through a renamed import + local alias.
  "src/use.ts": `import { Some as SomeA, type Option as OptA } from "./a/opt.js";
import { Some, None, type Option } from "./b/opt.js";
type MyOpt<T> = OptA<T>;
const x: MyOpt<number> = SomeA(1);
const y: Option<number> = Some(1);
const z: Option<number> = None;
export const ra = x.map((n) => n + 1).getOrElse(() => -1);
export const rb = y.map((n) => n + 1).getOrElse(() => -1);
export const rz = z.map((n) => n + 1).getOrElse(() => -1);
`,
  "src/mk.ts": `import { Some, type Option } from "./b/opt.js";
export const mk = (n: number): Option<number> => Some(n);
`,
  // Never names the type, nor imports its module.
  "src/use2.ts": `import { mk } from "./mk.js";
export const r2 = mk(4).map((x) => x * 10).getOrElse(() => -1);
`,
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProgram(): { dir: string; program: ts.Program } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "type-rewrite-identity-")));
  dirs.push(dir);
  // `import "typesugar"` activates the @opaque tag in the defining files.
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const roots: string[] = [];
  for (const [rel, content] of Object.entries(FILES)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    roots.push(p);
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const orig = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, lang, onErr, shouldCreate) => {
    const sf = orig(fn, lang, onErr, shouldCreate);
    // Full JSDoc parsing for the project's own files (the @opaque tag).
    if (sf && roots.includes(fn)) return ts.createSourceFile(fn, sf.text, lang, true);
    return sf;
  };
  return { dir, program: ts.createProgram(roots, options, host) };
}

/** Transform the project's files in `order` (one program); outputs keyed by relative path. */
function transformInOrder(order: string[]): Record<string, string> {
  const { dir, program } = makeProgram();
  const out: Record<string, string> = {};
  for (const rel of order) {
    const fileName = path.join(dir, rel);
    const result = transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(errors, `${rel}: ${errors.map((e) => e.message).join("; ")}`).toEqual([]);
    out[rel] = result.code;
  }
  return out;
}

/** Transpile every output to CommonJS and run `entry`, resolving relative imports among them. */
function run(outputs: Record<string, string>, entry: string): Record<string, unknown> {
  const cache = new Map<string, Record<string, unknown>>();
  const load = (rel: string): Record<string, unknown> => {
    const cached = cache.get(rel);
    if (cached) return cached;
    const code = outputs[rel];
    if (code === undefined) throw new Error(`no output for ${rel}`);
    const exports: Record<string, unknown> = {};
    cache.set(rel, exports);
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const req = (spec: string): unknown => {
      if (spec === "typesugar") return {};
      if (!spec.startsWith(".")) throw new Error(`unexpected runtime import of '${spec}'`);
      const target = path.posix.join(path.posix.dirname(rel), spec).replace(/\.js$/, ".ts");
      return load(target);
    };
    new Function("exports", "require", js)(exports, req);
    return exports;
  };
  return load(entry);
}

const DEFINING = ["src/a/opt.ts", "src/b/opt.ts", "src/mk.ts"];
const CONSUMERS = ["src/use.ts", "src/use2.ts"];

describe("@opaque rewrites are found by declaration identity (PEP-060 D2)", () => {
  const orders: Array<[string, string[]]> = [
    ["defining files first", [...DEFINING, ...CONSUMERS]],
    ["consumers first", [...CONSUMERS, ...DEFINING]],
    ["interleaved", ["src/use2.ts", "src/b/opt.ts", "src/use.ts", "src/mk.ts", "src/a/opt.ts"]],
  ];

  for (const [label, order] of orders) {
    it(`two same-named @opaque Options each get their own companions (${label})`, () => {
      const outputs = transformInOrder(order);
      const use = run(outputs, "src/use.ts");
      // `x` is a's Option (through a renamed import and a local alias): a's map.
      expect(use.ra).toBe("a:2");
      // `y` is b's Option: b's map.
      expect(use.rb).toBe("b:2");
      // None erased to null; getOrElse runs b's default.
      expect(use.rz).toBe(-1);
    });

    it(`a consumer that never names the type still rewrites (${label})`, () => {
      const outputs = transformInOrder(order);
      expect(run(outputs, "src/use2.ts").r2).toBe("b:40");
      // The companions come from the module that declares the type.
      expect(outputs["src/use2.ts"]).toMatch(/from "\.\/b\/opt\.js"/);
    });
  }

  it("transform order does not change any output", () => {
    const first = transformInOrder([...DEFINING, ...CONSUMERS]);
    const second = transformInOrder([...CONSUMERS, ...DEFINING].reverse());
    for (const rel of Object.keys(FILES)) {
      // Temp directories differ; outputs carry no absolute paths.
      expect(second[rel], rel).toBe(first[rel]);
    }
  });
});
