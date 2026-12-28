/** A small project that `typesugar watch` runs in, edited by the cli-watch-errors tests. */

import { expect } from "vitest";
import { execFile, spawn, type ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { cliPath, linkPackagesWith7, repoRoot } from "./cli-project.js";

export const GUARD = `import "typesugar/required";\n`;
export const POINT = `export interface Point {
  x: number;
}
`;
const INSTANCE = `/** @impl Named<Point> */
export const namedPoint: Named<Point> = { nameOf: (p) => String(p.x) };
`;
export const FILES: Record<string, string> = {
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

export interface Report {
  /** `file(line,column) TScode`, or the code of one without a place, sorted; errors and warnings. */
  readonly found: readonly string[];
  readonly errors: number;
}

export const codes = ({ found }: Report): string[] => found.map((f) => f.replace(/\(.*\)/, ""));

export let dir: string;
/** Whose checker the macros of the watch ask. `check`, which it is compared with, has TypeScript 6's. */
let checker: "built-in" | "project";
export const at = (name: string): string => path.join(dir, "src", name);
export const write = (name: string, text: string): void => fs.writeFileSync(at(name), text);

/** Without `with7`, on this repo's TypeScript. */
export function begin(
  options: Record<string, unknown>,
  { proveAtCompileTime = true, with7 = false, asks7 = false, files = FILES } = {}
): void {
  checker = asks7 ? "project" : "built-in";
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-watch-errors-")));
  if (with7 || asks7) linkPackagesWith7(dir);
  else fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const compilerOptions = {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    types: [], // Reading Node's takes a fifth of a `check`.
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

export const checked = new Map<string, Promise<Report>>();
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
export function check(...args: string[]): Promise<Report> {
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

let running: Watch | undefined;
/** `typesugar watch` in the project, until `cleanUp`. */
export function startWatch(args?: readonly string[], node?: readonly string[]): Watch {
  return (running = new Watch(args, node));
}

/** For `afterEach`: ends the watch and removes the project. */
export async function cleanUp(): Promise<void> {
  await running?.stop();
  running = undefined;
  // Windows keeps the folder of a process for a moment after it has ended.
  for (const at of [dir, `${dir}.log`]) {
    fs.rmSync(at, { recursive: true, force: true, maxRetries: 10 });
  }
}

export const CALL = "call.ts TS9901";
export const NAME = "name.ts TS9001";
export const IMPURE = "impure.ts TS9999";
/** The JavaScript written so far, by file name. */
export const outputs = (): Record<string, string> => {
  const out = path.join(dir, "out");
  const names = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith(".js")) : [];
  return Object.fromEntries(names.map((f) => [f, fs.readFileSync(path.join(out, f), "utf8")]));
};

export type Typescript = { with7: true } | { asks7: true };

/** The title of a test, compiler options, the arguments of the watch, and whose TypeScript. */
export type Mode = [string, Record<string, unknown>, string[], Typescript?];
/** Edits that add errors, move them, and take away their causes, with the project in a mode. */
export async function editsAreReported(...[, options, args, typescript]: Mode): Promise<void> {
  begin(options, typescript);
  const watch = startWatch(args);
  let before = outputs();
  const step = async (expected: string[]): Promise<void> => {
    const report = await watch.expect(expected, ...args);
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
}
