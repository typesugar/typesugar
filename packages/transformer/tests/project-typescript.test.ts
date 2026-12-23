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

const references = (...libs: string[]) =>
  libs.map((lib) => `/// <reference lib="${lib}" />\n`).join("");

/**
 * What a stand-in for 7.1's library has besides 6.0's files, as in 7.1.2: a new
 * year, which took over `esnext.collection`, and an `esnext.iterator` of its own,
 * where 6.0 has another name for `es2025.iterator`.
 */
const NEW_LIBRARIES = {
  "lib.es2026.d.ts": references("es2025", "es2026.collection", "es2026.math"),
  "lib.es2026.collection.d.ts": `interface Map<K, V> {\n  getOrInsert(key: K, value: V): V;\n}\n`,
  "lib.es2026.math.d.ts": `interface Math {\n  sumPrecise(numbers: Iterable<number>): number;\n}\n`,
  "lib.es2026.full.d.ts": references("es2026", "dom"),
  "lib.esnext.d.ts": references("es2026", "esnext.iterator", "esnext.disposable"),
  "lib.esnext.iterator.d.ts": `/// <reference lib="es2025.iterator" />\ninterface IteratorConstructor {\n  zip(): 1;\n}\n`,
};
const GONE_LIBRARIES = [
  "lib.esnext.array.d.ts",
  "lib.esnext.collection.d.ts",
  "lib.esnext.error.d.ts",
  "lib.esnext.typedarrays.d.ts",
];

/**
 * A stand-in for 7.1's `tsc --showConfig`: it finds these errors in the tsconfig
 * and the one it extends, and names the files from the folder that it runs in.
 * Without an error it prints the project, which can be long.
 */
