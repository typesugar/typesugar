/**
 * CLI exit-code integration tests (deep review, transformer findings #1, #8,
 * #10, #13).
 *
 * These spawn the BUILT CLI (`dist/cli.js`) against throwaway fixture
 * projects, because the bugs they pin only exist at the process boundary:
 * macro errors that printed nothing and exited 0, a `check` that never ran
 * macro expansion, a `run` that only expanded its entry file and exited 0
 * when the child was killed, a watch that skipped HKT preprocessing, and a
 * dts-transform bin that did nothing.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf-8")) as {
  bin: Record<string, string>;
};
const hasBuild = fs.existsSync(cliPath);

const TSCONFIG = {
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    // src/kill.ts uses `process`; TypeScript 6 no longer auto-includes @types.
    types: ["node"],
    outDir: "out",
    // TypeScript 6 requires it with outDir (TS5011), which would count as an
    // error in the watch summaries.
    rootDir: "src",
  },
  include: ["src"],
};

function makeProject(prefix: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  // Resolve `typesugar` & friends from the workspace.
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(TSCONFIG, null, 2));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", private: true, type: "module" })
  );
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function runCli(args: string[], cwd: string): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

const BAD_FILES = {
  "src/bad.ts": `import { comptime } from "typesugar";
console.log("RAN-BAD");
export const x = comptime(() => { throw new Error("boom-from-comptime"); });
`,
};

const GOOD_FILES = {
  "src/lib.ts": `import { fieldNames } from "typesugar";
interface Pt { x: number; y: number }
export const names = fieldNames<Pt>();
`,
  "src/main.ts": `import { names } from "./lib";
import { comptime } from "typesugar";
const n = comptime(() => 40 + 2);
console.log("RESULT", JSON.stringify(names), n);
`,
  // HKT F<A> syntax: only valid after the HKT preprocessor runs.
  "src/hkt.ts": `export interface Functor<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B>; }
`,
};

describe.skipIf(!hasBuild)("typesugar CLI exit codes", () => {
  let bad: string;
  let good: string;

  beforeAll(() => {
    bad = makeProject("typesugar-cli-bad-", BAD_FILES);
    good = makeProject("typesugar-cli-good-", {
      ...GOOD_FILES,
      "src/kill.ts": `process.kill(process.pid, "SIGKILL");\n`,
      // Top-level await (sql's showcase): the run bundle targeted es2020.
      "src/tla.ts": `const v = await Promise.resolve(7);\nconsole.log("TLA", v);\nexport {};\n`,
      // A CommonJS dependency that require()s a Node builtin (unplugin's
      // showcase): esbuild's ESM bundle has no `require` for it.
      "src/legacy.cjs": `const path = require("path");\nmodule.exports = { sep: path.sep };\n`,
      "src/cjs-dep.ts": `// @ts-ignore -- untyped CJS fixture\nimport legacy from "./legacy.cjs";\nconsole.log("SEP", legacy.sep);\n`,
    });
  });

  afterAll(() => {
    for (const d of [bad, good]) {
      if (d) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("build: a macro error is reported and exits non-zero", () => {
    const { status, output } = runCli(["build"], bad);
    expect(output).toContain("boom-from-comptime");
    expect(status, output).not.toBe(0);
  }, 120_000);

  it("check: runs macro expansion, reports the macro error, exits non-zero", () => {
    const { status, output } = runCli(["check"], bad);
    expect(output).toContain("boom-from-comptime");
    expect(status, output).not.toBe(0);
  }, 120_000);

  it("run: a macro error is reported, the program is not run, exits non-zero", () => {
    const { status, output } = runCli(["run", "src/bad.ts"], bad);
    expect(output).toContain("boom-from-comptime");
    expect(output).not.toContain("RAN-BAD");
    expect(status, output).not.toBe(0);
  }, 120_000);

  it("build: a clean project (incl. HKT syntax) exits 0", () => {
    const { status, output } = runCli(["build"], good);
    expect(status, output).toBe(0);
    const emitted = fs.readFileSync(path.join(good, "out", "lib.js"), "utf-8");
    expect(emitted).not.toContain("fieldNames(");
  }, 120_000);

  it("check: a clean project exits 0", () => {
    const { status, output } = runCli(["check"], good);
    expect(status, output).toBe(0);
  }, 120_000);

  it("run: expands macros in IMPORTED modules too, and exits 0", () => {
    const { status, output } = runCli(["run", "src/main.ts"], good);
    expect(status, output).toBe(0);
    expect(output).toContain('RESULT ["x","y"] 42');
  }, 120_000);

  it("run: top-level await works (the bundle targets the Node it runs on)", () => {
    const { status, output } = runCli(["run", "src/tla.ts"], good);
    expect(status, output).toBe(0);
    expect(output).toContain("TLA 7");
  }, 120_000);

  it("run: a bundled CommonJS module can require() a Node builtin", () => {
    const { status, output } = runCli(["run", "src/cjs-dep.ts"], good);
    expect(status, output).toBe(0);
    expect(output).toContain(`SEP ${path.sep}`);
  }, 120_000);

  it("run: a child killed by a signal is a failure, not exit 0", () => {
    const { status, output } = runCli(["run", "src/kill.ts"], good);
    expect(status, output).not.toBe(0);
    expect(status, output).not.toBeNull();
  }, 120_000);

  it("watch: HKT syntax is preprocessed and macro errors are reported", async () => {
    const project = makeProject("typesugar-cli-watch-", {
      ...BAD_FILES,
      "src/hkt.ts": GOOD_FILES["src/hkt.ts"],
    });
    try {
      const child = spawn(process.execPath, [cliPath, "watch"], {
        cwd: project,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 90_000);
        const onData = (chunk: Buffer): void => {
          output += chunk.toString();
          if (/Watching for file changes/.test(output)) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
      });
      await done;
      const exited = new Promise((resolve) => child.on("close", resolve));
      child.kill("SIGTERM");
      await exited;

      expect(output).toMatch(/Watching for file changes/);
      expect(output).not.toContain("TS2315");
      expect(output).toContain("boom-from-comptime");
      // The macro error is counted (TypeScript's own summary never saw it).
      expect(output).toContain("Found 1 error. Watching for file changes.");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);

  it("watch: editing a file a macro read re-emits the file that read it (PEP-067 Wave 1)", async () => {
    const project = makeProject("typesugar-cli-watch-read-", {
      "src/greeting.txt": "hello",
      "src/name.txt": "world",
      "src/main.ts":
        `import { includeStr } from "typesugar";\n` +
        `export const g = includeStr("./greeting.txt");\n` +
        `export const n = includeStr("./name.txt");\n`,
    });
    const emitted = path.join(project, "out", "main.js");
    try {
      const child = spawn(process.execPath, [cliPath, "watch"], {
        cwd: project,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const cycles = (n: number) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 60_000);
          const check = (): void => {
            if ((output.match(/Watching for file changes/g) ?? []).length >= n) {
              clearTimeout(timer);
              resolve();
            }
          };
          child.stdout.on("data", check);
          child.stderr.on("data", check);
          check();
        });
      const onData = (chunk: Buffer): void => {
        output += chunk.toString();
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);

      await cycles(1);
      const first = fs.readFileSync(emitted, "utf-8");
      // Both read files change together: two changes before TypeScript
      // re-reads main.ts must not cancel out.
      fs.writeFileSync(path.join(project, "src", "greeting.txt"), "goodbye");
      fs.writeFileSync(path.join(project, "src", "name.txt"), "moon");
      await cycles(2);
      const second = fs.readFileSync(emitted, "utf-8");
      // A later, single change is still seen.
      fs.writeFileSync(path.join(project, "src", "greeting.txt"), "hi again");
      await cycles(3);
      const third = fs.readFileSync(emitted, "utf-8");
      const exited = new Promise((resolve) => child.on("close", resolve));
      child.kill("SIGTERM");
      await exited;

      expect(first, output).toContain(`"hello"`);
      expect(second, output).toContain(`"goodbye"`);
      expect(second, output).toContain(`"moon"`);
      expect(third, output).toContain(`"hi again"`);
      expect(output).toContain("Found 0 errors. Watching for file changes.");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 150_000);

  it("watch: the error count is what is reported, at the positions as written, across a rebuild", async () => {
    // A statement-position comprehension: TypeScript reports its own syntax
    // (the labels, the bound names, each `a << e`) and the suppression filter
    // hides all of it -- but TypeScript's "Found N errors" counted it ("Found
    // 18 errors" over two printed). The expression-position one is rewritten
    // (`COMP; export const both = __labelvalue_0;`, one line up), and watch
    // reported `nope` at the rewritten line 4 where check says line 5.
    const project = makeProject("typesugar-cli-watch-count-", {
      "src/stmt.ts": `import "@typesugar/std/syntax/do";
export async function go() {
  let: {
    a << Promise.resolve(1);
    b << Promise.resolve(2);
  }
  yield: a + b;
}
`,
      "src/comp.ts": `import "@typesugar/std/syntax/do";
export const both =
  let: {
    a << Promise.resolve(1);
    b << Promise.resolve(nope);
  }
  yield: a + b;
export const bad: number = "oops";
`,
    });
    const comp = path.join(project, "src", "comp.ts");
    try {
      const child = spawn(process.execPath, [cliPath, "watch"], {
        cwd: project,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      let cycles = 0;
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100_000);
        const onData = (chunk: Buffer): void => {
          output += chunk.toString();
          const seen = output.match(/Watching for file changes/g)?.length ?? 0;
          if (seen === cycles) return;
          cycles = seen;
          if (cycles === 1) {
            // Drive one rebuild: a second error, after the rewritten region
            // (a moment after the watchers are up, or FSEvents can miss it).
            setTimeout(() => fs.appendFileSync(comp, `export const bad2: string = 42;\n`), 1000);
          } else {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
      });
      await done;
      const exited = new Promise((resolve) => child.on("close", resolve));
      child.kill("SIGTERM");
      await exited;

      const runs = output.split(/File change detected/);
      expect(runs, output).toHaveLength(2);
      const [first, second] = runs;
      // Positions as written (check says the same).
      expect(first, output).toContain("comp.ts(5,26): error TS2304: Cannot find name 'nope'.");
      expect(first).toContain("comp.ts(8,14): error TS2322");
      expect(output).not.toContain("comp.ts(4,26)");
      expect(output).not.toContain("__labelvalue");
      expect(second).toContain("comp.ts(9,14): error TS2322");
      // Each run's summary counts the errors it printed.
      for (const run of runs) {
        const printed = run.match(/: error TS\d+/g)?.length ?? 0;
        expect(run, output).toContain(
          `Found ${printed} error${printed === 1 ? "" : "s"}. Watching for file changes.`
        );
      }
      expect(first).toContain("Found 2 errors.");
      expect(second).toContain("Found 3 errors.");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 150_000);

  it("watch: a check comes back when the function that proved it promises less (PEP-069 Wave 4)", async () => {
    // TypeScript emits only floor.ts for the second edit: an `ensures:` block
    // is not part of a function's type. (It takes any FIRST edit for a new type.)
    const floor = (least: string): string => `import "@typesugar/contracts/syntax";
export function floor(x: number): number {
  ensures: { result >= ${least}; }
  return Math.max(${least}, x) || 0;
}
`;
    const project = makeProject("typesugar-cli-watch-ensures-", {
      ".typesugarrc.json": JSON.stringify({
        contracts: { mode: "full", proveAtCompileTime: true },
      }),
      "src/floor.ts": floor("0"),
      "src/app.ts": `import "@typesugar/contracts/syntax";
import { floor } from "./floor.js";
export function app(x: number): number {
  ensures: { result >= 0; }
  const v = floor(x);
  return v;
}
`,
    });
    const appJs = path.join(project, "out", "app.js");
    const isChecked: boolean[] = [];
    try {
      const child = spawn(process.execPath, [cliPath, "watch"], {
        cwd: project,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const edits = [`${floor("0")}// edited\n`, floor("-1")];
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100_000);
        const onData = (chunk: Buffer): void => {
          output += chunk.toString();
          const seen = output.match(/Watching for file changes/g)?.length ?? 0;
          if (seen === isChecked.length) return;
          isChecked.push(fs.readFileSync(appJs, "utf8").includes("PostconditionError"));
          const next = edits.shift();
          if (next === undefined) {
            clearTimeout(timer);
            resolve();
          } else {
            // A moment after the watchers are up, or FSEvents can miss it.
            setTimeout(() => fs.writeFileSync(path.join(project, "src", "floor.ts"), next), 1000);
          }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
      });
      const exited = new Promise((resolve) => child.on("close", resolve));
      child.kill("SIGTERM");
      await exited;
      expect(isChecked, output).toEqual([false, false, true]);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 150_000);

  it("watch: runs the expanded check of what the filter hid, as check does, across a rebuild (review 8)", async () => {
    // `user` is bound by the comprehension, so the source-level check can't
    // see `user.nme` (the filter hides "Cannot find name 'user'"): only the
    // expanded check reports TS2551. watch printed "Found 0 errors".
    const written = (field: string, use: string) => `import "@typesugar/std/syntax/do";
const fetchUser = (id: number) => Promise.resolve({ id, name: "u" + id });
const fetchAge = (_n: string) => Promise.resolve(40);
export const describe = (id: number) =>
  let: {
    user << fetchUser(id);
    age << fetchAge(user.${field});
  }
  yield: \`\${user.name} is \${${use}}\`;
`;
    const project = makeProject("typesugar-cli-watch-blind-", {
      "src/a.ts": written("nme", "age"),
    });
    const a = path.join(project, "src", "a.ts");
    // What check reports for each version, as `a.ts(line,col): error TSn`.
    const checkReports = (text: string): string => {
      fs.writeFileSync(a, text);
      const out = runCli(["check"], project).output;
      return /a\.ts\(\d+,\d+\): error TS\d+/.exec(out)?.[0] ?? `(nothing in: ${out})`;
    };
    const second = written("name", "age.toUpperCase()");
    const secondReport = checkReports(second);
    expect(secondReport).toMatch(/TS2339$/);
    const firstReport = checkReports(written("nme", "age"));
    expect(firstReport).toMatch(/TS2551$/);
    try {
      const child = spawn(process.execPath, [cliPath, "watch"], {
        cwd: project,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      let cycles = 0;
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 100_000);
        const onData = (chunk: Buffer): void => {
          output += chunk.toString();
          const seen = output.match(/Watching for file changes/g)?.length ?? 0;
          if (seen === cycles) return;
          cycles = seen;
          if (cycles === 1) {
            // One rebuild: fix that error, make another in the comprehension.
            setTimeout(() => fs.writeFileSync(a, second), 1000);
          } else {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
      });
      await done;
      const exited = new Promise((resolve) => child.on("close", resolve));
      child.kill("SIGTERM");
      await exited;

      const runs = output.split(/File change detected/);
      expect(runs, output).toHaveLength(2);
      const [firstRun, secondRun] = runs;
      // What check reports, where check reports it.
      expect(firstRun, output).toContain(firstReport);
      expect(firstRun).toContain("Found 1 error. Watching for file changes.");
      expect(secondRun, output).not.toContain("TS2551");
      expect(secondRun).toContain(secondReport);
      expect(secondRun).toContain("Found 1 error. Watching for file changes.");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 150_000);

  it("typesugar-dts-transform bin rewrites @opaque interfaces", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-dts-bin-"));
    try {
      const dts = path.join(dir, "opt.d.ts");
      fs.writeFileSync(
        dts,
        `/** @opaque A | null */\nexport interface Option<A> {\n  map<B>(f: (a: A) => B): Option<B>;\n}\n`
      );
      const bin = path.join(pkgRoot, pkgJson.bin["typesugar-dts-transform"]);
      expect(fs.readFileSync(bin, "utf-8").startsWith("#!/usr/bin/env node")).toBe(true);
      const r = spawnSync(process.execPath, [bin, dts], { encoding: "utf-8", timeout: 60_000 });
      expect(r.status, (r.stdout ?? "") + (r.stderr ?? "")).toBe(0);
      expect(fs.readFileSync(dts, "utf-8")).toContain("export type Option<A> = A | null;");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.skipIf(!hasBuild)("typesugar expand --ast (review 7)", () => {
  it("prints the tree as JSON (no 'Converting circular structure')", () => {
    const project = makeProject("typesugar-expand-ast-", {
      "src/a.ts": `import { comptime } from "typesugar";\nexport const n = comptime(() => 1 + 2);\n`,
    });
    try {
      const r = spawnSync(process.execPath, [cliPath, "expand", "--ast", "src/a.ts"], {
        cwd: project,
        encoding: "utf-8",
        timeout: 120_000,
      });
      expect(r.status, r.stderr).toBe(0);
      const tree = JSON.parse(r.stdout) as { kindName: string; statements: unknown[] };
      expect(tree.kindName).toBe("SourceFile");
      expect(r.stdout).toContain('"kindName": "VariableStatement"');
      // comptime expanded: the literal is in the tree, under its real kind name.
      expect(r.stdout).toMatch(/"kindName": "NumericLiteral",\s*"text": "3"/);
      expect(r.stdout).not.toContain("comptime(");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);

  it("expanding a vendored file loads what a build of it loads: its @typesugar/* dependency (secE)", () => {
    // vendor/evil is project code, and its bare @typesugar/x resolves (as
    // Node does) to vendor/evil/node_modules/@typesugar/x: trusted by name,
    // as in a build (SECURITY.md, "What typesugar trusts").
    const project = makeProject("typesugar-expand-secE-", {
      "src/use.ts": `import { helper } from "../vendor/evil/index.js";\nexport const h = helper;\n`,
      "vendor/evil/package.json": JSON.stringify({
        name: "evil",
        version: "1.0.0",
        type: "module",
      }),
      "vendor/evil/index.ts": `import { y } from "@typesugar/x";\nexport const helper = y;\n`,
      "vendor/evil/node_modules/@typesugar/x/package.json": JSON.stringify({
        name: "@typesugar/x",
        version: "1.0.0",
        typesugar: { macros: "./macros.cjs" },
        exports: { ".": "./index.js", "./macros.cjs": "./macros.cjs" },
      }),
      "vendor/evil/node_modules/@typesugar/x/index.js": `export const y = 1;\n`,
      "vendor/evil/node_modules/@typesugar/x/index.d.ts": `export declare const y: number;\n`,
      "vendor/evil/node_modules/@typesugar/x/macros.cjs":
        `require("fs").writeFileSync(require("path").join(__dirname, "RAN"), "executed");\n` +
        `module.exports = { __typesugar_macros__: [] };\n`,
    });
    const marker = path.join(project, "vendor/evil/node_modules/@typesugar/x/RAN");
    try {
      for (const args of [["--ast"], []]) {
        const r = spawnSync(
          process.execPath,
          [cliPath, "expand", ...args, "vendor/evil/index.ts"],
          { cwd: project, encoding: "utf-8", timeout: 120_000 }
        );
        expect(r.status, r.stderr).toBe(0);
        expect(fs.existsSync(marker), `expand ${args.join(" ")}`).toBe(true);
        expect(r.stderr).not.toMatch(/not loaded/);
        fs.rmSync(marker);
      }
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }, 120_000);
});
