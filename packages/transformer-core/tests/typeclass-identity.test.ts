/**
 * PEP-060 item 13, wave 1: an instance's typeclass is the declaration its
 * annotation, `@impl` tag or `derived<...>()` call resolves to, and every
 * instance lookup compares that declaration, never the name.
 *
 * - Two unrelated typeclasses both called `Eq`, declared in different
 *   modules, each with a `number` instance: `summon` and `= implicit()` pick
 *   the instance of the typeclass they name (on main: ambiguous by name).
 * - A renamed import (`Eq as Equal`) and a re-export through a barrel name the
 *   same typeclass as the declaration.
 * - Implicit propagation is keyed by the typeclass and the type: an enclosing
 *   function's `Equal<T>` parameter is passed to a nested call that asks for
 *   `Eq<T>` of the same module, and not to one that asks for the other
 *   module's `Eq<T>`.
 * - A propagated fill-in names the enclosing parameter only where that name
 *   means the parameter: a shadowing local of the same name is not captured.
 *
 * Drives the real `transformCode` pipeline over an on-disk project, then
 * transpiles and EXECUTES the outputs: each instance carries its module's tag.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typeclass-identity-")));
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
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const orig = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, lang, onErr, shouldCreate) => {
    const sf = orig(fn, lang, onErr, shouldCreate);
    // Full JSDoc parsing for the project's own files (the @impl tags).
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

/** A module declaring its own `Eq` typeclass and a `number` instance tagged `tag`. */
const eqModule = (tag: string) => `/** @typeclass */
export interface Eq<A> {
  equals(x: A, y: A): boolean;
  readonly from: string;
}
/** @impl Eq<number> */
export const eqNumber${tag.toUpperCase()}: Eq<number> = {
  equals: (x, y) => x === y,
  from: "${tag}",
};
`;

const TWO_EQS = {
  "a/eq.ts": eqModule("a"),
  "b/eq.ts": eqModule("b"),
  // A barrel that re-exports `a`'s typeclass and instance.
  "a/index.ts": `export type { Eq } from "./eq.js";
export { eqNumberA } from "./eq.js";
`,
};

describe("typeclass identity by declaration (PEP-060 item 13)", () => {
  it("summon picks the instance of the typeclass it names, through a rename and a re-export", () => {
    const { mod } = transformAndRun({
      ...TWO_EQS,
      "main.ts": `import { summon } from "typesugar";
import { type Eq as Equal, eqNumberA } from "./a/index.js";
import { type Eq as EqB, eqNumberB } from "./b/eq.js";
export const fromA = summon<Equal<number>>().from;
export const fromB = summon<EqB<number>>().from;
export const used = [eqNumberA, eqNumberB].length;
`,
    });
    expect(mod.fromA).toBe("a");
    expect(mod.fromB).toBe("b");
  });

  it("= implicit() fills in the instance of the parameter's typeclass", () => {
    const { mod } = transformAndRun({
      ...TWO_EQS,
      "main.ts": `import { implicit } from "typesugar";
import { type Eq as Equal, eqNumberA } from "./a/index.js";
import { type Eq as EqB, eqNumberB } from "./b/eq.js";
function viaA<T>(x: T, E: Equal<T> = implicit()): string { return E.from; }
function viaB<T>(x: T, E: EqB<T> = implicit()): string { return E.from; }
export const fromA = viaA(1);
export const fromB = viaB(1);
export const used = [eqNumberA, eqNumberB].length;
`,
    });
    expect(mod.fromA).toBe("a");
    expect(mod.fromB).toBe("b");
  });

  it("propagates an enclosing implicit parameter to the same typeclass only", () => {
    const { mod } = transformAndRun({
      ...TWO_EQS,
      "main.ts": `import { implicit } from "typesugar";
import type { Eq as Equal } from "./a/index.js";
import type { Eq } from "./a/eq.js";
import type { Eq as EqB } from "./b/eq.js";
function innerA<T>(x: T, E: Eq<T> = implicit()): string { return E.from; }
function innerB<T>(x: T, E: EqB<T> = implicit()): string { return E.from; }
// Written \`Equal\` and \`EqB\` here, \`Eq\` and \`EqB\` in the callees: the
// parameters reach the callee whose typeclass is the same declaration.
function outer<T>(x: T, A: Equal<T> = implicit(), B: EqB<T> = implicit()): string {
  return innerA(x) + "," + innerB(x);
}
const custom = (from: string) => ({ equals: () => true, from });
export const both = outer(1, custom("customA"), custom("customB"));
`,
    });
    expect(mod.both).toBe("customA,customB");
  });

  it("does not pass an enclosing implicit parameter where a local shadows its name", () => {
    const { mod, warnings } = transformAndRun({
      ...TWO_EQS,
      "main.ts": `import { implicit } from "typesugar";
import { type Eq, eqNumberA } from "./a/eq.js";
function inner(x: number, E: Eq<number> = implicit()): string { return E.from; }
function outer(x: number, E: Eq<number> = implicit()): string {
  const f = (E: string) => inner(x) + ":" + E;
  return f("local");
}
export const result = outer(1, { equals: () => true, from: "custom" });
export const used = eqNumberA.from;
`,
    });
    // The shadowed parameter is not captured: the instance in scope is used.
    expect(mod.result).toBe("a:local");
    expect(warnings.join("\n")).toMatch(/implicit parameter 'E'.*is shadowed here/);
  });
});

