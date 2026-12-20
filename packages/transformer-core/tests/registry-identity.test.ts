/**
 * PEP-060 D2 and its follow-up: what a name means in a file is decided by
 * that file's imports and declarations, resolved through the checker, never
 * by a build-wide table keyed by the name.
 *
 * - `@extension` functions are import-scoped: a file gets one by importing it
 *   (renaming allowed), or by declaring it itself. Two modules that each
 *   declare an `@extension tag` never collide, and a file that imports
 *   neither gets neither.
 * - Instance methods for inlining are keyed by the instance's declaration:
 *   two same-named `@impl` instances in different modules each inline their
 *   own body.
 * - Result algebras are keyed by the declarations they target: two algebras
 *   with the same name for different types both apply.
 * - The order files are transformed in doesn't change any output.
 *
 * Drives the real `transformCode` pipeline over a real on-disk project, then
 * transpiles and EXECUTES the outputs: each module's function or instance
 * marks its result, so the values show which declaration ran.
 */

import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import { registerResultAlgebra, registerResultSource } from "@typesugar/macros";
import type { MacroContext } from "@typesugar/core";
import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProgram(FILES: Record<string, string>): { dir: string; program: ts.Program } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "registry-identity-")));
  dirs.push(dir);
  // Macro packages resolve from the repo.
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
    // Full JSDoc parsing for the project's own files (the @extension / @impl tags).
    if (sf && roots.includes(fn)) return ts.createSourceFile(fn, sf.text, lang, true);
    return sf;
  };
  return { dir, program: ts.createProgram(roots, options, host) };
}

