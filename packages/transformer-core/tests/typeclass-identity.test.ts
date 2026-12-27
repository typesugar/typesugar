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
import { createRequire } from "module";

import { registerGenericDerivation } from "@typesugar/macros";
import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const requireFromRepo = createRequire(path.join(repoRoot, "package.json"));

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Transformed {
  code: Record<string, string>;
  errors: string[];
  warnings: string[];
}

/**
 * Transform every file of an on-disk project (one program). `packages` are
 * extra packages installed in the project's `node_modules`, by name, each a
 * map of its files; the repo's own packages are linked in beside them.
 */
function transformProject(
  files: Record<string, string>,
  packages: Record<string, Record<string, string>> = {}
): Transformed {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typeclass-identity-")));
  dirs.push(dir);
  const repoModules = path.join(repoRoot, "node_modules");
  if (Object.keys(packages).length === 0) {
    fs.symlinkSync(repoModules, path.join(dir, "node_modules"), "dir");
  } else {
    const modules = path.join(dir, "node_modules");
    fs.mkdirSync(modules);
    for (const entry of fs.readdirSync(repoModules)) {
      fs.symlinkSync(path.join(repoModules, entry), path.join(modules, entry));
    }
    for (const [name, pkgFiles] of Object.entries(packages)) {
      for (const [rel, content] of Object.entries(pkgFiles)) {
        const p = path.join(modules, name, rel);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, content);
      }
    }
  }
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

/**
 * Transpile the outputs to CommonJS and load `entry`, resolving relative
 * imports among them; `modules` are the runtime values of other packages.
 */
