/**
 * Registries in @typesugar/macros that were keyed by a bare name, now
 * resolved by declaration identity or by import-resolved references:
 *
 * - A type's structure for derivation (formerly `genericMetaRegistry`, written
 *   by `@derive(Generic)` under the type's NAME and read by every later
 *   derivation of any type with that name). Two modules each declare a
 *   `Point`; one derives `Generic`. A derived `Eq` for the other `Point` must
 *   compare ITS fields, whichever file is transformed first.
 * - A typeclass's runtime companion (formerly `globalThis
 *   .__typesugar_companions[typeclassName]`, filled by `registerInstanceWithMeta`
 *   calls naming the typeclass). Two modules each declare `@typeclass Eq` with
 *   their own `Eq<number>` instance; each module's companion must carry its
 *   own instance, including one declared through a local alias of the
 *   typeclass, and a consumer reaches both through renamed imports.
 *
 * Drives the real `transformCode` pipeline over an on-disk project in three
 * transform orders, then transpiles and EXECUTES the outputs. The outputs
 * must be identical across orders.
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

/** A `@typeclass Eq` module whose number instance is tagged `tag` (it compares mod 10 for "b"). */
function eqModule(tag: string, cmp: string): string {
  return `import "typesugar";

/** @typeclass */
export interface Eq<A> {
  equals(a: A, b: A): boolean;
}
type LocalEq<A> = Eq<A>;
// Traps, declared BEFORE the real instance: neither may become \`Eq.number\`.
// An alias that wraps its argument: this is an Eq<number[]>, not an Eq<number>.
type EqList<A> = Eq<A[]>;
export const eqNumbers${tag}: EqList<number> = { equals: (a, b) => a.length === b.length };
// A module-private helper of the right type: never published on the companion.
const eqNumberLoose${tag}: Eq<number> = { equals: () => true };
export const loose${tag} = eqNumberLoose${tag};
export const eqNumber${tag}: Eq<number> = { equals: (a, b) => ${cmp} };
// Through a local alias of the typeclass: still this typeclass's instance.
export const eqString${tag}: LocalEq<string> = { equals: (a, b) => a === b };
export const tag = "${tag}";
`;
}

const FILES: Record<string, string> = {
  // Two unrelated Points; only a's derives Generic.
  "src/a/point.ts": `import { Generic } from "typesugar";
/** @derive(Generic) */
export class Point {
  constructor(public x: number, public y: number) {}
}
`,
  "src/b/point.ts": `export interface Point {
  name: string;
}
`,
  // b's Point through a renamed import; derived Eq compares b's fields.
  "src/use-point.ts": `import { derived } from "typesugar";
import type { Eq } from "typesugar";
import type { Point as Named } from "./b/point.js";
export const eqNamed = derived<Eq<Named>>();
`,
  // b's Point under its own name: the name a's Generic was recorded under.
  "src/use-point2.ts": `import { derived } from "typesugar";
import type { Eq } from "typesugar";
import type { Point } from "./b/point.js";
export const eqPoint = derived<Eq<Point>>();
`,
  // Two same-named typeclasses, each with its own companion.
  "src/a/eq.ts": eqModule("A", "a === b"),
  "src/b/eq.ts": eqModule("B", "a % 10 === b % 10"),
  "src/use-eq.ts": `import { Eq as EqA } from "./a/eq.js";
import { Eq as EqB } from "./b/eq.js";
export const a = EqA.number.equals(1, 11);
export const b = EqB.number.equals(1, 11);
export const aString = EqA.string.equals("x", "x");
export { eqNumberA } from "./a/eq.js";
export const sameNumberA = EqA.number;
`,
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProgram(): { dir: string; program: ts.Program } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "macros-registry-identity-")));
  dirs.push(dir);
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
  return { dir, program: ts.createProgram(roots, options, host) };
}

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
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        experimentalDecorators: true,
      },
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

const ALL = Object.keys(FILES);
const DEFINING = ["src/a/point.ts", "src/b/point.ts", "src/a/eq.ts", "src/b/eq.ts"];
const CONSUMERS = ["src/use-point.ts", "src/use-point2.ts", "src/use-eq.ts"];

describe("macros registries resolve by identity, not by name", () => {
  const orders: Array<[string, string[]]> = [
    ["defining files first", [...DEFINING, ...CONSUMERS]],
    ["consumers first", [...CONSUMERS, ...DEFINING]],
    [
      "interleaved",
      [
        "src/a/point.ts",
        "src/use-point.ts",
        "src/b/eq.ts",
        "src/use-eq.ts",
        "src/use-point2.ts",
        "src/b/point.ts",
        "src/a/eq.ts",
      ],
    ],
  ];

  for (const [label, order] of orders) {
    it(`a derived Eq reads its own type's fields, not a same-named Generic's (${label})`, () => {
      const outputs = transformInOrder(order);
      const { eqNamed } = run(outputs, "src/use-point.ts") as {
        eqNamed: { equals(a: unknown, b: unknown): boolean };
      };
      // b's Point has `name`; a's (which derives Generic) has x/y. Comparing
      // by a's fields would call both equal (x/y undefined on both).
      expect(eqNamed.equals({ name: "p" }, { name: "q" })).toBe(false);
      expect(eqNamed.equals({ name: "p" }, { name: "p" })).toBe(true);
      const { eqPoint } = run(outputs, "src/use-point2.ts") as {
        eqPoint: { equals(a: unknown, b: unknown): boolean };
      };
      expect(eqPoint.equals({ name: "p" }, { name: "q" })).toBe(false);
    });

    it(`each same-named typeclass's companion carries its own instances (${label})`, () => {
      const outputs = transformInOrder(order);
      const use = run(outputs, "src/use-eq.ts");
      expect(use.a).toBe(false); // a's: 1 !== 11
      expect(use.b).toBe(true); // b's: equal mod 10
      expect(use.aString).toBe(true); // declared through `LocalEq<string>`
      expect(use.sameNumberA).toBe(use.eqNumberA);
      for (const rel of ["src/a/eq.ts", "src/b/eq.ts"]) {
        expect(outputs[rel]).not.toContain("__typesugar_companions");
      }
    });
  }

  it("transform order does not change any output", () => {
    const first = transformInOrder([...DEFINING, ...CONSUMERS]);
    const second = transformInOrder([...ALL].reverse());
    for (const rel of ALL) expect(second[rel], rel).toBe(first[rel]);
  });
});
