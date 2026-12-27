/**
 * `.d.ts` from the EXPANDED program (Turf case study, F5/F20).
 *
 * TypeScript's declaration emit runs the checker over the program it was
 * given. `typesugar build` used to hand it the unexpanded source, so an
 * exported function returning a fluent `match()` was declared `: any`, and
 * pattern-bound names (`.case({ kind: "circle", radius: r })`) were undeclared.
 * The declarations now come from the expanded program: `typesugar build` with
 * `declaration: true`, `typesugar build --emitDeclarationOnly`, and the
 * `emitDeclarations()` API.
 *
 * The CLI cases spawn the BUILT CLI (`pnpm --filter @typesugar/transformer build`).
 */

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { fileURLToPath } from "url";
import { emitDeclarations } from "../src/declarations.js";
import { linkPackagesWith7 } from "./cli-project.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

/** A library using fluent match() with binding patterns, as in the pattern-matching guide. */
const LIBRARY = `import { match } from "@typesugar/std";

export type Shape =
  | { kind: "circle"; radius: number }
  | { kind: "square"; side: number };

export function area(shape: Shape) {
  return match(shape)
    .case({ kind: "circle", radius: r })
    .then(Math.PI * r ** 2)
    .case({ kind: "square", side: s })
    .then(s ** 2);
}

export const label = (k: "a" | "b") => match(k).case("a").then("Alpha").case("b").then("Beta");
`;

/** Do the projects have TypeScript 7.1, or this repo's? */
let has7 = false;

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProject(compilerOptions: Record<string, unknown>, files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-dts-"));
  dirs.push(dir);
  if (has7) linkPackagesWith7(dir);
  else fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        skipLibCheck: true,
        types: [],
        rootDir: "src",
        ...compilerOptions,
      },
      include: ["src"],
    })
  );
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "dts-fixture",
      private: true,
      type: "module",
      typesugar: { requiredGuard: "off" },
    })
  );
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function runCli(args: string[], cwd: string) {
  const r = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), "utf-8");

/** The declarations a person would write for LIBRARY. */
function expectLibraryDeclarations(dts: string): void {
  expect(dts).toContain("export declare function area(shape: Shape): number;");
  expect(dts).toContain('export declare const label: (k: "a" | "b") => "Alpha" | "Beta";');
  expect(dts).not.toMatch(/typesugar|FluentMatch|\bany\b/);
}

/** Text that is rewritten before TypeScript parses it: `F<A>`, a label and a call as a method. */
const REWRITTEN = `import "typesugar/required";
import { type Eq, implicit } from "typesugar";
import { seq } from "@typesugar/std/syntax/do";
/** @extension */
export function same<A>(self: A, other: A, E: Eq<A> = implicit()): boolean {
  return E.equals(self, other);
}
export interface Mapper<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export const lengths = (xs: string[]) => seq: { x << xs } yield: { x.length };
export const alike = (n?: number) => n?.same(2);
`;

/** The files in which `tsc` records what it built. */
function buildInfo(dir: string): string[] {
  const files = [...fs.readdirSync(dir), ...fs.readdirSync(path.join(dir, "out"))];
  return files.filter((f) => f.endsWith(".tsbuildinfo"));
}

/**
 * An `@opaque` type is erased in the expanded program (`Some(3)` → `3`), so a
 * declaration whose type was inferred lost it: `declare const a = 3;`,
 * `mk(n: number): number | null`. Its inferred type now comes from the
 * source as written, where it is the opaque type.
 */
const OPAQUE = `import { Some, None, type Option } from "@typesugar/fp";
import { match } from "@typesugar/std";
export const a = Some(3);
export function mk(n: number) {
  return n > 0 ? Some(n) : None;
}
export const b: Option<number> = Some(4);
export const c = mk(2).map((x) => x + 1);
export const pair = { o: Some("x"), n: 1 };
export const toOpt = (n: number) => (n > 0 ? Some(n) : None);
export class Box {
  get value() {
    return Some(1);
  }
  wrap(n: number) {
    return Some(n);
  }
}
const local = Some(5);
export { local };
export const label = (k: "a" | "b") => match(k).case("a").then("A").else("B");
`;

/** The opaque type is not imported by name here. */
const OPAQUE_UNNAMED = `import { Some } from "@typesugar/fp";
export const z = Some(true);
`;