function run(
  outputs: Record<string, string>,
  entry: string,
  modules: Record<string, unknown> = {}
): Record<string, any> {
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
      // A typeclass's home package, whose instances `summon` imports.
      if (spec === "@typesugar/std") return requireFromRepo(spec);
      if (spec in modules) return modules[spec];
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

const RANGE_TC = `/** @typeclass */
export interface Range<A> { span(a: A): number }
`;
const RANGE_MAIN = `import { summon } from "typesugar";
import type { Range } from "./tc.js";
import { type Span, rangeSpan } from "./span.js";
export const width = summon<Range<Span>>().span({ from: 2, to: 7 });
export const used = rangeSpan;
`;

describe("an @impl tag's typeclass is what its name means at the instance (PEP-060 item 13, wave 3)", () => {
  it("a tag naming a typeclass the file doesn't import is skipped, not lib.dom's Range nor tc.ts's", () => {
    const t = transformProject({
      "tc.ts": RANGE_TC,
      "span.ts": `export interface Span { from: number; to: number }
/** @impl Range<Span> */
export const rangeSpan = { span: (s: Span) => s.to - s.from };
`,
      "main.ts": RANGE_MAIN,
    });
    // Not matched by the name it spells: no instance of tc.ts's Range for Span.
    expect(t.errors.join("\n")).toMatch(/Range<Span>/);
    expect(t.warnings.join("\n")).toMatch(
      /skipped the instance 'rangeSpan'.*names 'Range', which is not a type in scope there/
    );
  });

  it("the same tag works once the file imports the typeclass", () => {
    const { mod } = transformAndRun({
      "tc.ts": RANGE_TC,
      "span.ts": `import type { Range } from "./tc.js";
export interface Span { from: number; to: number }
/** @impl Range<Span> */
export const rangeSpan = { span: (s: Span) => s.to - s.from };
`,
      "main.ts": RANGE_MAIN,
    });
    expect(mod.width).toBe(5);
  });

  it('a tag can name the typeclass by module: @impl import("./tc.js").Range<Span>', () => {
    const { mod, warnings, code } = transformAndRun({
      "tc.ts": RANGE_TC,
      "span.ts": `export interface Span { from: number; to: number }
/** @impl import("./tc.js").Range<Span> */
export const rangeSpan = { span: (s: Span) => s.to - s.from };
`,
      "main.ts": RANGE_MAIN,
    });
    expect(mod.width).toBe(5);
    expect(warnings.join("\n")).not.toMatch(/skipped the instance/);
    // The companion takes the tag's last name segment.
    expect(code["span.ts"]).toMatch(/export const Range = rangeSpan/);
    const parsed = ts.transpileModule(code["span.ts"], { reportDiagnostics: true });
    expect(parsed.diagnostics ?? []).toEqual([]);
  });

  const ADD = `/** @typeclass */
export interface Add<A> { add(a: A, b: A): A }
`;
  const V = `export interface V { n: number }
const add = (a: V, b: V): V => ({ n: a.n + b.n });
`;

  it("same-named typeclasses of two modules each get a companion, under the names imported", () => {
    const t = transformProject({
      "a.ts": ADD,
      "b.ts": ADD,
      "v.ts": `import type { Add } from "./a.js";
import type { Add as AddB } from "./b.js";
${V}/** @impl Add<V> */
export const addA = { add };
/** @impl AddB<V> */
export const addB = { add };
`,
    });
    expect([...t.errors, ...t.warnings]).toEqual([]);
    expect(t.code["v.ts"]).toMatch(/export const Add = addA/);
    expect(t.code["v.ts"]).toMatch(/export const AddB = addB/);
  });

  it("two typeclasses written alike are not called ambiguous; two instances of one are", () => {
    const warningsFor = (first: string, second: string) =>
      transformProject({
        "a.ts": ADD,
        "b.ts": ADD,
        "v.ts": `${V}/** @impl import("${first}").Add<V> */
export const one = { add };
/** @impl import("${second}").Add<V> */
export const two = { add };
`,
      }).warnings.join("\n");
    const different = warningsFor("./a.js", "./b.js");
    expect(different).toMatch(/different typeclasses both written 'Add'/);
    expect(different).not.toMatch(/ambiguous/);
    expect(warningsFor("./a.js", "./a.js")).toMatch(/are ambiguous/);
  });

  it("a bundled .d.ts: a relative import() tag that doesn't resolve reads the name in the bundle", () => {
    const t = transformProject({
      // As rollup-plugin-dts leaves it: one file, the tag's specifier untouched.
      "lib/index.d.ts": `/** @typeclass */
export interface Range<A> { span(a: A): number }
export interface Span { from: number; to: number }
/** @impl import("./tc.js").Range<Span> */
export declare const rangeSpan: { span: (s: Span) => number };
`,
      "main.ts": `import { summon } from "typesugar";
import type { Range, Span } from "./lib/index.js";
import { rangeSpan } from "./lib/index.js";
export const width = summon<Range<Span>>().span({ from: 2, to: 7 });
export const used = rangeSpan;
`,
    });
    expect(t.errors).toEqual([]);
    expect(t.warnings.join("\n")).not.toMatch(/skipped the instance/);
    expect(t.code["main.ts"]).toMatch(/rangeSpan\.span\(/);
  });

  it("a @derive companion's tag names an imported typeclass by its module", () => {
    const t = transformProject({
      "tc.ts": `export type { Eq } from "typesugar";
`,
      "point.ts": `import { derive } from "typesugar";
import type { Eq } from "./tc.js";
/** @derive(Eq) */
export interface Point { x: number }
`,
    });
    expect(t.errors).toEqual([]);
    expect(t.code["point.ts"]).toContain('/** @impl import("./tc.js").Eq<Point> */');
  });

  it("an instance of a same-named typeclass is not matched by name through an unresolved tag", () => {
    const t = transformProject({
      ...TWO_EQS,
      // Tagged `Eq<string>` without importing any Eq: neither a's nor b's.
      "c.ts": `/** @impl Eq<string> */
export const eqString = { equals: (x: string, y: string) => x === y, from: "c" };
`,
      "main.ts": `import { summon } from "typesugar";
import type { Eq } from "./a/eq.js";
import { eqString } from "./c.js";
export const from = summon<Eq<string>>().from;
export const used = eqString;
`,
    });
    expect(t.errors.join("\n")).toMatch(/Eq<string>/);
  });
});

describe("fp's Semigroup, Monoid and Show are std's (PEP-060 item 13, wave 3)", () => {
  it("Monoid and Show from @typesugar/fp find std's instances, with empty() a method", () => {
    const { mod, warnings } = transformAndRun({
      "main.ts": `import { summon } from "typesugar";
import type { Monoid, Show } from "@typesugar/fp";
import type { Monoid as StdMonoid } from "@typesugar/std";
const M = summon<Monoid<string>>();
export const zero = M.empty();
export const joined = M.combine("a", "b");
export const shown = summon<Show<number>>().show(42);
// One typeclass: an fp Monoid is a std Monoid.
function viaStd(S: StdMonoid<string>): string { return S.empty() + "!"; }
export const sameEmpty = viaStd(M);
`,
    });
    expect(warnings.join("\n")).not.toMatch(/skipped the instance/);
    expect(mod.zero).toBe("");
    expect(mod.joined).toBe("ab");
    expect(mod.shown).toBe("42");
    expect(mod.sameEmpty).toBe("!");
  });

  it("fp's alternative monoids don't make std's Monoid<number> or Semigroup<number> ambiguous", () => {
    const t = transformProject({
      "main.ts": `import { summon } from "typesugar";
import type { Monoid, Semigroup } from "@typesugar/std";
import { Writer, ProductWriterMonoid } from "@typesugar/fp/data";
import { semigroupProduct, monoidAll, monoidAny } from "@typesugar/fp/typeclasses/semigroup";
export const used = [Writer, ProductWriterMonoid, semigroupProduct, monoidAll, monoidAny];
export const sum = summon<Monoid<number>>().combine(2, 3);
export const add = summon<Semigroup<number>>().combine(2, 3);
`,
    });
    expect(t.errors.join("\n")).not.toMatch(/Ambiguous/);
    expect(t.errors).toEqual([]);
    // The sum, std's: never one of the alternatives the file imports.
    expect(t.code["main.ts"]).not.toMatch(/(ProductWriterMonoid|semigroupProduct)\.combine/);
    expect(t.code["main.ts"]).toMatch(/monoidNumber/);
    expect(t.code["main.ts"]).toMatch(/semigroupNumber/);
  });

  it("importing fp's root doesn't make std's Monoid<number> ambiguous (Writer's monoids)", () => {
    const t = transformProject({
      "main.ts": `import { summon } from "typesugar";
import type { Monoid } from "@typesugar/std";
import { Writer } from "@typesugar/fp";
export const used = Writer;
export const sum = summon<Monoid<number>>().combine(2, 3);
`,
    });
    expect(t.errors).toEqual([]);
  });
});

describe("a home package that exports its instances only inside a namespace (PEP-060 item 13)", () => {
  // `export * as TC from "./instances.js"`: the instance is reachable only as
  // `TC.prettyNumber`, as @typesugar/fp's root exported its own instances.
  const NS_LIB = {
    "package.json": JSON.stringify({ name: "ns-lib", version: "1.0.0", types: "index.d.ts" }),
    "index.d.ts": `/** @typeclass */
export interface Pretty<A> {
  pretty(a: A): string;
}
export * as TC from "./instances.js";
`,
    "instances.d.ts": `import type { Pretty } from "./index.js";
/** @impl Pretty<number> */
export declare const prettyNumber: Pretty<number>;
`,
  };

  it("summon finds the instance through the namespace and imports it", () => {
    const t = transformProject(
      {
        "main.ts": `import { summon } from "typesugar";
import type { Pretty } from "ns-lib";
export const shown = summon<Pretty<number>>().pretty(4);
`,
      },
      { "ns-lib": NS_LIB }
    );
    expect(t.errors, t.errors.join("\n")).toEqual([]);
    expect(t.code["main.ts"]).toMatch(/import \{[^}]*\bTC\b[^}]*\} from "ns-lib"/);
    expect(t.code["main.ts"]).toContain("TC.prettyNumber");
    const mod = run(t.code, "main.ts", {
      "ns-lib": { TC: { prettyNumber: { pretty: (n: number) => `ns:${n}` } } },
    });
    expect(mod.shown).toBe("ns:4");
  });

  it("a same-named typeclass of another module does not find it", () => {
    const t = transformProject(
      {
        "pretty.ts": `/** @typeclass */
export interface Pretty<A> {
  pretty(a: A): string;
}
`,
        "main.ts": `import { summon } from "typesugar";
import type { Pretty } from "./pretty.js";
import { TC } from "ns-lib";
export const used = TC;
export const shown = summon<Pretty<number>>().pretty(4);
`,
      },
      { "ns-lib": NS_LIB }
    );
    expect(t.errors.join("\n")).toMatch(/Pretty<number>/);
  });
});

