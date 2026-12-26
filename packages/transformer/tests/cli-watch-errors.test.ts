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
  /** `file(line,column) TScode`, sorted; errors and warnings. */
  readonly found: readonly string[];
  readonly errors: number;
}

let dir: string;
const at = (name: string): string => path.join(dir, "src", name);
const write = (name: string, text: string): void => fs.writeFileSync(at(name), text);

/** Without `with7`, on this repo's TypeScript. */
function begin(
  options: Record<string, unknown>,
  { proveAtCompileTime = true, with7 = false } = {}
): void {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-watch-errors-")));
  const nodeModules = path.resolve(pkgRoot, "..", "..", "node_modules");
  if (with7) linkPackagesWith7(dir);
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
  for (const [name, text] of Object.entries(FILES)) write(name, text);
}

function reportIn(output: string): Report {
  const found: string[] = [];
  let errors = 0;
  for (const line of output.split("\n")) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) TS(\d+)/.exec(line);
    if (!m) continue;
    found.push(`${path.basename(m[1])}(${m[2]},${m[3]}) TS${m[5]}`);
    if (m[4] === "error") errors++;
  }
  return { found: found.sort(), errors };
}

const checked = new Map<string, Promise<Report>>();
/** What `typesugar check` finds in the files as they are; each state of a project is checked once. */
function check(...args: string[]): Promise<Report> {
  const names = fs.readdirSync(path.join(dir, "src")).sort();
  const files = names.filter((f) => f.endsWith(".ts"));
  const key = JSON.stringify([dir, args, files.map((f) => [f, fs.readFileSync(at(f), "utf8")])]);
  let report = checked.get(key);
  if (!report) {
    report = new Promise((resolve) =>
      execFile(process.execPath, [cliPath, "check", ...args], { cwd: dir }, (_, stdout, stderr) =>
        resolve(reportIn(stdout + stderr))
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
  constructor(...args: string[]) {
    const log = fs.openSync(this.log, "a");
    this.read = fs.fstatSync(log).size;
    this.child = spawn(process.execPath, [cliPath, "watch", ...args], {
      cwd: dir,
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

  async stop(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = new Promise((resolve) => this.child.once("exit", resolve));
    this.child.kill();
    await exited;
  }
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
function beginWithHidden(gen: Record<string, string>, ...typescript: BeginWith): void {
  begin({ noEmit: true, rootDir: "." }, ...typescript);
  for (const name of Object.keys(FILES)) fs.rmSync(at(name));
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
type BeginWith = [NonNullable<Parameters<typeof begin>[1]>];

const codes = ({ found }: Report): string[] => found.map((f) => f.replace(/\(.*\)/, ""));
const CALL = "call.ts TS9901";
const NAME = "name.ts TS9001";
const IMPURE = "impure.ts TS9999";
/** The JavaScript written so far, by file name. */
const outputs = (): Record<string, string> => {
  const out = path.join(dir, "out");
  const names = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith(".js")) : [];
  return Object.fromEntries(names.map((f) => [f, fs.readFileSync(path.join(out, f), "utf8")]));
};

const MODES: Array<[string, Record<string, unknown>, string[], { with7: true }?]> = [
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
];

describe.runIf(hasBuild)("typesugar watch reports what check would", () => {
  it.each([{ args: [] }, { args: ["--strict"] }, { args: [], with7: true }])(
    "in the source of a linked package: %j",
    async ({ args, with7 }: { args: string[]; with7?: boolean }) => {
      begin({ noUnusedLocals: true }, { with7 });
      for (const name of Object.keys(FILES)) fs.rmSync(at(name));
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
      watch = new Watch(...args);
      const step = async (expected: string[]): Promise<void> => {
        const [report, fresh] = await Promise.all([watch!.settled(), check(...args)]);
        expect(codes(report)).toEqual(expected);
        expect(report).toEqual(fresh);
        checked.clear(); // it is kept for the files of `src`
      };
      await step([]);
      const broken = `${text}export const wrong: string = 1;\nsummon<Eq<RegExp>>();\n`;
      fs.writeFileSync(path.join(lib, "index.ts"), broken);
      await step(["index.ts TS2322", "index.ts TS9001"]);
      write("app.ts", `export { list } from "lib";\n`);
      await step(["index.ts TS2322", "index.ts TS9001"]);
      fs.writeFileSync(path.join(lib, "index.ts"), text);
      await step([]);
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

  it.each(MODES)(
    "in a project %s",
    async (_, options, args, typescript) => {
      begin(options, typescript);
      watch = new Watch(...args);
      let before = outputs();
      const step = async (expected: string[]): Promise<void> => {
        const [report, fresh] = await Promise.all([watch!.settled(), check(...args)]);
        expect(codes(report)).toEqual(expected);
        expect(report).toEqual(fresh);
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

  it("after an edit to a file that only a macro's output imports", async () => {
    const hidden = (type: string): string =>
      `import type { D } from "../src/deep";\nexport interface H { v: ${type} }\n`;
    beginWithHidden({}, { with7: true });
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
  }, 60_000);

  it.each([{}, { with7: true as const }])(
    "after an edit behind a module that only an @impl tag names: %j",
    async (typescript) => {
      begin({}, typescript);
      for (const name of Object.keys(FILES)) fs.rmSync(at(name));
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
      const step = async (expected: string[]): Promise<void> => {
        const [report, fresh] = await Promise.all([watch!.settled(), check()]);
        expect(report).toEqual(fresh);
        expect(codes(report)).toEqual(expected);
      };
      await step([]);
      write("base.ts", base("\n  size<A>(xs: Kind<F, A>): number;"));
      await step(["arrays.ts TS1360"]);
      write("base.ts", base(""));
      await step([]);
    },
    60_000
  );

  it.each([{}, { with7: true as const }])(
    "after an edit to a typeclass that only an @impl tag elsewhere names: %j",
    async (typescript) => {
      begin({}, typescript);
      for (const name of Object.keys(FILES)) fs.rmSync(at(name));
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
