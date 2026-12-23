/**
 * PR #116 review: `@opaque` method sugar resolved by declaration, in the
 * shapes the first version missed. Every case transforms a real on-disk
 * project with one shared Program, writes the outputs as ES modules, and RUNS
 * them in a child `node` process: an un-rewritten `.map()` on a plain value
 * throws, and a companion import that doesn't resolve fails the import.
 *
 * - a type declared in a dotted / nested namespace (`namespace A.B`);
 * - companions imported by a specifier that really resolves, not one guessed
 *   from the file path (a user monorepo's `packages/app/src/opt.ts` is not
 *   `@typesugar/app/opt`);
 * - a published package whose `.d.ts` is per-module or bundled into one file
 *   with an `export { ... }` list (rollup-plugin-dts style), including a
 *   renamed export;
 * - a renamed constructor import (`import { Some as Just }`).
 */

import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { execFileSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";

import "@typesugar/macros";
import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Project {
  readonly dir: string;
  /** Transformed TypeScript per project source (relative path). */
  readonly outputs: Record<string, string>;
  readonly warnings: string[];
  /** Run `entry`'s compiled output in node; its exports as JSON. */
  run(entry: string): Record<string, unknown>;
}

/**
 * Write `files` under a fresh directory (the repo's node_modules is linked one
 * level up, so `typesugar` resolves), build one Program over the project
 * sources (`.ts`/`.mts`/`.cts` outside node_modules), transform each in
 * `order`, and compile the outputs to JavaScript next to their sources.
 */
function project(
  files: Record<string, string>,
  opts: {
    order?: string[];
    options?: ts.CompilerOptions;
    /** Symlinks to create (relative link path → relative target), e.g. a workspace link. */
    links?: Record<string, string>;
  } = {}
): Project {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "opaque-decl-")));
  dirs.push(root);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "dir");
  const dir = path.join(root, "proj");
  const sources: string[] = [];
  for (const [rel, content] of Object.entries({ "package.json": '{"type":"module"}', ...files })) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    if (/\.[cm]?ts$/.test(rel) && !/\.d\.[cm]?ts$/.test(rel) && !rel.includes("node_modules/")) {
      sources.push(rel);
    }
  }
  for (const [link, target] of Object.entries(opts.links ?? {})) {
    fs.mkdirSync(path.dirname(path.join(dir, link)), { recursive: true });
    fs.symlinkSync(path.join(dir, target), path.join(dir, link), "dir");
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    ...opts.options,
  };
  const roots = sources.map((rel) => path.join(dir, rel));
  const host = ts.createCompilerHost(options);
  const orig = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, lang, onErr, shouldCreate) => {
    const sf = orig(fn, lang, onErr, shouldCreate);
    // Full JSDoc parsing for the project's own files (the @opaque tag).
    return sf && roots.includes(fn) ? ts.createSourceFile(fn, sf.text, lang, true) : sf;
  };
  const program = ts.createProgram(roots, options, host);

  const outputs: Record<string, string> = {};
  const warnings: string[] = [];
  for (const rel of opts.order ?? sources) {
    const fileName = path.join(dir, rel);
    const result = transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    expect(errors, `${rel}: ${errors.map((e) => e.message).join("; ")}`).toEqual([]);
    warnings.push(
      ...result.diagnostics.filter((d) => d.severity === "warning").map((d) => d.message)
    );
    outputs[rel] = result.code;
    const js = ts.transpileModule(result.code, {
      compilerOptions: {
        module: rel.endsWith(".cts") ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
      fileName,
    }).outputText;
    fs.writeFileSync(fileName.replace(/\.ts$/, ".js").replace(/\.([cm])ts$/, ".$1js"), js);
  }

  return {
    dir,
    outputs,
    warnings,
    run(entry) {
      const file = path
        .join(dir, entry)
        .replace(/\.ts$/, ".js")
        .replace(/\.([cm])ts$/, ".$1js");
      const script =
        `const m = await import(${JSON.stringify(pathToFileURL(file).href)});` +
        `process.stdout.write(JSON.stringify({ ...m }));`;
      const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: dir,
        encoding: "utf8",
      });
      return JSON.parse(out) as Record<string, unknown>;
    },
  };
}