describe("@derive chooses its derivation by the typeclass's declaration (PEP-060 item 13, wave 3)", () => {
  it("a renamed import of std's Eq derives std's Eq, under the name as written", () => {
    const { mod, code } = transformAndRun({
      "main.ts": `import { summon } from "typesugar";
import type { Eq as Equal } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @derive(Equal) */
export interface Point { x: number; y: number }
export const same = summon<Eq<Point>>().equals({ x: 1, y: 2 }, { x: 1, y: 2 });
export const differ = summon<Eq<Point>>().equals({ x: 1, y: 2 }, { x: 1, y: 3 });
`,
    });
    expect(code["main.ts"]).toContain("export const Equal");
    expect(code["main.ts"]).toContain("same = Point.Equal.equals(");
    expect(mod.same).toBe(true);
    expect(mod.differ).toBe(false);
  });

  it("a companion's tag names the package that declares the typeclass, whichever exports it", () => {
    for (const from of ["typesugar", "@typesugar/derive", "@typesugar/fp"]) {
      const t = transformProject({
        "point.ts": `import type { Eq as E } from "${from}";
/** @derive(E) */
export interface Point { x: number }
`,
      });
      expect(t.errors, from).toEqual([]);
      expect(t.code["point.ts"], from).toContain('/** @impl import("@typesugar/std").Eq<Point> */');
    }
  });

  it("a strategy's `TC.member` reads the value the file binds, under a renamed import", () => {
    registerGenericDerivation(
      { module: "pretty-lib", name: "Pretty" },
      {
        typeclassName: "Pretty",
        fieldTypeclass: null,
        hasFieldInstance: () => true,
        deriveProduct: () => "({ show: Pretty.any })",
        deriveSum: () => null,
      }
    );
    const packages = {
      "pretty-lib": {
        "package.json": JSON.stringify({ name: "pretty-lib", types: "./index.d.ts" }),
        "index.d.ts": `export interface Pretty<A> { show(a: A): string }
export declare const Pretty: { any: (a: unknown) => string };
`,
      },
    };
    const source = (imports: string, name: string) => ({
      "main.ts": `${imports}
/** @derive(${name}) */
export interface Point { x: number }
`,
    });
    const renamed = transformProject(
      source(`import { Pretty as P } from "pretty-lib";`, "P"),
      packages
    );
    expect(renamed.errors).toEqual([]);
    expect(renamed.code["main.ts"]).toMatch(/const _PointP = \{\s*show: P\.any/);
    // Only the type is imported: the value must be, and the error says so.
    const typeOnly = transformProject(
      source(`import type { Pretty as P } from "pretty-lib";`, "P"),
      packages
    );
    expect(typeOnly.errors.join("\n")).toMatch(
      /reads members of the value 'P'.*Import it as a value/
    );
  });

  it("without module resolution, @typesugar/derive's typeclasses are std's", () => {
    const r = transformCode(
      `import { derive, Eq } from "@typesugar/derive";
/** @derive(Eq) */
export interface Point { x: number }
`,
      { fileName: "main.ts" }
    );
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.code).toContain("namespace Point");
  });

  it("a same-named typeclass of another module gets no std derivation", () => {
    const t = transformProject({
      ...TWO_EQS,
      "main.ts": `import type { Eq } from "./a/eq.js";
/** @derive(Eq) */
export interface Point { x: number }
`,
    });
    expect(t.errors.join("\n")).toMatch(/no derivation registered/);
    expect(t.code["main.ts"]).not.toContain("namespace Point");
  });

  // (A JSDoc `@derive` of a name the file doesn't bind is inert: audit F23.)
  it("a decorator derive whose name means no typeclass in scope says to import it", () => {
    const t = transformProject({
      "main.ts": `import { derive } from "typesugar";
@derive(Eq)
export class Point { x = 1 }
`,
    });
    expect(t.errors.join("\n")).toMatch(/names no typeclass in scope here: import the typeclass/);
  });
});

