/**
 * Every program typesugar makes knows where its tsconfig is, as `tsc`'s does.
 * TypeScript keeps that in `configFile`, which `{ ...options }` drops, and a
 * program without it resolves a package's import of itself differently, looks
 * up `types` elsewhere and reports a wrong option without a place.
 *
 * Each command runs from outside a project in which these matter, and has to
 * report what `tsc` reports.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { emitDeclarations } from "../src/declarations.js";
import { createPipeline } from "../src/pipeline.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
// The repo's: the package's own `typescript` has no tsc.
const tscPath = createRequire(path.join(pkgRoot, "../../package.json")).resolve(
  "typescript/lib/tsc.js"
);

const compilerOptions = {
  target: "ES2022",
  module: "NodeNext",
  moduleResolution: "NodeNext",
  skipLibCheck: true,
  rootDir: "../pkg/src",
  outDir: "../pkg/dist",
  types: ["thing"],
};
const configured = (changes: ts.CompilerOptions): string =>
  JSON.stringify({
    compilerOptions: { ...compilerOptions, ...changes },
    include: ["../pkg/src"],
  });
const FILES: Record<string, string> = {
  "config/tsconfig.json": configured({}),
  // Watch changes this option for the program it makes.
  "config/held.json": configured({ noEmitOnError: true }),
  // TS5052: `exactOptionalPropertyTypes` needs `strictNullChecks`.
  "config/wrong.json": configured({ exactOptionalPropertyTypes: true, strictNullChecks: false }),
  // TS5055 for a program that emits: it would write the declarations it reads.
  "config/emits.json": configured({ declaration: true }),
  // Found only from the tsconfig's folder.
  "config/node_modules/@types/thing/index.d.ts": "declare const thing: number;\n",
  "config/node_modules/@types/thing/package.json": JSON.stringify({
    name: "@types/thing",
    version: "1.0.0",
    types: "index.d.ts",
  }),
  "pkg/package.json": JSON.stringify({
    name: "self-pkg",
    type: "module",
    exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
  }),
  "pkg/dist/index.d.ts": "export declare class Box {\n  private value;\n}\n",
  "pkg/src/index.ts": "export class Box {\n  private value = 1;\n}\n",
  // `self-pkg` is dist/index.d.ts, another class with a private field (TS2322).
  "pkg/src/use.ts": `import { Box as Here } from "./index.js";
import { Box as ByName } from "self-pkg";
export const box: Here = new ByName();
export const n: number = thing;
`,
  ...withoutRootDir("unbuilt"),
  ...withoutRootDir("stale"),
  // Not what the source says now.
  "stale/dist/src/index.d.ts": "export declare const a: string;\n",
};

/** A package whose test imports it by name. The `rootDir` it lacks is what leads back to `src/`. */
function withoutRootDir(name: string): Record<string, string> {
  const { rootDir: _, ...rest } = compilerOptions;
  return {
    [`${name}/tsconfig.json`]: JSON.stringify({
      compilerOptions: { ...rest, outDir: "dist", types: [] },
      include: ["src", "test"],
    }),
    [`${name}/package.json`]: JSON.stringify({
      name,
      type: "module",
      exports: { ".": { types: "./dist/src/index.d.ts", default: "./dist/src/index.js" } },
    }),
    [`${name}/src/index.ts`]: "export const a: number = 1;\n",
    [`${name}/test/use.ts`]: `import { a } from "${name}";
export const b: ${name === "stale" ? "string" : "number"} = a;
`,
  };
}

let dir: string;

/** `file(line,column) TScode` for each error, sorted. */
function found(output: string): string[] {
  const all = [...output.matchAll(/^(.+?)\((\d+),(\d+)\): error (TS\d+)|^error (TS\d+)/gm)];
  const lines = all.map((m) => m[5] ?? `${path.basename(m[1])}(${m[2]},${m[3]}) ${m[4]}`);
  return [...new Set(lines)].sort();
}

function listed(diagnostics: readonly ts.Diagnostic[]): string[] {
  const host = {
    getCurrentDirectory: () => dir,
    getCanonicalFileName: (f: string) => f,
    getNewLine: () => "\n",
  };
  return found(ts.formatDiagnostics(diagnostics, host));
}

