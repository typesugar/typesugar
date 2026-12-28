/**
 * `typesugar watch` reports in every cycle what `typesugar check` would report
 * then: a macro's error stays until it is fixed, in its own file or in another,
 * and goes when it is. Agents and people read "Found 0 errors" as done.
 *
 * Each step edits a small project and compares the last cycle with a `check`
 * that starts afresh, under each way of emitting. Run as the built CLI.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { execFile, spawn, type ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { linkPackagesWith7 } from "./cli-project.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

const GUARD = `import "typesugar/required";\n`;
const POINT = `export interface Point {
  x: number;
}
`;
const INSTANCE = `/** @impl Named<Point> */
export const namedPoint: Named<Point> = { nameOf: (p) => String(p.x) };
`;
const FILES: Record<string, string> = {
  // A call that breaks a `requires`, found from a file two re-exports away.
  "clamp.ts": `${GUARD}import "@typesugar/contracts/syntax";
export function clamp(x: number, lo: number, hi: number): number {
  requires: { lo <= hi; }
  return Math.min(Math.max(x, lo), hi);
}
`,
  "more.ts": `export * from "./clamp.js";\nexport * from "./point.js";\n`,
  "index.ts": `export * from "./more.js";\n`,
  "call.ts": `import { clamp } from "./index.js";
export const broken = (x: number): number => clamp(x, 100, 0);
`,
  "expected.ts": `import { clamp } from "./index.js";
// @ts-expect-error: on purpose
export const broken = (x: number): number => clamp(x, 100, 0);
`,
  // An instance that the type's own file has to provide.
  "point.ts": POINT,
  "named.ts": `${GUARD}/** @typeclass */
export interface Named<A> {
  nameOf(a: A): string;
}
`,
  "name.ts": `${GUARD}import { summon } from "typesugar";
import type { Named } from "./named.js";
import type { Point } from "./index.js";
export const nameOf = (a: Point): string => summon<Named<Point>>().nameOf(a);
`,
  // A condition that changes something, and an error of TypeScript's own.
  "impure.ts": `${GUARD}import "@typesugar/contracts/syntax";
export function next(xs: number[]): number {
  requires: { xs.pop() === 1; }
  return xs.length;
}
`,
  "plain.ts": "export const plain = 1;\n",
};

interface Report {
  /** `file(line,column) TScode`, or the code of one without a place, sorted; errors and warnings. */
  readonly found: readonly string[];
  readonly errors: number;
}

const codes = ({ found }: Report): string[] => found.map((f) => f.replace(/\(.*\)/, ""));

let dir: string;
/** Whose checker the macros of the watch ask. `check`, which it is compared with, has TypeScript 6's. */
let checker: "built-in" | "project";
const at = (name: string): string => path.join(dir, "src", name);
const write = (name: string, text: string): void => fs.writeFileSync(at(name), text);

/** Without `with7`, on this repo's TypeScript. */
function begin(
  options: Record<string, unknown>,
  { proveAtCompileTime = true, with7 = false, asks7 = false, files = FILES } = {}
): void {
  checker = asks7 ? "project" : "built-in";
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-watch-errors-")));
  const nodeModules = path.resolve(pkgRoot, "..", "..", "node_modules");
  if (with7 || asks7) linkPackagesWith7(dir);
  else fs.symlinkSync(nodeModules, path.join(dir, "node_modules"), "dir");
  const compilerOptions = {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    types: ["node"],
    rootDir: "src",
    outDir: "out",
    ...options,
  };
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["src"] })
  );
  fs.writeFileSync(
    path.join(dir, ".typesugarrc.json"),
    JSON.stringify({ contracts: { proveAtCompileTime } })
  );
  fs.mkdirSync(path.join(dir, "src"));
  for (const [name, text] of Object.entries(files)) write(name, text);
}

function reportIn(output: string): Report {
  const found: string[] = [];
  let errors = 0;
  for (const line of output.split("\n")) {
    const m = /^(?:(.+?)\((\d+),(\d+)\): )?(error|warning) TS(\d+)/.exec(line);
    if (!m) continue;
    const place = m[1] === undefined ? "" : `${path.basename(m[1])}(${m[2]},${m[3]}) `;
    found.push(`${place}TS${m[5]}`);
    if (m[4] === "error") errors++;
  }
  return { found: found.sort(), errors };
}

const checked = new Map<string, Promise<Report>>();
/** What is written or installed, and not the project's. */
const NOT_FILES = ["node_modules", "out", "info.json"];
/** The project's files, with their texts. */
function filesIn(folder: string): [string, string][] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (NOT_FILES.includes(entry.name)) return [];
    const file = path.join(folder, entry.name);
    return entry.isFile() ? [[file, fs.readFileSync(file, "utf8")]] : filesIn(file);
  });
}
/** What `typesugar check` finds in the files as they are; each state of a project is checked once. */
function check(...args: string[]): Promise<Report> {
  const key = JSON.stringify([args, filesIn(dir)]);
  let report = checked.get(key);
  if (!report) {
    report = new Promise((resolve) =>
      execFile(
        process.execPath,
        [cliPath, "check", ...args],
        { cwd: dir, env: { ...process.env, TYPESUGAR_CHECKER: "built-in" } },
        (_, stdout, stderr) => resolve(reportIn(stdout + stderr))
      )
    );
    checked.set(key, report);
  }
  return report;
}

const SUMMARY = /Found (\d+) errors?\. Watching for file changes\./;
/**
 * Where folders can't be watched recursively (Linux), TypeScript sees that a file went before
 * it lists the folder again. The cycle between says this; the one that counts comes after it.
 */
const IS_GONE = /^error TS6053: File '.*' not found\.$/m;
const lastCycle = (output: string): string => output.split(/File change detected/).pop()!;

class Watch {
  private readonly child: ChildProcess;
  /** Its output and errors, in the order of writing: from two pipes, one can come late on Windows. */
  private readonly log = `${dir}.log`; // Not in the folder, which it watches.
  private read: number;
  constructor(args: readonly string[] = [], node: readonly string[] = []) {
    const log = fs.openSync(this.log, "a");
    this.read = fs.fstatSync(log).size;
    this.child = spawn(process.execPath, [...node, cliPath, "watch", ...args], {
      cwd: dir,
      env: { ...process.env, TYPESUGAR_CHECKER: checker },
      stdio: ["ignore", log, log],
    });
    fs.closeSync(log);
  }

  /** What it has written since the last report. */
  private get output(): string {
    return fs.readFileSync(this.log).subarray(this.read).toString();
  }

  /** The last cycle's report, once a cycle has ended and no other begins. */
  async settled(): Promise<Report> {
    let seen = "";
    for (let i = 0; i < 150; i++) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      const hasEnded = SUMMARY.test(seen.trimEnd().split("\n").pop()!);
      const { output } = this;
      if (output === seen && hasEnded && !IS_GONE.test(lastCycle(seen))) break;
      seen = output;
    }
    this.read += Buffer.byteLength(seen);
    const cycle = lastCycle(seen);
    const summary = SUMMARY.exec(cycle);
    expect(summary, seen).not.toBeNull();
    const report = reportIn(cycle);
    // The last line counts the errors above it.
    expect(Number(summary![1]), cycle).toBe(report.errors);
    return report;
  }

  /** Its report, which has to be what `check` finds. */
  async asCheck(...args: string[]): Promise<Report> {
    const [report, fresh] = await Promise.all([this.settled(), check(...args)]);
    expect(report).toEqual(fresh);
    return report;
  }

  /** The same, with these errors: each as `file TScode`. */
  async expect(expected: string[], ...args: string[]): Promise<Report> {
    const report = await this.asCheck(...args);
    expect(codes(report)).toEqual(expected);
    return report;
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = new Promise((resolve) => this.child.once("exit", resolve));
    this.child.kill();
    await exited;
  }
}

/** A macro package in the project's folder, for a label `ten` whose block is worth 10. */
function writeLabelPackage(name: string): void {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder);
  const macros = { macros: "./macros.cjs" };
  const texts = {
    "package.json": JSON.stringify({ name, types: "./index.d.ts", typesugar: macros }),
    "index.d.ts": `/** @syntax-labels ten */