describe("what the typeclass's package exports in a namespace (PEP-073, place 4)", () => {
  it("is as near as its other exports, so the better match is taken", () => {
    const lib = {
      "package.json": JSON.stringify({ name: "ns-lib", version: "1.0.0", types: "index.d.ts" }),
      "index.d.ts": `/** @typeclass */
export interface Pretty<A> {
  pretty(a: A): string;
}
/** @impl */
export declare function prettyArray<A>(P: Pretty<A>): Pretty<A[]>;
/** @impl */
export declare const prettyNumber: Pretty<number>;
export * as TC from "./instances.js";
`,
      "instances.d.ts": `import type { Pretty } from "./index.js";
/** @impl */
export declare const prettyNumbers: Pretty<number[]>;
/** @impl */
export declare const prettyText: Pretty<string>;
`,
    };
    const { code, errors } = transformProject(
      {
        "main.ts": `import { summon } from "typesugar";
import type { Pretty } from "ns-lib";
export const exact = summon<Pretty<number[]>>().pretty([4]);
export const made = summon<Pretty<string[]>>().pretty(["a"]);
`,
      },
      { "ns-lib": lib }
    );
    expect(errors).toEqual([]);
    expect(code["main.ts"]).toContain("exact = TC.prettyNumbers.pretty(");
    expect(code["main.ts"]).toContain("prettyArray(TC.prettyText)");
  });

  it("is ambiguous with another export that fits as well", () => {
    const lib = {
      "package.json": JSON.stringify({ name: "ns-lib", version: "1.0.0", types: "index.d.ts" }),
      "index.d.ts": `/** @typeclass */
export interface Pretty<A> {
  pretty(a: A): string;
}
/** @impl */
export declare const prettyShort: Pretty<number>;
export * as TC from "./instances.js";
`,
      "instances.d.ts": `import type { Pretty } from "./index.js";
/** @impl */
export declare const prettyLong: Pretty<number>;
`,
    };
    const { errors } = transformProject(
      {
        "main.ts": `import { summon } from "typesugar";
import type { Pretty } from "ns-lib";
export const shown = summon<Pretty<number>>().pretty(4);
`,
      },
      { "ns-lib": lib }
    );
    expect(errors.join("\n")).toMatch(/\[TS9052\] Two instances fit Pretty<number> equally well/);
    expect(errors.join("\n")).toMatch(/prettyShort .*TC\.prettyLong /);
  });
});

