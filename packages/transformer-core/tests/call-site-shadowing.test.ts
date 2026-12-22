/**
 * A reference the transformer emits must mean, at the call it is emitted in,
 * the declaration it was resolved to: a parameter or local of the same name
 * at the call site must not capture it (PR #119 review).
 *
 * - An `= implicit()` fill-in names the instance it found. When that name is
 *   shadowed at the call, the fill-in is a protected alias of the instance
 *   (an aliased import for an imported one, a module-level alias const for a
 *   same-file one), on both the specialized and the dictionary-passing path.
 * - `registerExtension` / `registerExtensions` are typesugar's macros only
 *   when the callee resolves to typesugar's export: another library's
 *   function of that name is called as written.
 * - `extend(x).m()` falling back to an `@extension` function checks the
 *   extension's binding at the ORIGINAL call, and when a local shadows it
 *   there, calls the real extension through an alias.
 *
 * Drives the real `transformCode` pipeline over an on-disk project, then
 * transpiles and EXECUTES the outputs.
 */

import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Transformed {
  code: Record<string, string>;
  errors: string[];
  warnings: string[];
}

/** Transform every file of an on-disk project (one program). */
function transformProject(files: Record<string, string>): Transformed {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "call-site-shadowing-")));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const roots: string[] = [];
  for (const [rel, content] of Object.entries(files)) {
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
    experimentalDecorators: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const orig = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, lang, onErr, shouldCreate) => {
    const sf = orig(fn, lang, onErr, shouldCreate);
    if (sf && roots.includes(fn)) return ts.createSourceFile(fn, sf.text, lang, true);
    return sf;
  };
  const program = ts.createProgram(roots, options, host);
  const out: Transformed = { code: {}, errors: [], warnings: [] };
  for (const rel of Object.keys(files)) {
    const fileName = path.join(dir, rel);
    const result = transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
    for (const d of result.diagnostics) {
      (d.severity === "error" ? out.errors : out.warnings).push(`${rel}: ${d.message}`);
    }
    out.code[rel] = result.code;
  }
  return out;
}

/** Transpile the outputs to CommonJS and load `entry`, resolving relative imports among them. */
function run(outputs: Record<string, string>, entry: string): Record<string, any> {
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
      // typesugar's runtime stubs: nothing a correct expansion still calls.
      if (spec === "typesugar") return {};
      if (!spec.startsWith(".")) throw new Error(`unexpected runtime import of '${spec}'`);
      const target = path.posix.join(path.posix.dirname(rel), spec).replace(/\.js$/, "");
      return load(`${target}.ts`);
    };
    new Function("exports", "require", js)(exports, req);
    return exports;
  };
  return load(entry);
}

function transformAndRun(files: Record<string, string>, entry = "main.ts") {
  const t = transformProject(files);
  expect(t.errors, t.errors.join("\n")).toEqual([]);
  return { ...t, mod: run(t.code, entry) };
}

// ---------------------------------------------------------------------------
// 1. `= implicit()` fill-ins are hygienic
// ---------------------------------------------------------------------------

const SHOW = [
  `/** @typeclass */`,
  `export interface Show<A> { show(value: A): string; }`,
  `export function show<A>(value: A, S: Show<A> = implicit()): string { return S.show(value); }`,
];

const SAME_FILE_INSTANCE = [
  `import { implicit } from "typesugar";`,
  ...SHOW,
  `/** @impl Show<number> */`,
  `const showNumber: Show<number> = { show: (n) => "num:" + n };`,
];

const CROSS_FILE = {
  "inst.ts": [
    `import { implicit } from "typesugar";`,
    ...SHOW,
    `/** @impl Show<number> */`,
    `export const showNumber: Show<number> = { show: (n) => "num:" + n };`,
  ].join("\n"),
};
const CROSS_FILE_HEAD = [
  `import { show, showNumber, type Show } from "./inst";`,
  `export const touch = showNumber;`,
];

// Each body runs inside the shadowing scope; `NS` marks the dictionary-passing
// (not specialized) variant.
const NS = `// @no-specialize\n`;