export declare const marker: true;
export declare const ten: 1;
`,
    "macros.cjs": `const expandExpression = ({ factory }) => factory.createNumericLiteral(10);
exports.__typesugar_macros__ = [{ kind: "labeled-block", name: "ten", module: "${name}", label: "ten", syntaxModule: "${name}", description: "", expandExpression }];
`,
  };
  for (const [file, text] of Object.entries(texts)) fs.writeFileSync(path.join(folder, file), text);
}

let watch: Watch | undefined;
afterEach(async () => {
  await watch?.stop();
  watch = undefined;
  // Windows keeps the folder of a process for a moment after it has ended.
  for (const at of [dir, `${dir}.log`]) {
    fs.rmSync(at, { recursive: true, force: true, maxRetries: 10 });
  }
});

/**
 * A project whose `use.ts` has a macro call that becomes `(null! as import("../gen/hidden").H)`.
 * Nothing else leads to `gen`. Its files are `gen`, and `deep.ts`.
 */
function beginWithHidden(gen: Record<string, string>, typescript: Typescript): void {
  begin({ noEmit: true, rootDir: "." }, { ...typescript, files: {} });
  const writeAll = (folder: string, texts: Record<string, string>): void => {
    fs.mkdirSync(path.join(dir, folder));
    for (const [name, text] of Object.entries(texts)) {
      fs.writeFileSync(path.join(dir, folder, name), text);
    }
  };
  const exports = {
    ".": { types: "./index.d.ts" },
    "./macros": "./macros.cjs",
    "./package.json": "./package.json",
  };
  writeAll("node_modules/typed", {
    "package.json": JSON.stringify({
      name: "typed",
      version: "1.0.0",
      typesugar: { macros: "./macros" },
      exports,
    }),
    "index.d.ts": "export declare function typed(): any;\n",
    "macros.cjs": `const ts = require("typescript"), f = ts.factory;