describe("TS9109 is about std's Eq and Hash, whatever a file calls them", () => {
  /** The TS9109 warnings for a `Key` that derives `names`, imported by `imports`. */
  function apart(
    imports: string,
    names: string,
    files: Record<string, string> = {},
    packages: Record<string, Record<string, string>> = {}
  ): string[] {
    const main = `${imports}
import type { Eq as Same } from "@typesugar/std";
/** @impl */
export const caseless: Same<string> = { equals: () => true, notEquals: () => false };
/** @derive(${names}) */
export interface Key { name: string }
`;
    const { errors, warnings } = transformProject({ ...files, "main.ts": main }, packages);
    expect(errors).toEqual([]);
    return warnings.filter((w) => w.includes("TS9109")).map((w) => w.split("\n")[0]);
  }
  const APART = expect.stringContaining("`name` is compared by caseless, but hashed as if by ===");

  it("renamed on import", () => {
    expect(apart(`import type { Eq as E, Hash as H } from "@typesugar/std";`, "E, H")).toEqual([
      APART,
    ]);
  });

  it("through a re-export", () => {
    const files = { "names.ts": `export type { Eq as E, Hash as H } from "@typesugar/std";\n` };
    expect(apart(`import type { E, H } from "./names.js";`, "E, H", files)).toEqual([APART]);
  });

  it("not another package's own Hash", () => {
    registerGenericDerivation(
      { module: "hash-lib", name: "Hash" },
      {
        typeclassName: "Hash",
        fieldTypeclass: null,
        hasFieldInstance: () => true,
        deriveProduct: () => "({ digest: () => 0 })",
        deriveSum: () => null,
      }
    );
    const packages = {
      "hash-lib": {
        "package.json": JSON.stringify({ name: "hash-lib", types: "./index.d.ts" }),
        "index.d.ts": "export interface Hash<A> { digest(a: A): number }\n",
      },
    };
    const imports = `import type { Eq } from "@typesugar/std";
import type { Hash } from "hash-lib";`;
    expect(apart(imports, "Eq, Hash", {}, packages)).toEqual([]);
  });
});