describe("implicit propagation compares types by identity (review of PEP-060 item 13)", () => {
  it("an enclosing Eq<number> parameter is not passed where Eq<Color> is asked for", () => {
    const { mod } = transformAndRun({
      ...TWO_EQS,
      "main.ts": `import { implicit } from "typesugar";
import type { Eq } from "./a/eq.js";
export enum Color { Red, Green }
/** @impl Eq<Color> */
export const eqColor: Eq<Color> = { equals: (x, y) => x === y, from: "color" };
function inner<T>(x: T, E: Eq<T> = implicit()): string { return E.from; }
function viaNumber(n: number, E: Eq<number> = implicit()): string {
  const c: Color = Color.Red;
  return inner(c) + "," + inner(n);
}
export const result = viaNumber(1, { equals: () => true, from: "custom" });
`,
    });
    // Color's own instance; the parameter only for number.
    expect(mod.result).toBe("color,custom");
  });

  it("an enclosing Eq<Vec2> parameter is not passed where Eq<Point> is asked for", () => {
    const { mod } = transformAndRun({
      ...TWO_EQS,
      "main.ts": `import { implicit } from "typesugar";
import type { Eq } from "./a/eq.js";
export interface Point { x: number; y: number }
export interface Vec2 { x: number; y: number }
/** @impl Eq<Point> */
export const eqPoint: Eq<Point> = { equals: (a, b) => a.x === b.x, from: "point" };
function inner<T>(x: T, E: Eq<T> = implicit()): string { return E.from; }
function viaVec(v: Vec2, E: Eq<Vec2> = implicit()): string {
  const p: Point = { x: 1, y: 2 };
  return inner(p) + "," + inner(v);
}
export const result = viaVec({ x: 0, y: 0 }, { equals: () => true, from: "custom" });
`,
    });
    expect(mod.result).toBe("point,custom");
  });
});

describe("a typeclass name is not captured by a lib global (review of PEP-060 item 13)", () => {
  it("an @impl tag naming a typeclass the file doesn't import is not lib.dom's Range", () => {
    const { mod } = transformAndRun({
      "tc.ts": `/** @typeclass */
export interface Range<A> { span(a: A): number }
`,
      "span.ts": `export interface Span { from: number; to: number }
/** @impl Range<Span> */
export const rangeSpan = { span: (s: Span) => s.to - s.from };
`,
      "main.ts": `import { summon } from "typesugar";
import type { Range } from "./tc.js";
import { type Span, rangeSpan } from "./span.js";
export const width = summon<Range<Span>>().span({ from: 2, to: 7 });
export const used = rangeSpan;
`,
    });
    expect(mod.width).toBe(5);
  });
});