function expectOpaqueDeclarations(dts: string, unnamed: string): void {
  expect(dts).toContain("export declare const a: Option<number>;");
  expect(dts).toContain("export declare function mk(n: number): Option<number>;");
  expect(dts).toContain("export declare const b: Option<number>;");
  expect(dts).toContain("export declare const c: Option<number>;");
  expect(dts).toMatch(/export declare const pair: \{\s*o: Option<string>;\s*n: number;\s*\};/);
  expect(dts).toContain("export declare const toOpt: (n: number) => Option<number>;");
  expect(dts).toContain("get value(): Option<number>;");
  expect(dts).toContain("wrap(n: number): Option<number>;");
  expect(dts).toContain("declare const local: Option<number>;");
  expect(dts).toContain('export declare const label: (k: "a" | "b") => "A" | "B";');
  expect(unnamed).toContain('export declare const z: import("@typesugar/fp").Option<boolean>;');
}

const COMPILERS = [
  ["this repo's TypeScript", false],
  ["TypeScript 7.1", true],
] as const;

describe.each(COMPILERS)("in a project with %s", (_, isWith7) => {
  beforeAll(() => {
    has7 = isWith7;
  });

  describe.skipIf(!hasBuild)("typesugar build: declarations from the expanded program", () => {
    it("declaration: true declares the expanded types, and still emits the JS", () => {
      const dir = makeProject({ declaration: true, outDir: "out" }, { "src/index.ts": LIBRARY });
      const { status, output } = runCli(["build", "-p", "tsconfig.json"], dir);
      expect(output).toBe("");
      expect(status).toBe(0);
      expectLibraryDeclarations(read(dir, "out/index.d.ts"));
      expect(read(dir, "out/index.js")).toContain('k === "a" ? "Alpha" : "Beta"');
    });

    it("--emitDeclarationOnly --declarationDir writes only .d.ts files there", () => {
      const dir = makeProject({ noEmit: true }, { "src/index.ts": LIBRARY });
      const { status, output } = runCli(
        ["build", "-p", "tsconfig.json", "--emitDeclarationOnly", "--declarationDir", "types"],
        dir
      );
      expect(output).toBe("");
      expect(status).toBe(0);
      expect(fs.readdirSync(path.join(dir, "types"))).toEqual(["index.d.ts"]);
      expectLibraryDeclarations(read(dir, "types/index.d.ts"));
    });

    it("--emitDeclarationOnly without an output directory is an error, not .d.ts beside the source", () => {
      const dir = makeProject({}, { "src/index.ts": LIBRARY });
      const { status, output } = runCli(["build", "--emitDeclarationOnly"], dir);
      expect(status).toBe(1);
      expect(output).toContain("--declarationDir");
      expect(fs.existsSync(path.join(dir, "src/index.d.ts"))).toBe(false);
    });

    it("declares the expanded types of a match: switch, and drops its activation import", () => {
      const dir = makeProject(
        { declaration: true, outDir: "out", allowUnusedLabels: false },
        {
          "src/index.ts": `import "@typesugar/std/syntax/match";
export type Geometry =
  | { type: "Point"; coordinates: number[] }
  | { type: "LineString"; coordinates: number[][] };
export function size(geom: Geometry) {
  match: switch (geom) {
    case { type: "Point", coordinates: [x, y] }:
      return x + y;
    case { type: "LineString", coordinates }:
      return coordinates.length;
  }
}
`,
        }
      );
      const { status, output } = runCli(["build"], dir);
      expect(output).toBe("");
      expect(status).toBe(0);
      expect(read(dir, "out/index.d.ts")).toContain(
        "export declare function size(geom: Geometry): number;"
      );
      const js = read(dir, "out/index.js");
      expect(js).toContain("const [x, y] = geom.coordinates;");
      expect(js).not.toContain("typesugar");
    });

    // The JavaScript has `1` for `wrap<Id>(1)`, and an instance is checked as it is expanded.
    it("a newtype stays one, also in an instance and a match", () => {
      const dir = makeProject(
        { declaration: true, outDir: "out" },
        {
          "src/index.ts": `import { match } from "@typesugar/std";
import { type Newtype, newtypeCtor, unwrap, wrap } from "@typesugar/type-system";
export type Id = Newtype<number, "Id">;
export const one = wrap<Id>(1);
export const raw = unwrap(one);
export const make = newtypeCtor<Id>();
export const ids = () => [wrap<Id>(1), make(2)];
export interface Make<A> { make(n: number): A; one: A }
/** @impl Make<Id> */
export const makeId: Make<Id> = { make: (n) => wrap<Id>(n), one: wrap<Id>(1) };
const at = match({ kind: "a", n: 2 }).case({ kind: "a", n }).then(wrap<Id>(n)).else(wrap<Id>(0));
export const found: Id = at;
`,
        }
      );
      expect(runCli(["check"], dir)).toEqual({ status: 0, output: "" });
      expect(runCli(["build"], dir)).toEqual({ status: 0, output: "" });
      const dts = read(dir, "out/index.d.ts");
      expect(dts).toContain("export declare const one: Id;");
      expect(dts).toContain("export declare const raw: number;");
      expect(dts).toContain("export declare const make: (value: number) => Id;");
      expect(dts).toContain("export declare const ids: () => Id[];");
      expect(read(dir, "out/index.js")).toContain("export const one = 1;");
    });

    it("what `validate<T>()` gives is a ValidatedNel, and not the object that is one at run time", () => {
      const dir = makeProject(
        { declaration: true, outDir: "out" },
        {
          "src/index.ts": `import { is, validate } from "@typesugar/validate";
export interface User { id: number }
export const checkUser = validate<User>();
export const isUser = is<User>();
`,
        }
      );
      expect(runCli(["build"], dir)).toEqual({ status: 0, output: "" });
      const dts = read(dir, "out/index.d.ts");
      expect(dts).toMatch(
        /checkUser: \(value: unknown\) => .*ValidatedNel<.*ValidationError, User>;/
      );
      expect(dts).toContain("isUser: (value: unknown) => value is User;");
    });

    it.each([
      [{ declaration: true, incremental: true }],
      [{ composite: true }],
      [{ composite: true, incremental: true }],
      [{ incremental: true }],
    ])("writes no build info with %j", (options) => {
      const dir = makeProject({ ...options, outDir: "out" }, { "src/index.ts": LIBRARY });
      expect(runCli(["check"], dir)).toEqual({ status: 0, output: "" });
      expect(runCli(["build"], dir).status).toBe(0);
      expect(fs.existsSync(path.join(dir, "out/index.js"))).toBe(true);
      expect(buildInfo(dir)).toEqual([]);
    });

    it("noEmitOnError: a real type error writes no declarations", () => {
      const dir = makeProject(
        { declaration: true, emitDeclarationOnly: true, outDir: "out", noEmitOnError: true },
        { "src/index.ts": LIBRARY + `export const bad: number = "nope";\n` }
      );
      const { status, output } = runCli(["build"], dir);
      expect(status).toBe(1);
      expect(output).toContain("TS2322");
      expect(fs.existsSync(path.join(dir, "out/index.d.ts"))).toBe(false);
    });
  });

  describe("emitDeclarations() API", () => {
    it("writes the expanded declarations and reports no phantom errors", () => {
      const dir = makeProject({}, { "src/index.ts": LIBRARY });
      const result = emitDeclarations({ cwd: dir, declarationDir: "dts" });
      expect(result.diagnostics.map((d) => d.code)).toEqual([]);
      expect(result.errorCount).toBe(0);
      expect(result.files).toEqual([path.join(dir, "dts", "index.d.ts")]);
      expectLibraryDeclarations(read(dir, "dts/index.d.ts"));
    });

    it("starts the layout at the sources' folder without a rootDir", () => {
      const dir = makeProject(
        { rootDir: undefined, outDir: "out", types: [] },
        { "src/index.ts": LIBRARY, "src/lib/other.ts": "export const n = 1;\n" }
      );
      const result = emitDeclarations({ cwd: dir });
      expect(result.diagnostics.map((d) => d.code)).toEqual([]);
      expect(result.files.map((f) => path.relative(dir, f)).sort()).toEqual(
        ["index.d.ts", "lib/other.d.ts"].map((f) => path.join("out", f))
      );
    });

    it("includes a source from outside the tsconfig's folder without a rootDir", () => {
      const { include, compilerOptions } = JSON.parse(read(makeProject({}, {}), "tsconfig.json"));
      delete compilerOptions.rootDir;
      const dir = makeProject(
        {},
        {
          "app/tsconfig.json": JSON.stringify({ include, compilerOptions }),
          "app/src/index.ts": `export { n } from "../../shared/n.js";\n`,
          "shared/n.ts": "export const n = 1;\n",
        }
      );
      const project = "app/tsconfig.json";
      const result = emitDeclarations({ cwd: dir, project, declarationDir: "out" });
      expect(result.diagnostics.map((d) => d.code)).toEqual([]);
      expect(result.files.map((f) => path.relative(dir, f)).sort()).toEqual(
        ["app/src/index.d.ts", "shared/n.d.ts"].map((f) => path.join("out", f))
      );
    });

    it("leaves the build info of an incremental project alone", () => {
      const dir = makeProject({ incremental: true, outDir: "out" }, { "src/index.ts": LIBRARY });
      const result = emitDeclarations({ cwd: dir });
      expect(result.files).toEqual([path.join(dir, "out", "index.d.ts")]);
      expect(buildInfo(dir)).toEqual([]);
    });

    it("has the types of text that is rewritten before it is parsed", () => {
      const dir = makeProject({}, { "src/index.ts": REWRITTEN });
      const result = emitDeclarations({ cwd: dir, declarationDir: "dts" });
      expect(result.diagnostics.map((d) => d.messageText)).toEqual([]);
      const dts = read(dir, "dts/index.d.ts");
      expect(dts).toContain("export declare const lengths: (xs: string[]) => number[];");
      expect(dts).toContain("export declare const alike: (n?: number) => boolean | undefined;");
    });

    it("reports the errors in such text where they are written", () => {
      const wrong = `${REWRITTEN}export const no = (1).same("a");\nexport const bad: number = "b";\n`;
      const { diagnostics } = emitDeclarations({
        cwd: makeProject({}, { "src/index.ts": wrong }),
        declarationDir: "dts",
      });
      const places = diagnostics.map((d) => d.file!.text.slice(d.start!, d.start! + d.length!));
      expect(places).toEqual(['"a"', "bad"]);
      expect(diagnostics.map((d) => d.file!.text)).toEqual([wrong, wrong]);
    });

    it("returns errors (and writes nothing) for a real type error", () => {
      const dir = makeProject(
        { outDir: "out" },
        { "src/index.ts": LIBRARY + `export const bad: number = "nope";\n` }
      );
      const result = emitDeclarations({ cwd: dir });
      expect(result.errorCount).toBe(1);
      expect(result.diagnostics.map((d) => d.code)).toEqual([2322]);
      expect(result.files).toEqual([]);
      expect(fs.existsSync(path.join(dir, "out"))).toBe(false);
    });

    it("returns none for an import that only the expansion uses", () => {
      const dir = makeProject(
        { outDir: "out", noUnusedLocals: true },
        {
          "src/point.ts": `import type { Eq } from "typesugar";
export interface Point { x: number }
/** @impl Eq<Point> */
export const eqPoint: Eq<Point> = {
  equals: (a, b) => a.x === b.x,
  notEquals: (a, b) => a.x !== b.x,
};
`,
          "src/index.ts": `import { summon, type Eq } from "typesugar";
import { eqPoint, type Point } from "./point.js";
export const eq = summon<Eq<Point>>();
`,
        }
      );
      const { diagnostics, files } = emitDeclarations({ cwd: dir });
      expect(diagnostics).toEqual([]);
      expect(files).toHaveLength(2);
    });

    it("returns errors that only the expansion shows", () => {
      const POINT = `import type { Eq } from "typesugar";
/** @derive(Eq) */
export interface Point {
  x: number;
}

export const equal: number = Point.Eq;
export const both: [string, number] = [1, Point.Eq];
`;
      const dir = makeProject({ outDir: "out" }, { "src/index.ts": POINT });
      const result = emitDeclarations({ cwd: dir });
      // The `1` is an error as written too: said once.
      expect(result.diagnostics.map((d) => d.code)).toEqual([2322, 2322, 2322]);
      expect(result.files).toEqual([]);
    });

    it("returns an error that only the expansion shows where a macro warns too", () => {
      const source = `import { compileWarning } from "typesugar";
import "@typesugar/std/syntax/do";
const lengthOf = (text: string) => text.length;
export const r = seq: { a << Promise.resolve(1); } yield: lengthOf(compileWarning("why") ?? a);
`;
      const dir = makeProject({ outDir: "out" }, { "src/index.ts": source });
      const { diagnostics, files } = emitDeclarations({ cwd: dir });
      const at = source.indexOf("compileWarning(");
      const { Error, Warning } = ts.DiagnosticCategory;
      expect(diagnostics.map((d) => [d.code, d.category, d.start])).toEqual([
        [9999, Warning, at],
        // `compileWarning` gives `undefined`.
        [2869, Error, at],
        [2345, Error, at],
      ]);
      expect(files).toEqual([]);
    });
  });

  describe("declarations keep an @opaque type the source infers", () => {
    it.skipIf(!hasBuild)("typesugar build", () => {
      const dir = makeProject(
        { declaration: true, outDir: "out" },
        { "src/index.ts": OPAQUE, "src/unnamed.ts": OPAQUE_UNNAMED }
      );
      const { status, output } = runCli(["build"], dir);
      expect(output).toBe("");
      expect(status).toBe(0);
      expectOpaqueDeclarations(read(dir, "out/index.d.ts"), read(dir, "out/unnamed.d.ts"));
      // The JavaScript is still erased.
      expect(read(dir, "out/index.js")).toContain("export const a = 3;");
    });

    it("emitDeclarations() (tsup's withTypesugar dts)", () => {
      const dir = makeProject({}, { "src/index.ts": OPAQUE, "src/unnamed.ts": OPAQUE_UNNAMED });
      const result = emitDeclarations({ cwd: dir, declarationDir: "dts" });
      expect(result.diagnostics.map((d) => d.code)).toEqual([]);
      expectOpaqueDeclarations(read(dir, "dts/index.d.ts"), read(dir, "dts/unnamed.d.ts"));
    });
  });
});