const TSC = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const path = require("node:path");
const errors = {
  '"duplicatePackages"': "TS5025: Unknown compiler option 'duplicatePackages'.",
  '"DeduplicatePackages"': "TS5025: Unknown compiler option 'DeduplicatePackages'.",
  '"yes"': "TS5024: Compiler option 'deduplicatePackages' requires a value of type boolean.",
  '"ES2027"': "TS6046: Argument for '--target' option must be: 'es2026'.",
  '"ES2026.Maths"': "TS6046: Argument for '--lib' option must be: 'es2026.math'.",
};
const report = (line) => {
  console.log(line);
  process.exitCode = 1;
};
const read = (file) => {
  const text = readFileSync(file, "utf-8");
  for (const [wrong, message] of Object.entries(errors)) {
    const at = text.indexOf(wrong);
    const name = path.relative(process.cwd(), path.resolve(file));
    if (at >= 0) report(name + "(1," + (at + 1) + "): error " + message);
  }
  if (text.includes('"no-files"')) report("error TS18003: No inputs were found in config file.");
  const base = JSON.parse(text).extends;
  if (base) read(path.resolve(path.dirname(file), base));
};
read(process.argv.at(-1));
if (!process.exitCode) console.log("x".repeat(2 ** 21));
`;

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
    path.join(modules, platform, "package.json"),
    JSON.stringify({ name: platform, exports: { "./package.json": "./package.json" } })
  );
  const libs = path.join(modules, platform, "lib");
  const six = path.dirname(repoRequire.resolve("typescript"));
  fs.mkdirSync(libs);
  for (const file of fs.readdirSync(six)) {
    if (/^lib\..*\.d\.ts$/.test(file)) fs.copyFileSync(path.join(six, file), path.join(libs, file));
  }
  for (const name of GONE_LIBRARIES) fs.rmSync(path.join(libs, name));
  for (const [name, text] of Object.entries(NEW_LIBRARIES)) write(path.join(libs, name), text);
  write(path.join(libs, "tsc"), TSC);
  fs.chmodSync(path.join(libs, "tsc"), 0o755);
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
    ["target-esnext", { target: "ESNext" }, WRONG_TYPE],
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

  /** What a file of the project that has this code gets as errors. */
  const errorsFor = (name: string, options: Record<string, unknown>, code: string) => {
    const file = path.join(dir, "src/library.ts");
    fs.writeFileSync(file, code);
    try {
      const program = createPipeline(configure(name, options)).getProgram();
      return ts
        .getPreEmitDiagnostics(program)
        .filter((d) => !d.file?.fileName.endsWith("main.ts"))
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    } finally {
      fs.rmSync(file);
    }
  };

  it("finds a name's library in the file where its version has it", () => {
    const zip = "export const one: 1 = Iterator.zip();\n";
    const insert = "export const n: number = new Map([[1, 1]]).getOrInsert(1, 2);\n";
    expect(errorsFor("esnext", { target: "ESNext" }, zip + insert)).toEqual([]);
    const lib = ["ES2024", "ESNext.Collection", "ESNext.Iterator"];
    expect(errorsFor("esnext-parts", { target: "ES2024", lib }, zip + insert)).toEqual([]);
    const named = references("esnext.collection", "esnext.iterator");
    expect(errorsFor("esnext-named", { target: "ES2024" }, named + zip + insert)).toEqual([]);
    // Without one of these it has neither.
    expect(errorsFor("no-esnext", { target: "ES2025" }, zip + insert)).toHaveLength(2);
  });

  it("can use its newer options, and hears about wrong ones", () => {
    const codes = (name: string, options: Record<string, unknown>) =>
      parseTsConfig(configure(name, options)).errors.map((d) => d.code);
    expect(codes("option", { target: "ES2026", deduplicatePackages: true })).toEqual([]);
    expect(codes("typo-option", { duplicatePackages: true })).toEqual([5025]);
    expect(codes("case-option", { DeduplicatePackages: true })).toEqual([5025]);
    expect(codes("type-option", { deduplicatePackages: "yes" })).toEqual([5024]);
    expect(errorsFor("deprecations", { ignoreDeprecations: "7.0" }, "")).toEqual([]);
    // Version 7 has removed this, whatever is ignored.
    const removed = { baseUrl: ".", ignoreDeprecations: "6.0" };
    expect(errorsFor("removed", removed, "")).toEqual([expect.stringMatching(/^Option 'baseUrl'/)]);
    expect(codes("typo-target", { target: "ES2027" })).toEqual([6046]);
    expect(codes("typo-lib", { lib: ["ES2026.Maths"] })).toEqual([6046]);
    expect(codes("two", { target: "ES2027", duplicatePackages: true })).toEqual([6046, 5025]);
    const both = { deduplicatePackages: "yes", strict: "yes" };
    expect(codes("two-types", both)).toEqual([5024, 5024]);
    // TypeScript 6 can't write such a module, though the stand-in for 7.1 takes it.
    expect(codes("newer-module", { module: "Node30", deduplicatePackages: true })).toEqual([6046]);
    // Not a word about the option when the project's `tsc` finds only something else.
    const empty = configure("empty", { deduplicatePackages: true });
    const config = JSON.parse(fs.readFileSync(empty, "utf-8"));
    fs.writeFileSync(empty, JSON.stringify({ ...config, include: ["no-files"] }));
    expect(parseTsConfig(empty).errors.map((d) => d.code)).toEqual([18003]);
    const [error] = parseTsConfig(configure("place", { deduplicatePackages: "yes" })).errors;
    expect(error.file?.fileName).toBe(path.join(dir, "tsconfig.place.json"));
    expect(error.file?.text.slice(error.start)).toMatch(/^"yes"/);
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
    const options = { target: "ES2026", deduplicatePackages: true, duplicatePackages: true };
    const config = configure("watch", options);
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
    expect(output.match(/TS\d+/g)?.sort()).toEqual(["TS2322", "TS5025"]);
  });
});

it("the tsconfig's errors are those of the files that a linked folder leads to", () => {
  const root = fs.mkdtempSync(path.join(dir, "linked-"));
  const write = (file: string, compilerOptions: object, rest: object = {}) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify({ compilerOptions, ...rest }));
  };
  write("real/pkg/app/tsconfig.json", {}, { extends: "../base.json", files: ["a.ts"] });
  write("real/pkg/base.json", {});
  write("w/base.json", { duplicatePackages: true });
  fs.symlinkSync(path.join(root, "real/pkg/app"), path.join(root, "w/app"), "dir");
  const errors = (config: string) =>
    parseTsConfig(path.join(root, config)).errors.map((d) => [d.file?.fileName, d.code]);
  expect(errors("w/app/tsconfig.json")).toEqual([[path.join(root, "w/base.json"), 5025]]);
  expect(errors("real/pkg/app/tsconfig.json")).toEqual([]);
});

it("a project whose `typescript` is another name for the preview of 7 has its library", () => {
  const project = fs.mkdtempSync(path.join(dir, "preview-"));
  const modules = path.join(project, "node_modules");
  const platform = `${process.platform}-${process.arch}`;
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), JSON.stringify(content));
  };
  const name = "@typescript/native-preview";
  write("node_modules/typescript/package.json", { name, version: "7.0.0-dev.20261201.1" });
  write(`node_modules/${name}-${platform}/package.json`, { name: `${name}-${platform}` });
  const libs = path.join(dir, `node_modules/@typescript/typescript-${platform}/lib`);
  fs.symlinkSync(libs, path.join(modules, `${name}-${platform}/lib`), "dir");
  write("tsconfig.json", { compilerOptions: { target: "ES2026" }, files: [] });
  const { options, errors } = parseTsConfig(path.join(project, "tsconfig.json"));
  expect(errors.map((d) => d.code)).toEqual([18002]); // No files.
  expect(options.lib).toEqual(["lib.es2026.full.d.ts"]);
});

describe("a project on TypeScript 6, after one on TypeScript 7 in the same process", () => {
  let project: string;
  beforeAll(() => {
    project = path.join(fs.mkdtempSync(path.join(dir, "six-")), "tsconfig.json");
    const modules = path.join(path.dirname(project), "node_modules");
    fs.mkdirSync(modules);
    const six = path.dirname(repoRequire.resolve("typescript/package.json"));
    fs.symlinkSync(six, path.join(modules, "typescript"), "dir");
    fs.writeFileSync(path.join(path.dirname(project), "a.ts"), "export const a = 1;\n");
  });
  const configureSix = (compilerOptions: Record<string, unknown>) =>
    fs.writeFileSync(
      project,
      JSON.stringify({ compilerOptions: { ...compilerOptions, types: [] }, files: ["a.ts"] })
    );

  it("has typesugar's library files, whichever was made first", () => {
    const seven = () => createPipeline(configure("beside", { target: "ESNext" }));
    configureSix({ target: "ESNext", lib: ["ESNext.Iterator", "ESNext"] });
    const first = seven();
    const six = createPipeline(project);
    const errorsOf = (pipeline: typeof six) =>
      ts.getPreEmitDiagnostics(pipeline.getProgram()).map((d) => d.code);
    // The programs are made here, not above.
    expect(errorsOf(six)).toEqual([]);
    expect(errorsOf(first)).toEqual([WRONG_TYPE]);
    expect(errorsOf(createPipeline(project))).toEqual([]);
    expect(errorsOf(seven())).toEqual([WRONG_TYPE]);
    // And so has a program that isn't typesugar's.
    const options = { target: ts.ScriptTarget.ESNext, noEmit: true, types: [] };
    const own = ts.createProgram([path.join(path.dirname(project), "a.ts")], options);
    expect(ts.getPreEmitDiagnostics(own)).toEqual([]);
  });

  it("doesn't get the newer targets and names", () => {
    configureSix({ target: "ES2026" });
    expect(parseTsConfig(project).errors.map((d) => d.code)).toEqual([6046]);
    configureSix({ lib: ["ES2026"] });
    expect(parseTsConfig(project).errors.map((d) => d.code)).toEqual([6046]);
    configureSix({ target: "ES2024" });
    const { options, errors } = parseTsConfig(project);
    expect(errors).toEqual([]);
    expect(options.lib).toBeUndefined();
  });
});