describe("implicit() fill-in shadowed at the call site", () => {
  for (const [label, marker] of [
    ["specialized", ""],
    ["dictionary passing", NS],
  ] as const) {
    describe(label, () => {
      it("same-file instance, parameter of the same name", () => {
        const { mod, code } = transformAndRun({
          "main.ts": [
            ...SAME_FILE_INSTANCE,
            `export function g(showNumber: string) {`,
            `  ${marker}return show(7) + showNumber;`,
            `}`,
          ].join("\n"),
        });
        expect(mod.g("x"), code["main.ts"]).toBe("num:7x");
      });

      it("same-file instance, local Show<number> of the same name", () => {
        const { mod, code } = transformAndRun({
          "main.ts": [
            ...SAME_FILE_INSTANCE,
            `export function f() {`,
            `  const showNumber: Show<number> = { show: (n) => "LOCAL:" + n };`,
            `  ${marker}return show(7) + showNumber.show(1);`,
            `}`,
          ].join("\n"),
        });
        expect(mod.f(), code["main.ts"]).toBe("num:7LOCAL:1");
      });

      it("imported instance, parameter of the same name", () => {
        const { mod, code } = transformAndRun({
          ...CROSS_FILE,
          "main.ts": [
            ...CROSS_FILE_HEAD,
            `export function g(showNumber: string) {`,
            `  ${marker}return show(7) + showNumber;`,
            `}`,
          ].join("\n"),
        });
        expect(mod.g("x"), code["main.ts"]).toBe("num:7x");
      });

      it("imported instance, local Show<number> of the same name", () => {
        const { mod, code } = transformAndRun({
          ...CROSS_FILE,
          "main.ts": [
            ...CROSS_FILE_HEAD,
            `export function f() {`,
            `  const showNumber: Show<number> = { show: (n) => "LOCAL:" + n };`,
            `  ${marker}return show(7) + showNumber.show(1);`,
            `}`,
          ].join("\n"),
        });
        expect(mod.f(), code["main.ts"]).toBe("num:7LOCAL:1");
      });
    });
  }

  it("summon<Show<number>>() and extend(n).show() under the same shadow", () => {
    const { mod, code } = transformAndRun({
      "main.ts": [
        `import { implicit, summon, extend } from "typesugar";`,
        ...SHOW,
        `/** @impl Show<number> */`,
        `const showNumber: Show<number> = { show: (n) => "num:" + n };`,
        `export function s(showNumber: string) {`,
        `  return summon<Show<number>>().show(1) + showNumber;`,
        `}`,
        `export function e(showNumber: string) {`,
        `  return extend(2).show() + showNumber;`,
        `}`,
      ].join("\n"),
    });
    expect(mod.s("x"), code["main.ts"]).toBe("num:1x");
    expect(mod.e("x"), code["main.ts"]).toBe("num:2x");
  });

  it("an unshadowed fill-in still names the instance itself", () => {
    const { mod, code } = transformAndRun({
      "main.ts": [
        ...SAME_FILE_INSTANCE,
        `export function h() {`,
        `  ${NS}return show(7);`,
        `}`,
      ].join("\n"),
    });
    expect(mod.h()).toBe("num:7");
    expect(code["main.ts"]).toContain("show(7, showNumber)");
    expect(code["main.ts"]).not.toMatch(/__showNumber_ts\d+__/);
  });
});

// ---------------------------------------------------------------------------
// 2. registerExtension(s) only when it is typesugar's
// ---------------------------------------------------------------------------

describe("registerExtension(s) from another library", () => {
  const PLUGIN_HOST = {
    "plugin-host.ts": [
      `export const registered: string[] = [];`,
      `export function registerExtension(id: string, activate: (arg: any) => unknown): void {`,
      `  registered.push(id + "=" + activate("ok"));`,
      `}`,
      `export function registerExtensions(id: string, all: Record<string, Function>): void {`,
      `  registered.push(id + ":" + Object.keys(all).join(","));`,
      `}`,
    ].join("\n"),
  };

  it("is called as written, and makes no extension method", () => {
    const { mod, code } = transformAndRun({
      ...PLUGIN_HOST,
      "main.ts": [
        `import { registerExtension, registerExtensions, registered } from "./plugin-host";`,
        `function shout(s: string) { return s.toUpperCase(); }`,
        `const Ops = { twice: (s: string) => s + s };`,
        `registerExtension("my.ext", shout);`,
        `registerExtensions("my.ops", Ops);`,
        `export const log = registered;`,
        `export function tryShout() {`,
        `  // @ts-expect-error not a string method`,
        `  try { return "hi".shout(); } catch { return "no shout"; }`,
        `}`,
        `export function tryTwice() {`,
        `  // @ts-expect-error not a string method`,
        `  try { return "hi".twice(); } catch { return "no twice"; }`,
        `}`,
      ].join("\n"),
    });
    expect(mod.log, code["main.ts"]).toEqual(["my.ext=OK", "my.ops:twice"]);
    expect(mod.tryShout(), code["main.ts"]).toBe("no shout");
    expect(mod.tryTwice(), code["main.ts"]).toBe("no twice");
  });

  it("typesugar's own, imported under another name, still works", () => {
    const { mod, code } = transformAndRun({
      "main.ts": [
        `import { registerExtension as reg, registerExtensions as regAll } from "typesugar";`,
        `function shout(s: string) { return s.toUpperCase() + "!"; }`,
        `const Ops = { twice: (s: string) => s + s };`,
        `reg("string", shout);`,
        `regAll("string", Ops);`,
        `// @ts-expect-error extension method`,
        `export const a = "hi".shout();`,
        `// @ts-expect-error extension method`,
        `export const b = "hi".twice();`,
      ].join("\n"),
    });
    expect(mod.a, code["main.ts"]).toBe("HI!");
    expect(mod.b, code["main.ts"]).toBe("hihi");
  });
});

// ---------------------------------------------------------------------------
// 3. extend() falling back to an @extension, shadowed at the call
// ---------------------------------------------------------------------------

describe("extend(x).m() when a local shadows the extension", () => {
  it("same-file @extension: calls the extension, not the local", () => {
    const { mod, code } = transformAndRun({
      "main.ts": [
        `import { extend } from "typesugar";`,
        `/** @extension */`,
        `export function clamp(n: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, n)); }`,
        `export function f(clamp: number) { return extend(150).clamp(0, clamp); }`,
        `export const top = extend(150).clamp(0, 100);`,
      ].join("\n"),
    });
    expect(mod.f(120), code["main.ts"]).toBe(120);
    expect(mod.top).toBe(100);
  });

  it("imported extension function: calls the import, not the local", () => {
    const { mod, code } = transformAndRun({
      "ext.ts": `export function clamp(n: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, n)); }`,
      "main.ts": [
        `import { extend } from "typesugar";`,
        `import { clamp } from "./ext";`,
        `export function f(clamp: number) { return extend(150).clamp(0, clamp); }`,
        `export const top = extend(150).clamp(0, 100);`,
      ].join("\n"),
    });
    expect(mod.f(120), code["main.ts"]).toBe(120);
    expect(mod.top).toBe(100);
  });
});