const type = f.createImportTypeNode(f.createLiteralTypeNode(f.createStringLiteral("../gen/hidden")), undefined, f.createIdentifier("H"));
const expand = () => f.createParenthesizedExpression(f.createAsExpression(f.createNonNullExpression(f.createNull()), type));
exports.__typesugar_macros__ = [{ kind: "expression", name: "typed", module: "typed", description: "", expand }];
`,
  });
  fs.writeFileSync(
    path.join(dir, ".typesugarrc.json"),
    JSON.stringify({ security: { allowedMacroPackages: ["typed"] } })
  );
  writeAll("gen", gen);
  write("use.ts", `${GUARD}import { typed } from "typed";\nexport const s: string = typed().v;\n`);
  write("deep.ts", "export type D = string;\n");
}

const CALL = "call.ts TS9901";
const NAME = "name.ts TS9001";
const IMPURE = "impure.ts TS9999";
/** The JavaScript written so far, by file name. */
const outputs = (): Record<string, string> => {
  const out = path.join(dir, "out");
  const names = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith(".js")) : [];
  return Object.fromEntries(names.map((f) => [f, fs.readFileSync(path.join(out, f), "utf8")]));
};

type Typescript = { with7: true } | { asks7: true };
const MODES: Array<[string, Record<string, unknown>, string[], Typescript?]> = [
  ["that emits", {}, []],
  ["with isolatedModules", { isolatedModules: true }, []],
  ["with noEmit", { noEmit: true }, []],
  ["with emitDeclarationOnly", { declaration: true, emitDeclarationOnly: true }, []],
  ["with noEmitOnError", { noEmitOnError: true }, []],
  ["with incremental", { incremental: true, tsBuildInfoFile: "info.json" }, []],
  ["with --check=expanded", {}, ["--check=expanded"]],
  ["with --check=expanded and noEmitOnError", { noEmitOnError: true }, ["--check=expanded"]],
  ["with TypeScript 7.1", { declaration: true }, [], { with7: true }],
  ["with TypeScript 7.1 and noEmit", { noEmit: true }, [], { with7: true }],
  ["with TypeScript 7.1 and noEmitOnError", { noEmitOnError: true }, [], { with7: true }],
  ["whose macros ask TypeScript 7.1", { declaration: true }, [], { asks7: true }],
  ["whose macros ask TypeScript 7.1, with noEmit", { noEmit: true }, [], { asks7: true }],
  [
    "whose macros ask TypeScript 7.1, going on from a .tsbuildinfo",
    { incremental: true, tsBuildInfoFile: "info.json" },
    [],
    { asks7: true },
  ],
];

describe.runIf(hasBuild)("typesugar watch reports what check would", () => {
  it.each([
    { args: [] },
    { args: ["--strict"] },
    { args: [], with7: true },
    { args: [], asks7: true },
  ])(
    "in the source of a linked package: %j",
    async ({ args, ...typescript }: { args: string[]; with7?: boolean; asks7?: boolean }) => {
      begin({ noUnusedLocals: true }, { ...typescript, files: {} });
      const lib = path.join(dir, "lib");
      fs.mkdirSync(lib);
      fs.mkdirSync(at("node_modules"));
      fs.symlinkSync(lib, at("node_modules/lib"), "dir");
      const text = `${GUARD}import "@typesugar/std/syntax/do";
import { summon } from "typesugar";
import { Eq } from "@typesugar/std";
/** @derive(Eq) */
${POINT}export const origin: Point = { x: 0 };
export const list = seq: { a << [1, 2] } yield: { a + 1 };
export const isSame = summon<Eq<Point>>().equals(origin, origin);
`;
      fs.writeFileSync(path.join(lib, "index.ts"), text);
      write("app.ts", `export { isSame } from "lib";\n`);
      watch = new Watch(args);
      await watch.expect([]);
      const broken = `${text}export const wrong: string = 1;\nsummon<Eq<RegExp>>();\n`;
      fs.writeFileSync(path.join(lib, "index.ts"), broken);
      await watch.expect(["index.ts TS2322", "index.ts TS9001"]);
      write("app.ts", `export { list } from "lib";\n`);
      await watch.expect(["index.ts TS2322", "index.ts TS9001"]);
      fs.writeFileSync(path.join(lib, "index.ts"), text);
      await watch.expect([]);
    },
    120_000
  );

  it.each([
    ["at once, where a file imports it", `import "money";\n`, ["other.ts TS2882"], false],
    ["at the next edit, where none does", "export {};\n", [], true],
  ])(
    "where the project gets a link that only a package had: %s",
    async (_, other, errors, isEdited) => {
      begin({}, { files: {} });
      const folderOf = (name: string): string => at(`node_modules/.store/${name}/node_modules`);
      const put = (name: string, text: string): void => {
        const folder = path.join(folderOf(name), name);
        fs.mkdirSync(folder, { recursive: true });
        const manifest = JSON.stringify({ name, types: "i.d.ts" });
        fs.writeFileSync(path.join(folder, "package.json"), manifest);
        fs.writeFileSync(path.join(folder, "i.d.ts"), text);
      };
      const link = (name: string, folder: string): void =>
        fs.symlinkSync(path.join(folderOf(name), name), path.join(folder, name), "junction");
      put(
        "money",
        `/** @typeclass */
export interface Label<A> { of(a: A): string }
/** @impl Label<string> */
export declare const plain: Label<string>;
`
      );
      put("till", `export type { Label } from "money";\n`);
      link("money", folderOf("till"));
      link("till", at("node_modules"));
      write(
        "main.ts",
        `${GUARD}import { summon } from "typesugar";
