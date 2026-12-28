/** A project on disk that a test runs the built CLI in. */

import { afterAll } from "vitest";
import { execFile, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = path.resolve(pkgRoot, "../..");
export const cliPath = path.join(pkgRoot, "dist", "cli.js");

/** Build first: `pnpm --filter @typesugar/transformer build`. */
export const hasBuild = fs.existsSync(cliPath);

/** This repo's packages in `dir`, with TypeScript 7.1 as the one that the project has. */
export function linkPackagesWith7(dir: string): void {
  const [own, shared] = [pkgRoot, repoRoot].map((d) => `${d}/node_modules`);
  const linked = path.join(dir, "node_modules");
  fs.mkdirSync(linked, { recursive: true });
  for (const name of fs.readdirSync(shared)) {
    if (name.startsWith(".")) continue;
    const target = name === "typescript" ? `${own}/typescript-7` : `${shared}/${name}`;
    fs.symlinkSync(target, path.join(linked, name), "junction");
  }
}

/** A folder outside this repo for a test file, which is removed after it. */
export function tempFolder(name: string): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `typesugar-${name}-`)));
  // Windows keeps the folder of a process for a moment after it has ended.
  afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  return root;
}

/** One that has this repo's packages. */
export function projectFolder(name: string): string {
  const root = tempFolder(name);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"));
  return root;
}

/** Makes a test file's projects, by name, in `root`, with the packages that it has. */
export function cliProjects(root = projectFolder("cli")) {
  return (name: string, texts: Record<string, string>, settings?: Settings): CliProject =>
    cliProject(path.join(root, name), texts, settings);
}

export type CliProject = ReturnType<typeof cliProject>;

export interface Settings {
  /** Those that `tsconfig.json` names; without it, all of `texts`. */
  files?: string[];
  /** Compiler options to add. */
  options?: object;
  /** Added to `package.json`. */
  pkg?: object;
}

/** For `pkg`: no warning that a file doesn't import `typesugar/required`. */
export const UNGUARDED = { typesugar: { requiredGuard: "off" } };

/** For a test that runs the CLI: many run at once in this repo's suite. */
export const CLI_TIMEOUT = 120_000;

/**
 * Runs the CLI in `cwd`. Not with spawnSync: a worker that waits for long can't answer vitest,
 * which then fails the run. The CLI is stopped after 110 s, so that a test with one run doesn't
 * leave it behind, holding the folder that the test removes.
 */
export function runCli(cwd: string, ...args: string[]) {
  return new Promise<{ stdout: string; output: string; failed: boolean }>((resolve, reject) => {
    const options = { cwd, timeout: CLI_TIMEOUT - 10_000 };
    execFile(process.execPath, [cliPath, ...args], options, (error, stdout, stderr) => {
      // Anything but an exit code: it didn't start, or was stopped.
      if (error && typeof error.code !== "number") reject(error);
      else resolve({ stdout, output: stdout + stderr, failed: error !== null });
    });
  });
}

function cliProject(
  dir: string,
  texts: Record<string, string>,
  { files = Object.keys(texts), options = {}, pkg = {} }: Settings = {}
) {
  fs.mkdirSync(dir);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const compilerOptions = {
    target: "ES2022",
    module: "NodeNext",
    strict: true,
    skipLibCheck: true,
    types: ["node"],
    outDir: "out",
    rootDir: ".",
    ...options,
  };
  write("package.json", JSON.stringify({ type: "module", private: true, ...pkg }));
  write("tsconfig.json", JSON.stringify({ compilerOptions, files }));
  for (const [file, text] of Object.entries(texts)) write(file, text);
  const cli = (...args: string[]) => runCli(dir, ...args);
  /** What the built `file` prints, as JSON. */
  const run = (file: string): unknown => {
    const built = path.join(dir, "out", file);
    const { status, stdout, stderr } = spawnSync(process.execPath, [built], { encoding: "utf-8" });
    if (status !== 0 || stderr) throw new Error(`${file} ended with ${status}:\n${stderr}`);
    return JSON.parse(stdout);
  };
  /**
   * `typesugar watch`: `cycle()` is what it prints until it waits for the next change, and
   * `finds(errors)` waits for a cycle that finds exactly those. The system can report one save
   * twice, which makes another cycle with the same answer. It says that it waits before the
   * system watches the files, so a change made at once can be missed.
   */
  const watch = (...args: string[]) => {
    // One file for both streams, so that what they say stays in order.
    const log = `${dir}.watch.log`;
    const fd = fs.openSync(log, "w");
    const child = spawn(process.execPath, [cliPath, "watch", ...args], {
      cwd: dir,
      stdio: ["ignore", fd, fd],
    });
    fs.closeSync(fd);
    let isRunning = true;
    child.on("close", () => (isRunning = false));
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let read = 0;
    const cycles = () =>
      [...fs.readFileSync(log, "utf-8").matchAll(/.*?Found \d+ errors?\. Watching/gs)].map(
        ([text]) => text
      );
    const cycle = async () => {
      while (cycles().length <= read) {
        if (!isRunning) throw new Error(`watch ended:\n${fs.readFileSync(log, "utf-8")}`);
        await sleep(20);
      }
      await sleep(400);
      return cycles()[read++];
    };
    const finds = async (errors: readonly string[]) => {
      let last = found(await cycle());
      while (last.join() !== errors.join()) {
        const waited = Date.now();
        while (cycles().length <= read) {
          if (Date.now() - waited > 15_000) {
            throw new Error(`watch found [${last.join(", ")}], not [${errors.join(", ")}]`);
          }
          await sleep(20);
        }
        last = found(await cycle());
      }
      // Any other cycle so far was of the same change.
      read = cycles().length;
    };
    return { cycle, finds, stop: () => child.kill() };
  };
  return { dir, write, cli, run, watch };
}

/** `file(line,column) TScode` of each error and warning in `output`. */
export const found = (output: string): string[] =>
  [...output.matchAll(/^(.+?)(\(\d+,\d+\)): (?:error|warning) (TS\d+)/gm)]
    .map(([, file, at, code]) => `${path.basename(file)}${at} ${code}`)
    .sort();

/** The same without the warnings. */
export const errorsIn = (output: string): string[] =>
  found(output.replace(/^.*: warning .*$/gm, ""));

/** The same without the column: `file:line TScode`. */
export const foundLines = (output: string): string[] =>
  found(output).map((e) => e.replace(/\((\d+),\d+\)/, ":$1"));