/** Transform the project's files in `order` (one program); outputs keyed by relative path. */
function transformInOrder(FILES: Record<string, string>, order: string[]): Record<string, string> {
  const { dir, program } = makeProgram(FILES);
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

/** Permutations of `files`: as given, reversed, and odd-then-even. */
function orders(files: string[]): Array<[string, string[]]> {
  return [
    ["as listed", files],
    ["reversed", [...files].reverse()],
    ["interleaved", [...files.filter((_, i) => i % 2), ...files.filter((_, i) => !(i % 2))]],
  ];
}

function expectSameOutputs(files: Record<string, string>): Record<string, string> {
  const rels = Object.keys(files);
  const outs = orders(rels).map(([, order]) => transformInOrder(files, order));
  for (const o of outs.slice(1)) {
    for (const rel of rels) expect(o[rel], rel).toBe(outs[0][rel]);
  }
  return outs[0];
}

// ---------------------------------------------------------------------------
// @extension: import-scoped
// ---------------------------------------------------------------------------

const extModule = (tag: string) => `/** @extension */
export function tag(n: number): string {
  return "${tag}:" + n;
}
export const self = (3).tag();
`;

const EXT_FILES: Record<string, string> = {
  "src/a/ext.ts": extModule("a"),
  "src/b/ext.ts": extModule("b"),
  // Both, one through a renamed import: the binding name is the method name.
  "src/use.ts": `import { tag } from "./a/ext.js";
import { tag as tagB } from "./b/ext.js";
export const ra = (1).tag();
export const rb = (2).tagB();
`,
  // Imports neither: no rewrite, whatever other files declare.
  "src/none.ts": `// @ts-ignore -- not an extension here
export const r = () => (1).tag();
`,
  "src/c/ns.ts": `/** @extension */
export namespace Ops {
  export function twice(n: number): string {
    return "c:" + n * 2;
  }
}
export const self = (4).twice();
`,
  // An extension object from another file needs the import tag (PEP-064).
  "src/use-ns.ts": `/** @extension */
import { Ops } from "./c/ns.js";
export const r = (5).twice();
`,
};

describe("@extension methods are import-scoped (PEP-060 D2)", () => {
  for (const [label, order] of orders(Object.keys(EXT_FILES))) {
    it(`each file gets the extension it imports or declares (${label})`, () => {
      const out = transformInOrder(EXT_FILES, order);
      // Same-file declarations, same name in two modules: each its own.
      expect(run(out, "src/a/ext.ts").self).toBe("a:3");
      expect(run(out, "src/b/ext.ts").self).toBe("b:3");
      // Imported, and renamed on import.
      const use = run(out, "src/use.ts");
      expect(use.ra).toBe("a:1");
      expect(use.rb).toBe("b:2");
      expect(out["src/use.ts"]).toContain("tagB((2))");
      // Not imported: left as written (and throws at run time).
      expect(out["src/none.ts"]).toContain("(1).tag()");
      expect(() => (run(out, "src/none.ts").r as () => unknown)()).toThrow(TypeError);
      // Namespace: same file, and through a tagged import.
      expect(run(out, "src/c/ns.ts").self).toBe("c:8");
      expect(run(out, "src/use-ns.ts").r).toBe("c:10");
    });
  }

  it("transform order does not change any output", () => {
    expectSameOutputs(EXT_FILES);
  });
});

// ---------------------------------------------------------------------------
// Instance methods: keyed by the instance's declaration
// ---------------------------------------------------------------------------

const implModule = (tag: string) => `import type { Tag, Thing } from "../tc.js";
/** @impl Tag<Thing> */
export const tagThing: Tag<Thing> = {
  tag: (t) => "${tag}:" + t.n,
};
`;

const IMPL_FILES: Record<string, string> = {
  "src/tc.ts": `/** @typeclass */
export interface Tag<A> {
  tag(a: A): string;
}
export interface Thing {
  n: number;
}
`,
  "src/a/inst.ts": implModule("a"),
  "src/b/inst.ts": implModule("b"),
  "src/use.ts": `import { tagThing as tagA } from "./a/inst.js";
import { tagThing } from "./b/inst.js";
const t = { n: 1 };
export const ra = tagA.tag(t);
export const rb = tagThing.tag(t);
`,
};

describe("instance methods are found by declaration, not by name", () => {
  for (const [label, order] of orders(Object.keys(IMPL_FILES))) {
    it(`two same-named @impl instances each inline their own body (${label})`, () => {
      const out = transformInOrder(IMPL_FILES, order);
      const use = run(out, "src/use.ts");
      expect(use.ra).toBe("a:1");
      expect(use.rb).toBe("b:1");
      // Inlined: no dictionary call left.
      expect(out["src/use.ts"]).not.toMatch(/\.tag\(t\)/);
    });
  }

  it("transform order does not change any output", () => {
    expectSameOutputs(IMPL_FILES);
  });
});

// ---------------------------------------------------------------------------
// Result algebras: keyed by the declarations they target, not by name
// ---------------------------------------------------------------------------

const objectWith = (key: string) => (ctx: MacroContext, value: ts.Expression) =>
  ctx.factory.createObjectLiteralExpression([ctx.factory.createPropertyAssignment(key, value)]);

// Two algebras with the SAME name for different target declarations: before
// they were keyed by declaration, the second replaced the first.
registerResultSource({
  name: "IdentityTestResult",
  type: { module: "./myres", name: "Result" },
  ok: [{ module: "./myres", name: "ok" }],
  err: [{ module: "./myres", name: "err" }],
});
for (const key of ["a", "b"]) {
  registerResultAlgebra({
    name: "SameName",
    targetTypes: [{ module: `./opt-${key}`, name: "Opt" }],
    rewriteOk: objectWith(key),
    rewriteErr: (ctx) => ctx.factory.createNull(),
    preservesError: false,
  });
}

const RESULT_FILES: Record<string, string> = {
  "src/myres.ts": `export interface Result<T, E> { ok?: T; err?: E }
export function ok<T>(value: T): Result<T, never> { return { ok: value }; }
export function err<E>(error: E): Result<never, E> { return { err: error }; }
`,
  "src/opt-a.ts": `export interface Opt<T> { readonly a?: T }\n`,
  "src/opt-b.ts": `export interface Opt<T> { readonly b?: T }\n`,
  "src/use.ts": `import { ok, type Result } from "./myres.js";
import type { Opt as OptA } from "./opt-a.js";
import type { Opt } from "./opt-b.js";
function parse(s: string): Result<number, string> {
  return ok(Number(s));
}
// @ts-ignore -- the Result is specialized to each target at compile time
export const ra: OptA<number> = parse("1");
// @ts-ignore
export const rb: Opt<number> = parse("2");
`,
};

describe("Result algebras are keyed by target declaration, not by name", () => {
  for (const [label, order] of orders(Object.keys(RESULT_FILES))) {
    it(`two same-named algebras each specialize to their own target (${label})`, () => {
      const out = transformInOrder(RESULT_FILES, order);
      const use = run(out, "src/use.ts");
      expect(use.ra).toEqual({ a: 1 });
      expect(use.rb).toEqual({ b: 2 });
    });
  }
});