import type { Label } from "till";
export const label = summon<Label<string>>();
`
      );
      write("other.ts", other);
      watch = new Watch();
      await watch.expect(["main.ts TS9001", ...errors]);
      link("money", at("node_modules"));
      checked.clear(); // It doesn't look at `node_modules`.
      if (isEdited) write("other.ts", `${other}// edited\n`);
      await watch.expect([]);
      expect(outputs()["main.js"]).toContain("label = plain");
    },
    60_000
  );

  it("where only another file imports the package that has the instance (PEP-073)", async () => {
    begin({});
    for (const name of Object.keys(FILES)) fs.rmSync(at(name));
    const lib = path.join(dir, "lib");
    const inLib = (name: string, text: string): void =>
      fs.writeFileSync(path.join(lib, name), text);
    fs.mkdirSync(lib);
    fs.mkdirSync(at("node_modules"));
    fs.symlinkSync(lib, at("node_modules/lib"), "dir");
    const exports = { ".": "./index.ts", "./tc": "./tc.ts" };
    inLib("package.json", JSON.stringify({ name: "lib", type: "module", exports }));
    inLib("tc.ts", `${GUARD}/** @typeclass */ export interface Label<A> { of(): string }\n`);
    const plain = (tag: string): string =>
      `${GUARD}${tag}export const plain: import("./tc.js").Label<string> = { of: () => "" };\n`;
    inLib("index.ts", plain("/** @impl */ "));
    write(
      "main.ts",
      `${GUARD}import { summon } from "typesugar";
import type { Label } from "lib/tc";
export const label = summon<Label<string>>();
`
    );
    write("other.ts", "export const z = 1;\n");
    watch = new Watch();
    const step = async (expected: string[]): Promise<void> => {
      const [report, fresh] = await Promise.all([watch!.settled(), check()]);
      expect(codes(report)).toEqual(expected);
      expect(report).toEqual(fresh);
      checked.clear();
    };
    await step(["main.ts TS9001"]);
    write("other.ts", 'export * from "lib";\n');
    await step([]);
    expect(outputs()["main.js"]).toContain("label = plain");
    inLib("index.ts", plain(""));
    await step(["main.ts TS9001"]);
    inLib("index.ts", plain("/** @impl */ "));
    await step([]);
    write("other.ts", "export const z = 1;\n");
    await step(["main.ts TS9001"]);
  }, 60_000);

  it("where only another file imports a package that has the same method (PEP-073)", async () => {
    begin({});
    for (const name of Object.keys(FILES)) fs.rmSync(at(name));
    const pretty = at("node_modules/pretty");
    fs.mkdirSync(pretty, { recursive: true });
    const manifest = { name: "pretty", version: "1.0.0", types: "index.d.ts" };
    fs.writeFileSync(path.join(pretty, "package.json"), JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(pretty, "index.d.ts"),
      `/** @typeclass */ export interface Pretty<A> { show(a: A): string }
/** @impl */ export declare const prettyNumber: Pretty<number>;
export declare const other: number;
`
    );
    const main = (imports: string): string =>
      `${GUARD}import { extend } from "typesugar";\n${imports}export const text = extend(5).show();\n`;
    const b = 'export { other } from "pretty";\n';
    write("main.ts", main(""));
    write("b.ts", b);
    watch = new Watch();
    const step = async (expected: string[]): Promise<void> => {
      const [report, fresh] = await Promise.all([watch!.settled(), check()]);
      expect(codes(report)).toEqual(expected);
      expect(report).toEqual(fresh);
      checked.clear();
      if (expected.length === 0) expect(outputs()["main.js"]).toContain("showNumber.show(5)");
    };
    await step([]);
    write("main.ts", main('import "pretty";\n'));
    await step(["main.ts TS9999"]);
    write("main.ts", main(""));
    await step([]);
    fs.rmSync(at("b.ts"));
    await step([]);
    write("b.ts", b);
    await step([]);
  }, 60_000);

  it("where another file has the instance that a module exports by name (PEP-073)", async () => {
    begin({});
    for (const name of Object.keys(FILES)) fs.rmSync(at(name));
    const caseless = (tag: string): string =>
      `${GUARD}import type { Eq } from "typesugar";
${tag}export const caseless: Eq<string> = { equals: () => true, notEquals: () => false };
`;
    write("deep.ts", caseless("/** @impl */ "));
    write("instances.ts", 'export { caseless } from "./deep.js";\n');
    write(
      "main.ts",
      `${GUARD}import { summon, type Eq } from "typesugar";
import { caseless } from "./instances.js";
void caseless;
export const eq = summon<Eq<string>>();
`
    );
    watch = new Watch();
    const step = async (expected: string[], used: string): Promise<void> => {
      const [report, fresh] = await Promise.all([watch!.settled(), check()]);
      expect(codes(report)).toEqual(expected);
      expect(report).toEqual(fresh);
      expect(outputs()["main.js"]).toContain(`eq = ${used}`);
    };
    await step([], "caseless");
    write("deep.ts", caseless(""));
    await step(["main.ts TS9054"], "eqString");
    write("deep.ts", caseless("/** @impl */ "));
    await step([], "caseless");
  }, 60_000);

  it("after files are gone or back, when the system says nothing of their folder", async () => {
    begin({ noEmit: true });
    // macOS can lose that, for a folder that is watched while the watchers of others begin or stop.
    const silent = path.join(dir, "silent.cjs");
    const text = `const fs = require("node:fs"), { watch } = fs;
fs.watch = (at, options, ...rest) =>
  fs.statSync(at).isDirectory() ? watch(at, options, () => {}) : watch(at, options, ...rest);`;
    fs.writeFileSync(silent, text);
    watch = new Watch([], ["--require", silent]);
    expect(codes(await watch.settled())).toEqual([CALL, IMPURE, NAME]);
    fs.renameSync(at("call.ts"), at("again.ts"));
    expect(codes(await watch.settled())).toEqual(["again.ts TS9901", IMPURE, NAME]);
    fs.rmSync(at("again.ts"));
    fs.rmSync(at("name.ts"));
    expect(codes(await watch.settled())).toEqual([IMPURE]);
    write("name.ts", FILES["name.ts"]);
    expect(codes(await watch.settled())).toEqual([IMPURE, NAME]);
  }, 120_000);

  it.each(MODES)(
    "in a project %s",
    async (_, options, args, typescript) => {
      begin(options, typescript);
      watch = new Watch(args);
      let before = outputs();
      const step = async (expected: string[]): Promise<void> => {
        const report = await watch!.expect(expected, ...args);
        if (options.noEmitOnError && report.errors > 0) expect(outputs()).toEqual(before);
        before = outputs();
      };
      await step([CALL, IMPURE, NAME]);

      // Another file changes: nothing is fixed.
      write("plain.ts", "export const plain = 2;\n");
      await step([CALL, IMPURE, NAME]);
      write("plain.ts", "export const plain: string = 2;\n");
      await step([CALL, IMPURE, NAME, "plain.ts TS2322"]);
      write("plain.ts", "export const plain = 3;\n");
      await step([CALL, IMPURE, NAME]);

      // The file with the error gets another name, or goes.
      fs.renameSync(at("call.ts"), at("again.ts"));
      await step(["again.ts TS9901", IMPURE, NAME]);
      fs.rmSync(at("impure.ts"));
      await step(["again.ts TS9901", NAME]);

      // The cause goes, two re-exports away, and comes back.
      write("point.ts", `${GUARD}import type { Named } from "./named.js";\n${POINT}${INSTANCE}`);
      await step(["again.ts TS9901"]);
      write("point.ts", POINT);
      await step(["again.ts TS9901", NAME]);
      fs.rmSync(at("name.ts"));
      fs.rmSync(at("again.ts"));
      // The one error left is accepted, so it holds no output back.
      await step([]);
      const writesCode = !options.noEmit && !options.emitDeclarationOnly;
      if (writesCode) {
        const names = ["clamp.js", "expected.js", "index.js", "more.js", "plain.js", "point.js"];
        expect(Object.keys(outputs())).toEqual(expect.arrayContaining(names));
        expect(outputs()["plain.js"]).toContain("plain = 3");
      }
      // Not what was held for a file that is gone since.
      if (options.noEmitOnError) expect(outputs()).not.toHaveProperty(["call.js"]);

      // Without the condition, what accepted the error is one.
      write("clamp.ts", FILES["clamp.ts"].replace(/ {2}requires.*\n/, ""));
      await step(["expected.ts TS2578"]);
      fs.rmSync(at("expected.ts"));
      await step([]);
      if (writesCode) expect(outputs()["clamp.js"]).not.toContain("PreconditionError");
    },
    180_000
  );

  /** What an edit can change in files that it isn't in: the answers kept for those have to go. */
  it.each([{ with7: true as const }, { asks7: true as const }])(
    "after edits that other files see: %j",
    async (typescript) => {
      begin({ noEmit: true, lib: ["ES2022"], types: [] }, { ...typescript, files: {} });
      const app = `${GUARD}import { summon, type Eq } from "typesugar";
import type { Shape } from "./shape";
export const same = summon<Eq<Shape>>();
`;
      const shape = `${GUARD}import type { Eq } from "typesugar";\n/** @derive(Eq) */\nexport interface Shape { x: number }\n`;
      write("app.ts", app);
      write("alone.ts", `export const when = new Date(0).stamp;\nexport const all = [1].newest;\n`);
      fs.mkdirSync(at("shape"));
      write("shape/index.ts", shape);
      watch = new Watch();
      const STAMP = "alone.ts TS2339";
      await watch.expect([STAMP, STAMP]);

      // A script's globals, and those that a module adds.
      write("script.ts", "interface Date { stamp: number }\n");
      await watch.expect(["alone.ts TS2339"]);
      write("adds.ts", "export {};\ndeclare global { interface Array<T> { newest: T } }\n");
      await watch.expect([]);
      write("script.ts", "interface Date { stamp: number; stamp: string }\n");
      await watch.expect(["script.ts TS2300", "script.ts TS2300", "script.ts TS2717"]);
      fs.rmSync(at("script.ts"));
      await watch.expect([STAMP]);

      // `./shape` leads to another file, whose type has no instance.
      write("shape.ts", `export interface Shape { f: () => void; g: symbol }\n`);
      await watch.expect([STAMP, "app.ts TS9001"]);
      fs.rmSync(at("shape.ts"));
      await watch.expect([STAMP]);
      // The instance goes, and comes back.
      write("shape/index.ts", "export interface Shape { x: RegExp }\n");
      await watch.expect([STAMP, "app.ts TS9001"]);
      write("shape/index.ts", shape);
      await watch.expect([STAMP]);

      // Syntax that needs a global type the project's `lib` doesn't have.
      write("uses.ts", "export {};\n");
      await watch.expect([STAMP]);
      write(
        "uses.ts",
        "export function f(x: { [Symbol.dispose](): void }) { using é = x; return é; }\n"
      );
      await watch.expect(["TS2318", STAMP, "uses.ts TS2550"]);
    },
    90_000
  );

  it("only that TypeScript 7.1 couldn't answer a macro, and writes nothing, until an edit mends it", async () => {
    begin({}, { asks7: true });
    const spread = (result: string) => `${GUARD}import "@typesugar/contracts/syntax";
export function all(x: Set<number>): Set<number> {
  ensures: { [...${result}].every((v) => v > 0); }
  return x;
}
`;
    write("spread.ts", spread("result"));
    watch = new Watch();
    expect(await watch.settled()).toEqual({ found: ["TS9706"], errors: 1 });
    expect(outputs()).toEqual({});
    // Nor after an edit elsewhere: what the macro made without its answer isn't right by then.
    write("plain.ts", "export const plain = 2;\n");
    expect(await watch.settled()).toEqual({ found: ["TS9706"], errors: 1 });
    expect(outputs()).toEqual({});

    write("spread.ts", spread("(result as Set<number>)"));
    const mended = await watch.settled();
    expect(codes(mended)).toEqual(expect.arrayContaining([IMPURE, NAME]));
    expect(mended).toEqual(await check());
    expect(Object.keys(outputs())).toContain("spread.js");
  }, 60_000);

  it.each([{ with7: true as const }, { asks7: true as const }])(
    "after an edit to a file that only a macro's output imports: %j",
    async (typescript) => {
      const hidden = (type: string): string =>
        `import type { D } from "../src/deep";\nexport interface H { v: ${type} }\n`;
      beginWithHidden({}, typescript);
      const [file, moved] = ["hidden.ts", "hidden.d.ts"].map((name) => path.join(dir, "gen", name));
      watch = new Watch();
      const next = async (): Promise<string[]> => codes(await watch!.settled());
      expect(await next()).toEqual(["use.ts TS2307"]);
      fs.writeFileSync(file, hidden("D"));
      expect(await next()).toEqual([]);
      write("deep.ts", "export type D = number;\n");
      expect(await next()).toEqual(["use.ts TS2322"]);
      fs.writeFileSync(file, hidden("string"));
      expect(await next()).toEqual([]);
      fs.rmSync(file);
      expect(await next()).toEqual(["use.ts TS2307"]);
      fs.writeFileSync(moved, hidden("D"));
      expect(await next()).toEqual(["use.ts TS2322"]);
    },
    60_000
  );

  it.each([{}, { with7: true as const }, { asks7: true as const }])(
    "after an edit behind a module that only an @impl tag names: %j",
    async (typescript) => {
      begin({}, { ...typescript, files: {} });
      const base = (
        more: string
      ): string => `${GUARD}import type { Kind } from "@typesugar/type-system";
/** @typeclass */
export interface Base<F> {
  of<A>(a: A): Kind<F, A>;${more}
}
`;
      write("base.ts", base(""));
      write(
        "boxes.ts",
        `${GUARD}import type { Base } from "./base.js";
/** @typeclass */
export interface Boxes<F> extends Base<F> {}
`
      );
      write(
        "arrays.ts",
        `${GUARD}/** @impl import("./boxes.js").Boxes<Array> */
export const arrays = { of: <A>(a: A): A[] => [a] };
`
      );
      watch = new Watch();
      await watch.expect([]);
      write("base.ts", base("\n  size<A>(xs: Kind<F, A>): number;"));
      await watch.expect(["arrays.ts TS1360"]);
      write("base.ts", base(""));
      await watch.expect([]);
    },
    60_000
  );

  // What was found in a module's exports is kept while neither it nor what it sees changes.
  it("after edits beside and in a module with an instance", async () => {
    begin({}, { asks7: true, files: {} });
    write(
      "show.ts",
      `${GUARD}/** @typeclass */\nexport interface Show<A> { show(a: A): string }\n`
    );
    const shapes = (tag: string): string => `${GUARD}import type { Show } from "./show.js";
export interface Dot { x: number }
export const origin: Dot = { x: 0 };
/** ${tag} */
export const showDot = { show: (d: Dot): string => String(d.x) };
`;
    write("shapes.ts", shapes("@impl Show<Dot>"));
    const use = (more: string): string => `${GUARD}import { summon } from "typesugar";
import type { Show } from "./show.js";
import { origin, showDot, type Dot } from "./shapes.js";
export const text = summon<Show<Dot>>().show(origin);
export const other = showDot;${more}
`;
    write("use.ts", use(""));
    watch = new Watch();
    await watch.expect([]);
    write("use.ts", use("\nexport const one = 1;"));
    await watch.expect([]);
    write("shapes.ts", shapes("Shows a dot."));
    await watch.expect(["use.ts TS9001"]);
    write("use.ts", use(""));
    await watch.expect(["use.ts TS9001"]);
    write("shapes.ts", shapes("@impl Show<Dot>"));
    await watch.expect([]);
  }, 60_000);

  // Which files have such a call is kept while nothing they see changes.
  it("after edits that decide whether a method left in the expansion is an extension's", async () => {
    begin({}, { asks7: true, files: {} });
    const kind = (type: string): string => `export const kind: ${type} = null!;\n`;
    write("kind.ts", kind("{ told(): string }"));
    write(
      "told.ts",
      `declare global { interface String { told(): string } }
/** @extension */
export function told(self: string): string { return self; }
`
    );
    write(
      "use.ts",
      `${GUARD}import "@typesugar/std/syntax/do";
import { kind } from "./kind.js";
import { told } from "./told.js";
const list = seq: { a << [kind] } yield: { a };
export const texts = list.map((a) => a.told());
export const text = told("a");
`
    );
    write("beside.ts", "export const beside = 1;\n");
    watch = new Watch();
    await watch.expect([]);
    write("beside.ts", "export const beside = 2;\n");
    await watch.expect([]);
    write("kind.ts", kind("string"));
    await watch.expect(["use.ts TS2339"]);
    write("beside.ts", "export const beside = 3;\n");
    await watch.expect(["use.ts TS2339"]);
    write("kind.ts", kind("{ told(): string }"));
    await watch.expect([]);
  }, 60_000);

  // The method's file doesn't see the package's entry, which decides what can be imported from it.
  it.each([
    { equals: "E: Eq<A> = implicit()" },
    { equals: "E: Eq<A> = implicit()", asks7: true as const },
    { equals: "E?: Eq<A>" },
  ])(
    "after a linked package exports the function of an @opaque method, or doesn't any more: %j",
    async ({ equals, ...typescript }) => {
      begin({}, { ...typescript, files: {} });
      const lib = path.join(dir, "lib");
      fs.mkdirSync(lib);
      fs.mkdirSync(at("node_modules"));
      fs.symlinkSync(lib, at("node_modules/lib"), "dir");
      const inLib = (name: string, text: string): void =>
        fs.writeFileSync(path.join(lib, name), text);
      const exports = { ".": "./index.ts", "./make": "./make.ts" };
      inLib("package.json", JSON.stringify({ name: "lib", type: "module", exports }));
      inLib(
        "money.ts",
        `${GUARD}import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @opaque readonly A[] */
export interface Money<A> { total(x: A): boolean }
export function total<A>(self: Money<A>, x: A, ${equals}): boolean {
  return E !== undefined && E.equals(x, x);
}
`
      );
      inLib(
        "make.ts",
        `import type { Money } from "./money.js";
export const make = <A,>(...xs: A[]): Money<A> => xs as never;
`
      );
      inLib("index.ts", `export { type Money } from "./money.js";\n`);
      write("other.ts", `import type { Money } from "lib";\nexport type Other = Money<1>;\n`);
      write("made.ts", `import { make } from "lib/make";\nexport const made = make(1);\n`);
      write(
        "use.ts",
        `${GUARD}import { made } from "./made.js";\nexport const all = made.total(2);\n`
      );
      watch = new Watch();
      const step = async (canImport: boolean): Promise<void> => {
        const report = await watch!.asCheck();
        expect(report.errors === 0).toBe(canImport);
        expect(codes(report).includes("use.ts TS9999")).toBe(!canImport);
      };
      await step(false);
      inLib("index.ts", `export { type Money, total } from "./money.js";\n`);
      await step(true);
      inLib("index.ts", `export { type Money } from "./money.js";\n`);
      await step(false);
    },
    60_000
  );

  it("after another file's import says where an installed @opaque type's functions come from", async () => {
    begin({}, { files: {} });
    fs.mkdirSync(at("node_modules"));
    const install = (name: string, types: string): void => {
      const folder = at(`node_modules/${name}`);
      fs.mkdirSync(folder);
      const manifest = { name, version: "1.0.0", type: "module", types: "index.d.ts" };
      fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(manifest));
      fs.writeFileSync(path.join(folder, "index.d.ts"), types);
      fs.writeFileSync(path.join(folder, "index.js"), "");
    };
    install(
      "money",
      `/** @opaque number */
export interface Money { doubled(): number }
export declare function doubled(self: Money): number;
`
    );
    install("till", `import type { Money } from "money";\nexport declare const cash: Money;\n`);
    write("use.ts", `${GUARD}import { cash } from "till";\nexport const all = cash.doubled();\n`);
    const beside = (first: string): void => write("beside.ts", `${first}export const one = 1;\n`);
    beside("");
    watch = new Watch();
    const call = async (): Promise<string> => {
      await watch!.asCheck();
      return outputs()["use.js"];
    };
    expect(await call()).toContain("cash.doubled()");
    beside(`import "money";\n`);
    expect(await call()).toContain("doubled(cash)");
    beside("");
    expect(await call()).toContain("cash.doubled()");
  }, 60_000);

  it("after a module gives a label another name", async () => {
    begin({}, { files: {} });
    const labels = (name: string): void =>
      write(
        "labels.ts",
        `export { ${name}, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";\n`
      );
    labels("seq");
    write(
      "use.ts",
      `${GUARD}import { seq, flatMapArray, parCombineArray } from "./labels.js";
export const list = seq: { a << [1, 2] } yield: { a + 1 };
export const plain: string = 1;
`
    );
    watch = new Watch();
    await watch.expect(["use.ts TS2322"]);
    labels("par as seq");
    await watch.expect(["use.ts TS2322"]);
    labels("seq as other");
    // Without the label the text doesn't parse, and then TypeScript's watch says only that.
    expect(codes(await watch.settled())).toContain("use.ts TS1005");
    labels("seq");
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  it("after a module gives the label of a macro package that nothing has loaded yet", async () => {
    begin({}, { files: {} });
    writeLabelPackage("one");
    writeLabelPackage("two");
    write("labels.ts", `export { ten } from "../one/index.js";\n`);
    write(
      "use.ts",
      `${GUARD}import { ten } from "./labels.js";\nexport const n = ten: { 1; };\nexport const plain: string = 1;\n`
    );
    watch = new Watch();
    await watch.expect(["use.ts TS2322"]);
    write("labels.ts", `export { ten } from "../two/index.js";\n`);
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  it("after an edit behind a syntax module of the project", async () => {
    begin({}, { files: {} });
    const more = (label: string): void =>
      write(
        "more.ts",
        `export { ${label}, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";\n`
      );
    more("seq");
    write(
      "syntax.ts",
      `/** @syntax-labels letYield */\nexport const marker = true;\nexport * from "./more.js";\n`
    );
    write(
      "use.ts",
      `${GUARD}import "./syntax.js";\nexport const list = seq: { a << [1] } yield: { a };\nexport const plain: string = 1;\n`
    );
    watch = new Watch();
    await watch.expect(["use.ts TS2322"]);
    more("par");
    expect(codes(await watch.settled())).toContain("use.ts TS1005");
    more("seq");
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  // What is below such a block in a template only shows in the program with the rewritten text.
  const IN_TEMPLATE = `${GUARD}import { seq, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";
export const text = \`a\${seq: { a << [1, 2] } yield: { a }}b\`;
`;

  it("in a file whose import of a label only shows once another label is rewritten", async () => {
    begin({}, { files: {} });
    write(
      "use.ts",
      `${IN_TEMPLATE}import { seq as again } from "@typesugar/std/syntax/do";
export const list = again: { a << [1] } yield: { a };
export const plain: string = 1;
`
    );
    write("plain.ts", "export const n: string = 1;\n");
    watch = new Watch();
    await watch.expect(["plain.ts TS2322", "use.ts TS2322"]);
    write("plain.ts", "export const n = 1;\n");
    await watch.expect(["use.ts TS2322"]);
  }, 60_000);

  it("in a file that only a rewritten text imports, after an edit of that one", async () => {
    begin({ rootDir: "." }, { files: {} });
    write(
      "../lib.ts",
      `${GUARD}import { seq, flatMapArray, parCombineArray } from "@typesugar/std/syntax/do";
export const list = [seq: { a << [1, 2] } yield: { a }], plain: string = 1;
`
    );
    const use = `${IN_TEMPLATE}export * from "../lib.js";\n`;
    write("use.ts", use);
    watch = new Watch();
    await watch.expect(["lib.ts TS2322"]);
    write("use.ts", `${use}export const more = 1;\n`);
    await watch.expect(["lib.ts TS2322"]);
  }, 60_000);

  it("with a macro package that only a rewritten text imports", async () => {
    begin({ rootDir: "." }, { files: {} });
    writeLabelPackage("one");
    write("../lib.ts", `export { ten } from "./one/index.js";\n`);
    write("labels.ts", `${IN_TEMPLATE}export * from "../lib.js";\n`);
    write(
      "use.ts",
      `${GUARD}import { ten } from "./labels.js";\nexport const n = ten: { 1; };\nexport const plain: string = 1;\n`
    );
    write("plain.ts", "export const n = 1;\n");
    watch = new Watch();
    await watch.expect(["use.ts TS2322"]);
    write("plain.ts", "export const n: string = 1;\n");
    await watch.expect(["plain.ts TS2322", "use.ts TS2322"]);
  }, 60_000);

  it.each([{ asks7: false }, { asks7: true }])(
    "after a setting that decides how a file with a label is parsed: %j",
    async (typescript) => {
      begin({ jsx: "react" }, { files: {}, ...typescript });
      write(
        "list.tsx",
        `${GUARD}import { seq } from "@typesugar/std/syntax/do";
declare const React: any;
declare global { namespace JSX { interface IntrinsicElements { div: object } } }
export const list = seq: { a << [1, 2] } yield: { a + 1 };
export const div = <div />;
export const plain: string = 1;
`
      );
      watch = new Watch();
      await watch.expect(["list.tsx TS2322"]);
      const config = path.join(dir, "tsconfig.json");
      const text = fs.readFileSync(config, "utf8");
      fs.writeFileSync(config, text.replace('"react"', '"react-jsx"'));
      expect(codes(await watch.asCheck())).not.toEqual([]);
      write("plain.ts", "export const n: string = 1;\n");
      expect(codes(await watch.asCheck())).toContain("plain.ts TS2322");
    },
    60_000
  );

  // The contracts package stays loaded, and only a name that some macro has would say so.
  it("after an edit that drops the import of a macro an inlined method uses", async () => {
    begin({}, { files: {} });
    const rest = `/** @typeclass */
interface Add<A> {
  add(a: A, b: A): A;
}
class Money {
  constructor(readonly cents: number) {}
}
/** @impl Add<Money> */
const addMoney: Add<Money> = {
  add: (a, b) => {
    requires(b.cents > 0, "nothing to add");
    return new Money(a.cents + b.cents);
  },
};
export const total = (a: Money, b: Money) => addMoney.add(a, b);
`;
    write("money.ts", `${GUARD}import { requires } from "@typesugar/contracts";\n${rest}`);
    watch = new Watch();
    expect(codes(await watch.settled())).toEqual([]);
    write("money.ts", `${GUARD}${rest}`);
    await watch.expect(["money.ts TS2552"]);
  }, 60_000);

  it.each([{}, { with7: true as const }, { asks7: true as const }])(
    "after an edit to a typeclass that only an @impl tag elsewhere names: %j",
    async (typescript) => {
      begin({}, { ...typescript, files: {} });
      const typeclass = (name: string): string =>
        `${GUARD}/** @typeclass */\nexport interface ${name}<A> { show(a: A): string }\n`;
      write("tc.ts", typeclass("Show"));
      write(
        "shapes.ts",
        `${GUARD}export interface Dot { x: number }
export const origin: Dot = { x: 0 };
/** @impl import("./tc.js").Show<Dot> */
export const showDot = { show: (d: Dot) => "dot " + d.x };
`
      );
      write(
        "use.ts",
        `${GUARD}import { origin, showDot } from "./shapes.js";\nexport const text = origin.show();\nexport { showDot };\n`
      );
      watch = new Watch();
      const step = async (expected: string[]): Promise<void> => {
        // Without the warnings that the instance is skipped: `check` prints one of them otherwise.
        const errors = (report: Report) => codes(report).filter((c) => !c.endsWith("TS9999"));
        const [report, fresh] = await Promise.all([watch!.settled(), check()]);
        expect(errors(report)).toEqual(expected);
        expect(errors(fresh)).toEqual(expected);
      };
      await step([]);
      write("tc.ts", typeclass("Display"));
      await step(["use.ts TS2339"]);
      write("tc.ts", typeclass("Show"));
      await step([]);
    },
    60_000
  );

  it.each([true, false])(
    "in a process that goes on from a .tsbuildinfo (contracts proved: %s)",
    async (proved) => {
      begin({ incremental: true, tsBuildInfoFile: "info.json" }, { proveAtCompileTime: proved });
      for (const _ of [1, 2]) {
        watch = new Watch();
        const report = await watch.settled();
        expect(codes(report)).toEqual(expect.arrayContaining([IMPURE, NAME]));
        expect(report).toEqual(await check());
        await watch.stop();
      }
    },
    60_000
  );
});
