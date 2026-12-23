/**
 * A call that breaks a `requires` (PEP-069 Wave 6) in `typesugar build`, `check`
 * and `watch`: an error, unless `// @ts-expect-error` accepts it, and then the
 * directive isn't reported as unused. Run as the built CLI on a small project.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import type { ContractsReportJson } from "../src/contracts-report.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

const LIB = `import "@typesugar/contracts/syntax";

export function clamp(x: number, lo: number, hi: number): number {
  requires: {
    lo <= hi;
  }
  return Math.min(Math.max(x, lo), hi);
}
`;
const GOOD = `import { clamp } from "./lib.js";

export const percent = (x: number): number => clamp(x, 0, 100);
export const from = (x: number, lo: number): number => clamp(x, lo, 100);
export const fails = (x: number): number => {
  // @ts-expect-error: a test, say
  return clamp(x, 100, 0);
};
`;
const BROKEN = `import { clamp } from "./lib.js";

export const broken = (x: number): number => clamp(x, 100, 0);
// @ts-expect-error
export const fine = (x: number): number => clamp(x, 0, 100);
`;

describe.runIf(hasBuild)("a call that breaks a requires, on the command line", () => {
  let dir: string;
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      cwd: dir,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    return { status: r.status, output: r.stdout + r.stderr, stdout: r.stdout };
  };
  const write = (name: string, text: string): void =>
    fs.writeFileSync(path.join(dir, "src", name), text);

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-expected-errors-")));
    const nodeModules = path.resolve(pkgRoot, "..", "..", "node_modules");
    fs.symlinkSync(nodeModules, path.join(dir, "node_modules"), "dir");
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
          outDir: "dist",
        },
        include: ["src"],
      })
    );
    fs.writeFileSync(
      path.join(dir, ".typesugarrc.json"),
      JSON.stringify({ contracts: { proveAtCompileTime: true } })
    );
    fs.mkdirSync(path.join(dir, "src"));
    write("lib.ts", LIB);
    write("app.ts", GOOD);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const COMMANDS = [["check"], ["check", "--check=expanded"], ["build"]];

  it.each(COMMANDS)("accepted by a directive: %s %s", (...args) => {
    const { status, output } = cli(...args.filter(Boolean));
    expect(output).not.toMatch(/TS2578|TS9901/);
    expect(status, output).toBe(0);
  });

  it.each(COMMANDS)("an error without one, as an unused directive is: %s %s", (...args) => {
    write("broken.ts", BROKEN);
    try {
      const { status, output } = cli(...args.filter(Boolean));
      expect(status).toBe(1);
      expect(output).toMatch(/broken\.ts[:(]3\b.*TS9901|TS9901[^]*broken\.ts:3\b/);
      expect(output).toContain("it requires lo <= hi, but lo is 100 and hi is 0");
      expect(output).toContain("Unused '@ts-expect-error' directive");
      expect(output).not.toMatch(/app\.ts/);
    } finally {
      fs.rmSync(path.join(dir, "src", "broken.ts"));
    }
  });

  it("counted by the report", () => {
    const { status, stdout } = cli("check", "--contracts-report");
    expect(status).toBe(0);
    expect(stdout).toContain(
      "src/lib.ts:5:5  clamp requires lo <= hi  call sites: 1 proven, 1 unknown, 1 violated"
    );
    const report = JSON.parse(
      cli("check", "--contracts-report=json").stdout
    ) as ContractsReportJson;
    expect(report.conditions.map((c) => c.callSites)).toEqual([
      { proven: 1, unknown: 1, violated: 1 },
    ]);
    expect(report.publishedRequires).toEqual([]);
  });

  it("in a watch", async () => {
    const watch = spawn(process.execPath, [cliPath, "watch"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    watch.stdout.on("data", (text) => (output += text));
    watch.stderr.on("data", (text) => (output += text));
    const until = async (pattern: RegExp): Promise<void> => {
      for (let i = 0; i < 600 && !pattern.test(output); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(output).toMatch(pattern);
    };
    try {
      await until(/Found 0 errors/);
      expect(output).not.toMatch(/TS2578|TS9901/);
      output = "";
      write("app.ts", GOOD.replace("// @ts-expect-error: a test, say", ""));
      await until(/TS9901/);
      output = "";
      write("app.ts", GOOD);
      await until(/Found 0 errors/);
      expect(output).not.toMatch(/TS2578|TS9901/);
    } finally {
      watch.kill();
      await new Promise((resolve) => watch.once("exit", resolve));
      write("app.ts", GOOD);
    }
  }, 120_000);
});
