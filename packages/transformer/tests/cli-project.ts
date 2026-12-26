/** A project on disk that a test runs the built CLI in. */

import { afterAll } from "vitest";
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const cliPath = path.join(pkgRoot, "dist", "cli.js");

/** Build first: `pnpm --filter @typesugar/transformer build`. */
export const hasBuild = fs.existsSync(cliPath);

/** This repo's packages in `dir`, with TypeScript 7.1 as the one that the project has. */
export function linkPackagesWith7(dir: string): void {
  const [own, shared] = [pkgRoot, path.resolve(pkgRoot, "../..")].map((d) => `${d}/node_modules`);
  const linked = path.join(dir, "node_modules");
  fs.mkdirSync(linked, { recursive: true });
  for (const name of fs.readdirSync(shared)) {
    if (name.startsWith(".")) continue;
    const target = name === "typescript" ? `${own}/typescript-7` : `${shared}/${name}`;
    fs.symlinkSync(target, path.join(linked, name), "junction");
  }
}

/** Makes a test file's projects, by name, with this repo's packages, and removes them after it. */
export function cliProjects() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-cli-")));
  fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(root, "node_modules"));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  return (name: string, texts: Record<string, string>, settings?: Settings): CliProject =>
    cliProject(path.join(root, name), texts, settings);
}

export type CliProject = ReturnType<typeof cliProject>;

interface Settings {
  /** Those that `tsconfig.json` names; without it, all of `texts`. */
  files?: string[];
  /** Compiler options to add. */
  options?: object;
}

/** For a test that runs the CLI: many run at once in this repo's suite. */
export const CLI_TIMEOUT = 120_000;

function cliProject(
  dir: string,
  texts: Record<string, string>,
  { files = Object.keys(texts), options = {} }: Settings = {}
) {
  fs.mkdirSync(dir);
  const write = (file: string, text: string) => fs.writeFileSync(path.join(dir, file), text);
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
  write("package.json", `{ "type": "module", "private": true }`);
  write("tsconfig.json", JSON.stringify({ compilerOptions, files }));
  for (const [file, text] of Object.entries(texts)) write(file, text);
  const cli = (...args: string[]): Promise<{ stdout: string; output: string; failed: boolean }> =>
    new Promise((resolve) =>
      execFile(process.execPath, [cliPath, ...args], { cwd: dir }, (error, stdout, stderr) =>
        resolve({ stdout, output: stdout + stderr, failed: error !== null })
      )
    );
  /**
   * `typesugar watch`: `cycle()` is what it prints until it waits for the next change. It
   * says so before the system watches the files, so a change made at once can be missed.
   */
  const watch = () => {
    const child = spawn(process.execPath, [cliPath, "watch"], { cwd: dir });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => (output += chunk));
    }
    const cycle = () =>
      new Promise<string>((resolve, reject) => {
        const read = () => {
          if (!/Found \d+ errors?\. Watching/.test(output)) return;
          child.stdout.off("data", read).off("close", closed);
          // What it wrote to the other pipe before can still come.
          setTimeout(() => {
            resolve(output);
            output = "";
          }, 400);
        };
        const closed = () => reject(new Error(`watch ended:\n${output}`));
        child.stdout.on("data", read).on("close", closed);
      });
    return { cycle, stop: () => child.kill() };
  };
  return { dir, write, cli, watch };
}

/** `file(line,column) TScode` of each error and warning in `output`. */
export const found = (output: string): string[] =>
  [...output.matchAll(/^(.+?)(\(\d+,\d+\)): (?:error|warning) (TS\d+)/gm)]
    .map(([, file, at, code]) => `${path.basename(file)}${at} ${code}`)
    .sort();
