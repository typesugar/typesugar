/**
 * A project on TypeScript 7: typesugar's TypeScript 6 checks it with the
 * project's library files, and knows its newer targets and options.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { createPipeline } from "../src/pipeline.js";
import { parseTsConfig } from "../src/tsconfig-utils.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const repoRequire = createRequire(path.join(pkgRoot, "../../package.json"));
const installed = path.resolve(pkgRoot, "../../node_modules/@typesugar");

/** What a stand-in for 7.1's library adds to 6.0's. */
const ES2026 = {
  "lib.es2026.d.ts": `/// <reference lib="es2025" />\n/// <reference lib="es2026.math" />\n`,
  "lib.es2026.math.d.ts": `interface Math {\n  sumPrecise(numbers: Iterable<number>): number;\n}\n`,
  "lib.es2026.full.d.ts": `/// <reference lib="es2026" />\n/// <reference lib="dom" />\n`,
};

const SOURCE = `import { comptime } from "@typesugar/macros";
export const three = comptime(() => 1 + 2);
export const sum: string = Math.sumPrecise([three]);
`;

let dir: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-project-typescript-")));
  const modules = path.join(dir, "node_modules");
  const seven = path.join(modules, "typescript");
  const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(
    path.join(seven, "package.json"),
    JSON.stringify({
      name: "typescript",
      version: "7.1.2",
      exports: { ".": "./version.cjs", "./package.json": "./package.json" },
    })
  );
  write(path.join(seven, "version.cjs"), `exports.version = "7.1.2";\n`);
  write(
    path.join(seven, "schemas/tsconfig.schema.json"),
    JSON.stringify({
      definitions: {
        x: { properties: { compilerOptions: { properties: { deduplicatePackages: {} } } } },
      },
    })
  );
  write(
    path.join(modules, platform, "package.json"),
    JSON.stringify({ name: platform, exports: { "./package.json": "./package.json" } })
  );
  const libs = path.join(modules, platform, "lib");
  const six = path.dirname(repoRequire.resolve("typescript"));
  fs.mkdirSync(libs);
  for (const file of fs.readdirSync(six)) {
    if (/^lib\..*\.d\.ts$/.test(file)) fs.copyFileSync(path.join(six, file), path.join(libs, file));
  }
  for (const [name, text] of Object.entries(ES2026)) write(path.join(libs, name), text);
  write(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "app", type: "module", typesugar: { requiredGuard: "off" } })
  );
  write(path.join(dir, "src/main.ts"), SOURCE);
  fs.symlinkSync(installed, path.join(modules, "@typesugar"), "dir");
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A tsconfig of the project with these options, and its path. */
function configure(name: string, options: Record<string, unknown>): string {
  const file = path.join(dir, `tsconfig.${name}.json`);
  const compilerOptions = {
    module: "ESNext",
    moduleResolution: "Bundler",
    rootDir: "src",
    outDir: `out-${name}`,
    types: [],
    ...options,
  };
  fs.writeFileSync(file, JSON.stringify({ compilerOptions, include: ["src"] }));
  return file;
}

const WRONG_TYPE = 2322;
const NO_SUCH_METHOD = 2339;

describe("a project on TypeScript 7", () => {
  it.each([
    ["target-es2026", { target: "ES2026" }, WRONG_TYPE],
    ["no-target", {}, WRONG_TYPE],
    ["lib-es2026", { target: "ES2022", lib: ["ES2026"] }, WRONG_TYPE],
    ["lib-es2026-math", { target: "ES2022", lib: ["ES2022", "ES2026.Math"] }, WRONG_TYPE],
    ["target-es2025", { target: "ES2025" }, NO_SUCH_METHOD],
    ["target-es2015", { target: "ES2015" }, NO_SUCH_METHOD],
    ["target-esnext", { target: "ESNext" }, NO_SUCH_METHOD],
  ])("is checked with its own library: %s", (name, options, code) => {
    const pipeline = createPipeline(configure(name, options), { strict: true });
    expect(pipeline.strictTypecheck().map((d) => d.code)).toEqual([code]);
    const libraries = pipeline
      .getProgram()
      .getSourceFiles()
      .filter((f) => /[\\/]lib\.[^\\/]*d\.ts$/.test(f.fileName));
    expect(libraries.length).toBeGreaterThan(10);
    for (const f of libraries) {
      expect(f.fileName).toContain("/node_modules/@typescript/typescript-");
      expect(pipeline.getProgram().isSourceFileDefaultLibrary(f)).toBe(true);
    }
  });

  it("can use its newer options, and hears about wrong ones", () => {
    const codes = (name: string, options: Record<string, unknown>) =>
      parseTsConfig(configure(name, options)).errors.map((d) => d.code);
    expect(codes("option", { target: "ES2026", deduplicatePackages: true })).toEqual([]);
    expect(codes("typo-option", { duplicatePackages: true })).toEqual([5023]);
    expect(codes("typo-target", { target: "ES2027" })).toEqual([6046]);
    expect(codes("typo-lib", { lib: ["ES2026.Maths"] })).toEqual([6046]);
    expect(codes("full-lib", { lib: ["ES2026.Full"] })).toEqual([6046]);
  });

  it("gets the JavaScript that TypeScript 7 writes for ES2026: `using` is lowered", () => {
    const config = configure("build", { target: "ES2026", lib: ["ES2026", "ESNext.Disposable"] });
    const file = path.join(dir, "src/using.ts");
    fs.writeFileSync(
      file,
      `export function f(): void {\n  using d = { [Symbol.dispose]() {} };\n}\n`
    );
    try {
      const { stdout, stderr } = spawnSync(process.execPath, [cliPath, "build", "-p", config], {
        cwd: dir,
        encoding: "utf-8",
      });
      expect((stdout + stderr).match(/TS\d+/g)).toEqual(["TS2322"]);
      const js = fs.readFileSync(path.join(dir, "out-build/using.js"), "utf-8");
      expect(js).toContain("__addDisposableResource");
    } finally {
      fs.rmSync(file);
    }
  });

  it("is watched with the same library", async () => {
    const config = configure("watch", { target: "ES2026", deduplicatePackages: true });
    const watch = spawn(process.execPath, [cliPath, "watch", "-p", config], { cwd: dir });
    let output = "";
    await new Promise<void>((resolve, reject) => {
      const read = (chunk: Buffer) => {
        output += chunk;
        if (/Found \d+ errors?\./.test(output)) resolve();
      };
      watch.stdout.on("data", read);
      watch.stderr.on("data", read);
      watch.on("exit", () => reject(new Error(output)));
    }).finally(() => watch.kill());
    expect(output.match(/TS\d+/g)).toEqual(["TS2322"]);
  });
});

it("a project on TypeScript 6 keeps typesugar's library", () => {
  const project = path.join(pkgRoot, "tsconfig.json");
  expect(parseTsConfig(project).options.lib).toEqual(
    ts.getParsedCommandLineOfConfigFile(project, undefined, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: () => {},
    })?.options.lib
  );
});