/** An `@opaque Opt` whose companions tag their results, so the output shows they ran. */
const OPT_BODY = `/** @opaque T | null */
export interface Opt<T> {
  map<U>(f: (t: T) => U): Opt<U>;
}`;
const OPT_COMPANIONS = (typeRef: string) => `
export function Some<T>(t: T): ${typeRef}<T> {
  return t as unknown as ${typeRef}<T>;
}
export function map<T, U>(o: ${typeRef}<T>, f: (t: T) => U): ${typeRef}<U> {
  return (o == null ? null : "mapped:" + String(f(o as unknown as T))) as unknown as ${typeRef}<U>;
}
`;

// ---------------------------------------------------------------------------
// 1. Namespaces of every nesting shape are indexed
// ---------------------------------------------------------------------------

describe("@opaque declared inside namespaces", () => {
  const shapes: Array<[string, string]> = [
    ["dotted (namespace A.B)", `export namespace A.B {\n${OPT_BODY}\n}`],
    [
      "nested blocks (namespace A { namespace B })",
      `export namespace A {\nexport namespace B {\n${OPT_BODY}\n}\n}`,
    ],
  ];
  for (const [label, decl] of shapes) {
    for (const order of [
      ["src/opt.ts", "src/use.ts"],
      ["src/use.ts", "src/opt.ts"],
    ]) {
      it(`${label}, ${order[0]} first: method sugar rewrites and runs`, () => {
        const p = project(
          {
            "src/opt.ts": `import "typesugar";\n${decl}\n${OPT_COMPANIONS("A.B.Opt")}`,
            "src/use.ts": `import { Some, type A } from "./opt.js";
const o: A.B.Opt<number> = Some(1);
export const r = o.map((x) => x + 1);
`,
          },
          { order }
        );
        expect(p.outputs["src/use.ts"]).not.toMatch(/o\.map\(/);
        expect(p.run("src/use.ts").r).toBe("mapped:2");
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Companion import specifiers come from module resolution
// ---------------------------------------------------------------------------

describe("companion import specifier", () => {
  it("a user monorepo's packages/<x>/src file is imported relatively, not as @typesugar/<x>", () => {
    const p = project({
      "packages/app/package.json": '{"name":"app","type":"module"}',
      "packages/app/src/opt.ts": `import "typesugar";\n${OPT_BODY}\n${OPT_COMPANIONS("Opt")}`,
      "packages/app/src/mk.ts": `import { Some, type Opt } from "./opt.js";
export const mk = (n: number): Opt<number> => Some(n);
`,
      // Imports the type's module: its own specifier is reused.
      "packages/app/src/use.ts": `import type { Opt } from "./opt.js";
import { mk } from "./mk.js";
const o: Opt<number> = mk(1);
export const r = o.map((x) => x + 1);
`,
      // Never imports the type's module: a relative path from here.
      "packages/app/src/deep/use2.ts": `import { mk } from "../mk.js";
export const r2 = mk(2).map((x) => x * 10);
`,
    });
    for (const out of Object.values(p.outputs)) expect(out).not.toMatch(/@typesugar\/app/);
    expect(p.outputs["packages/app/src/use.ts"]).toMatch(/from "\.\/opt\.js"/);
    expect(p.outputs["packages/app/src/deep/use2.ts"]).toMatch(/from "\.\.\/opt\.js"/);
    expect(p.run("packages/app/src/use.ts").r).toBe("mapped:2");
    expect(p.run("packages/app/src/deep/use2.ts").r2).toBe("mapped:20");
  });

  it("another workspace package's source is imported by the subpath its exports map resolves", () => {
    const p = project(
      {
        "packages/lib/package.json": JSON.stringify({
          name: "@acme/lib",
          type: "module",
          exports: { ".": "./src/index.ts", "./option": "./src/data/opt.ts" },
        }),
        "packages/lib/src/data/opt.ts": `import "typesugar";\n${OPT_BODY}\n${OPT_COMPANIONS("Opt")}`,
        "packages/lib/src/index.ts": `export { Some, type Opt } from "./data/opt.js";\n`,
        "packages/app/package.json": '{"name":"app","type":"module"}',
        "packages/app/src/use.ts": `import { Some, type Opt } from "@acme/lib";
const o: Opt<number> = Some(1);
export const r = o.map((x) => x + 1);
`,
      },
      { links: { "packages/app/node_modules/@acme/lib": "packages/lib" } }
    );
    // The consumer reached the type through the package's root barrel; the
    // companions come from the subpath whose export resolves to the declaring
    // file (not a relative path into another package's src, nor a guess).
    // Not run: the exports map points at TypeScript sources.
    expect(p.outputs["packages/app/src/use.ts"]).toMatch(
      /import \{ map \} from "@acme\/lib\/option"/
    );
    expect(p.outputs["packages/app/src/use.ts"]).not.toMatch(/o\.map\(/);
  });
});

// ---------------------------------------------------------------------------
// 3. Published packages: per-module and bundled .d.ts
// ---------------------------------------------------------------------------

/** `bund`'s runtime: companions tag their results; `Some` is the identity. */
const BUND_JS = `export function Some(t) { return t; }
export function map(o, f) { return o == null ? null : "bund:" + String(f(o)); }
export const None = null;
`;

describe("@opaque from a published package's .d.ts", () => {
  const consumer = `import { Some, None, type Opt } from "bund";
const o: Opt<number> = Some(1);
const n: Opt<number> = None;
export const r = o.map((x) => x + 1);
export const rn = n.map((x) => x + 1);
`;

  it("per-module .d.ts: companions imported from the package", () => {
    const p = project({
      "node_modules/bund/package.json":
        '{"name":"bund","type":"module","types":"index.d.ts","main":"index.js"}',
      "node_modules/bund/index.js": BUND_JS,
      "node_modules/bund/index.d.ts": `/** @opaque T | null */
export interface Opt<T> { map<U>(f: (t: T) => U): Opt<U>; }
/** @opaque-identity */
export declare function Some<T>(t: T): Opt<T>;
export declare function map<T, U>(o: Opt<T>, f: (t: T) => U): Opt<U>;
export declare const None: Opt<never>;
`,
      "src/use.ts": consumer,
    });
    expect(p.outputs["src/use.ts"]).not.toMatch(/\.map\(/);
    expect(p.run("src/use.ts")).toEqual({ r: "bund:2", rn: null });
  });

  it("bundled .d.ts with an export list (and a renamed export)", () => {
    const p = project({
      "node_modules/bund/package.json":
        '{"name":"bund","type":"module","types":"index.d.ts","main":"index.js"}',
      "node_modules/bund/index.js": BUND_JS,
      "node_modules/bund/index.d.ts": `/** @opaque T | null */
interface Opt<T> { map<U>(f: (t: T) => U): Opt<U>; }
/** @opaque-identity */
declare function Some<T>(t: T): Opt<T>;
declare function mapImpl<T, U>(o: Opt<T>, f: (t: T) => U): Opt<U>;
declare const None: Opt<never>;
export { type Opt, Some, mapImpl as map, None };
`,
      "src/use.ts": consumer,
    });
    expect(p.outputs["src/use.ts"]).not.toMatch(/\.map\(/);
    expect(p.outputs["src/use.ts"]).not.toMatch(/mapImpl/);
    expect(p.run("src/use.ts")).toEqual({ r: "bund:2", rn: null });
  });

  it("subpath .d.ts: companions imported from the subpath the exports map resolves", () => {
    const p = project({
      "node_modules/bund/package.json": JSON.stringify({
        name: "bund",
        type: "module",
        exports: {
          ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
          "./opt": { types: "./dist/data/opt.d.ts", default: "./dist/data/opt.js" },
        },
      }),
      "node_modules/bund/dist/index.js": `export * from "./data/opt.js";\n`,
      "node_modules/bund/dist/index.d.ts": `export * from "./data/opt.js";\n`,
      "node_modules/bund/dist/data/opt.js": BUND_JS,
      "node_modules/bund/dist/data/opt.d.ts": `/** @opaque T | null */
export interface Opt<T> { map<U>(f: (t: T) => U): Opt<U>; }
/** @opaque-identity */
export declare function Some<T>(t: T): Opt<T>;
export declare function map<T, U>(o: Opt<T>, f: (t: T) => U): Opt<U>;
export declare const None: Opt<never>;
`,
      "src/use.ts": consumer,
    });
    // `bund/data/opt` (the path) is not exported; `bund/opt` (the key) is.
    expect(p.outputs["src/use.ts"]).toMatch(/from "bund\/opt"/);
    expect(p.run("src/use.ts")).toEqual({ r: "bund:2", rn: null });
  });
});

// ---------------------------------------------------------------------------
// Renamed constructor imports
// ---------------------------------------------------------------------------

describe("renamed constructor import", () => {
  it("import { Some as Just } is erased like Some", () => {
    const p = project({
      "src/opt.ts": `import "typesugar";\n${OPT_BODY}\n${OPT_COMPANIONS("Opt")}`,
      "src/use.ts": `import { Some as Just, type Opt } from "./opt.js";
const o: Opt<number> = Just(1);
export const r = o.map((x) => x + 1);
`,
    });
    expect(p.outputs["src/use.ts"]).not.toMatch(/Just\(/);
    expect(p.run("src/use.ts").r).toBe("mapped:2");
  });

  it("a renamed import of something that is not a constructor is left alone", () => {
    const p = project({
      "src/opt.ts": `import "typesugar";\n${OPT_BODY}\n${OPT_COMPANIONS("Opt")}`,
      "src/other.ts": `export function Other(n: number): number { return n * 3; }\n`,
      "src/use.ts": `import { Other as Some } from "./other.js";
export const r = Some(2);
`,
    });
    expect(p.outputs["src/use.ts"]).toMatch(/Some\(2\)/);
    expect(p.run("src/use.ts").r).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// @typesugar/fp as a published package (its dist .d.ts), executed
// ---------------------------------------------------------------------------

describe("consumers of @typesugar/fp's published .d.ts", () => {
  it("entry import: Option method sugar, companions from @typesugar/fp/data/option", () => {
    const p = project({
      "src/a.ts": `import { Some, None, type Option } from "@typesugar/fp";
const o: Option<number> = Some(1);
const n: Option<number> = None;
export const r = o.map((x) => x + 1).getOrElse(() => 0);
export const rn = n.map((x) => x + 1).getOrElse(() => -1);
`,
    });
    expect(p.outputs["src/a.ts"]).not.toMatch(/\.map\(/);
    expect(p.outputs["src/a.ts"]).toMatch(/from "@typesugar\/fp\/data\/option"/);
    expect(p.run("src/a.ts")).toEqual({ r: 2, rn: -1 });
  });

  it("a consumer that never imports fp (gets the value from a project function)", () => {
    const p = project({
      "src/mk.ts": `import { Some, type Option } from "@typesugar/fp";
export const mk = (n: number): Option<number> => Some(n);
`,
      "src/use.ts": `import { mk } from "./mk.js";
export const r = mk(1).map((x) => x + 1).getOrElse(() => 0);
`,
    });
    expect(p.outputs["src/use.ts"]).not.toMatch(/\.map\(/);
    expect(p.run("src/use.ts")).toEqual({ r: 2 });
  });

  it("a type-only import with the value from elsewhere", () => {
    const p = project({
      "src/a.ts": `import type { Option } from "@typesugar/fp";
const o = 5 as unknown as Option<number>;
export const r = o.map((x) => x + 1);
`,
    });
    expect(p.outputs["src/a.ts"]).not.toMatch(/o\.map\(/);
    expect(p.run("src/a.ts")).toEqual({ r: 6 });
  });

  it("a CommonJS (node16) consumer resolves the require-condition subpath", () => {
    const p = project(
      {
        "src/a.cts": `import { Some, type Option } from "@typesugar/fp";
const o: Option<number> = Some(1);
export const r = o.map((x) => x + 1).getOrElse(() => 0);
`,
      },
      {
        options: { module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16 },
      }
    );
    expect(p.outputs["src/a.cts"]).not.toMatch(/o\.map\(/);
    expect(p.run("src/a.cts")).toMatchObject({ r: 2 });
  });
});