describe.each(COMPILERS)("removeComments and the @impl tags (TS9013), with %s", (_, isWith7) => {
  beforeAll(() => {
    has7 = isWith7;
  });

  const INSTANCES = {
    "src/a.ts": `import type { Clone, Eq } from "@typesugar/std";
import { derived } from "typesugar";
/** @derive(Eq) */
export interface Money { cents: number }
const eqDay: Eq<Date> = { equals: (a, b) => +a === +b, notEquals: (a, b) => +a !== +b };
/** @impl */
const eqTime: Eq<Date> = eqDay;
export { eqTime as eqHour };
export const cloneMoney = derived<Clone<Money>>();
/** @impl */
const own: Eq<string[]> = { equals: () => true, notEquals: () => false };
export const usesOwn = own.equals([], []);
/** @impl */
export function eqBag<A>(E: Eq<A>): Eq<Set<A>> {
  return { equals: () => true, notEquals: () => false };
}
/** Says @impl, and isn't tagged. */
export const plain: Eq<number[]> = { equals: () => true, notEquals: () => false };
`,
    "src/index.ts": `export * from "./a.js";\n`,
  };
  const MESSAGE =
    "removeComments drops the @impl tags of 4 exported instances from the .d.ts files, ";
  const NOTES =
    "  = note: A project that installs this package won't find them\n" +
    "  = help: Turn removeComments off, and let the bundler or minifier remove comments from " +
    "the JavaScript";

  it("emitDeclarations() warns once, with their number", () => {
    const dir = makeProject({ removeComments: true }, INSTANCES);
    const result = emitDeclarations({ cwd: dir, declarationDir: "dts" });
    expect(read(dir, "dts/a.d.ts")).not.toContain("@impl");
    expect(result.errorCount).toBe(0);
    expect(result.diagnostics.map((d) => [d.code, d.category])).toEqual([
      [9013, ts.DiagnosticCategory.Warning],
    ]);
    const message = String(result.diagnostics[0].messageText);
    expect(message).toMatch(/(Money\.Eq|eqHour|cloneMoney|eqBag) first\n/);
    expect(message).toContain(MESSAGE);
    expect(message.endsWith(NOTES)).toBe(true);
  });

  it("doesn't warn without removeComments, nor without an exported instance", () => {
    const kept = makeProject({}, INSTANCES);
    const { diagnostics } = emitDeclarations({ cwd: kept, declarationDir: "dts" });
    expect(diagnostics.map((d) => d.code)).toEqual([]);
    expect(read(kept, "dts/a.d.ts").match(/@impl/g)?.length).toBeGreaterThanOrEqual(4);
    const none = makeProject({ removeComments: true }, { "src/index.ts": LIBRARY });
    expect(emitDeclarations({ cwd: none, declarationDir: "dts" }).diagnostics).toEqual([]);
  });

  it.skipIf(!hasBuild)("typesugar build warns, and check doesn't", () => {
    const dir = makeProject({ removeComments: true, declaration: true, outDir: "out" }, INSTANCES);
    const built = runCli(["build"], dir);
    expect(built.status).toBe(0);
    expect(built.output.match(/removeComments drops/g)).toHaveLength(1);
    expect(built.output).toContain(MESSAGE);
    expect(runCli(["check"], dir)).toEqual({ status: 0, output: "" });
  });
});