function run(script: string, ...args: string[]): Promise<string[]> {
  return new Promise((resolve) =>
    execFile(process.execPath, [script, ...args], { cwd: dir }, (_, stdout, stderr) =>
      resolve(found(stdout + stderr))
    )
  );
}

/** What the first cycle of `typesugar watch` reports. */
function firstCycle(...args: string[]): Promise<string[]> {
  return new Promise((resolve) => {
    const watch = [cliPath, "watch", ...args];
    const child = spawn(process.execPath, watch, { cwd: dir, timeout: 50_000 });
    let output = "";
    const read = (chunk: Buffer): void => {
      output += chunk.toString();
      if (/Found \d+ errors?\. Watching/.test(output)) child.kill();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", () => resolve(found(output)));
  });
}

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-tsconfig-location-")));
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const expected = ["use.ts(3,14) TS2322"];

// Each case starts a compiler or two.
const options = { concurrent: true, timeout: 60_000 };

describe("a tsconfig outside the package and the current folder", options, () => {
  it("tsc", async () => {
    const project = "config/tsconfig.json";
    expect(await run(tscPath, "--noEmit", "--pretty", "false", "-p", project)).toEqual(expected);
  });

  it.each([["check"], ["check", "--strict"], ["build", "--emitDeclarationOnly"]])(
    "typesugar %s %s",
    async (...args) => {
      expect(await run(cliPath, ...args, "--project", "config/tsconfig.json")).toEqual(expected);
    }
  );

  it.each([
    ["tsconfig.json", "--check=source"],
    ["tsconfig.json", "--check=expanded"],
    ["held.json", "--check=source"],
    ["held.json", "--check=expanded"],
  ])("typesugar watch with %s %s", async (config, mode) => {
    expect(await firstCycle(mode, "--project", `config/${config}`)).toEqual(expected);
  });

  it.each([
    ["tsconfig.json", true],
    ["tsconfig.json", "incremental"],
    // The plugin writes no declarations, so this is no error to it.
    ["emits.json", true],
    ["emits.json", "incremental"],
  ] as const)("the bundler plugin with %s, strict: %s", async (config, strict) => {
    const pipeline = createPipeline(path.join(dir, "config", config), { strict });
    expect(listed(pipeline.strictTypecheck())).toEqual(expected);
  });

  it("emitDeclarations", async () => {
    const project = "config/tsconfig.json";
    const { diagnostics } = emitDeclarations({ cwd: dir, project, declarationDir: "types" });
    expect(listed(diagnostics)).toEqual(expected);
  });
});

describe("an option that needs another one", options, () => {
  it("is reported at its place in the tsconfig, as tsc does", async () => {
    const project = ["config/wrong.json"];
    const [tsc, source, expanded] = await Promise.all([
      run(tscPath, "--noEmit", "--pretty", "false", "-p", ...project),
      run(cliPath, "check", "--project", ...project),
      run(cliPath, "check", "--strict", "--project", ...project),
    ]);
    // At both options. typesugar goes on to the files, which tsc doesn't.
    const wrongOption = expect.stringMatching(/^wrong\.json\(1,\d+\) TS5052$/);
    expect(tsc).toEqual([wrongOption, wrongOption]);
    expect(source).toEqual([...expected, ...tsc]);
    expect(expanded).toEqual([...expected, ...tsc]);
  });
});

describe("a package without a rootDir that imports itself by name", options, () => {
  // TypeScript 5.9 can't tell where `src/` is and stops there. 6 takes the tsconfig's folder.
  const ambiguous = ts.version.startsWith("5.");
  it.each([
    ["unbuilt", ambiguous ? ["TS2209"] : []],
    ["stale", ambiguous ? ["TS2209"] : ["use.ts(2,14) TS2322"]],
  ])("%s: tsc, check and emitDeclarations", async (name, errors) => {
    const project = `${name}/tsconfig.json`;
    const [tsc, check] = await Promise.all([
      run(tscPath, "--noEmit", "--pretty", "false", "-p", project),
      run(cliPath, "check", "--project", project),
    ]);
    const { diagnostics, files } = emitDeclarations({ cwd: dir, project });
    expect(tsc).toEqual(errors);
    // typesugar goes on to the files, which tsc doesn't.
    expect(check).toEqual(expect.arrayContaining(errors));
    expect(listed(diagnostics)).toEqual(check);
    expect(files).toHaveLength(errors.length === 0 ? 2 : 0);
  });
});