describe("extend(x).m() asks the typeclasses that the file has (PEP-073)", () => {
  const pkg = (name: string, typeclass: string, instance: string): Record<string, string> => ({
    "package.json": JSON.stringify({ name, version: "1.0.0", types: "index.d.ts" }),
    "index.d.ts": `/** @typeclass */
export interface ${typeclass}<A> { shown(a: A): string }
/** @impl */
export declare const ${instance}: ${typeclass}<number>;
export declare const other: number;
`,
  });
  const PACKAGES = {
    "one-lib": pkg("one-lib", "One", "oneNumber"),
    "two-lib": pkg("two-lib", "Two", "twoNumber"),
  };
  /** `main.ts`, with these imports. Another file, before it, imports both packages. */
  const extended = (imports: string, more: Record<string, string> = {}) => {
    const { code, errors } = transformProject(
      {
        "a.ts": `import { other } from "one-lib";
import { other as another } from "two-lib";
export const all = [other, another];
`,
        "main.ts": `import { extend } from "typesugar";
${imports}
export const text = extend(5).shown();
`,
        ...more,
      },
      PACKAGES
    );
    return { main: code["main.ts"], errors: errors.join("\n") };
  };

  it.each<[string, string, string, Record<string, string>?]>([
    ["a type of the package", `import type { One } from "one-lib"; export type O = One<1>;`, "one"],
    ["nothing by name", `import "two-lib";`, "two"],
    [
      "the typeclass under another name, two files away",
      `import type { Nice } from "./types.js"; export type N = Nice<1>;`,
      "two",
      {
        "types.ts": `export * from "./more.js";\n`,
        "more.ts": `export type { Two as Nice } from "two-lib";\n`,
      },
    ],
    [
      "an alias of the typeclass",
      `import "./types.js";`,
      "one",
      { "types.ts": `import type { One } from "one-lib";\nexport type Mine<A> = One<A>;\n` },
    ],
  ])(
    "one that an import of the file exports, not one that only another file brings: %s",
    (_, imports, name, more) => {
      const { main, errors } = extended(imports, more);
      expect(errors).toBe("");
      expect(main).toContain(`text = ${name}Number.shown(5)`);
    }
  );

  it("two are ambiguous where the imports export both", () => {
    const { errors } = extended(`import "one-lib"; import "two-lib";`);
    expect(errors).toMatch(/Ambiguous method 'shown' for type 'number': the instances of/);
  });

  it.each<[string, string, Record<string, string>?]>([
    ["nothing", ""],
    [
      "only another typeclass of the same name",
      `import "./types.js";`,
      { "types.ts": `/** @typeclass */\nexport interface One<A> { print(a: A): string }\n` },
    ],
  ])("the error names the instances to import where the imports export %s", (_, imports, more) => {
    const { errors } = extended(imports, more);
    expect(errors).toContain(
      `extend(5).shown(): '5' has no method 'shown', and no typeclass that this file has gives it ` +
        `one, so the call would fail when it runs. Import the instance that you mean by name: ` +
        `oneNumber from "one-lib", or twoNumber from "two-lib".`
    );
    // Following it helps.
    const line = `import { twoNumber } from "two-lib"; void twoNumber;`;
    expect(extended(`${imports}\n${line}`, more)).toEqual({
      main: expect.stringContaining("text = twoNumber.shown(5)"),
      errors: "",
    });
  });
});
