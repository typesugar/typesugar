/**
 * `typesugar check --contracts-report` (PEP-069 Wave 2), run as the built CLI
 * on a small project.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import type { ContractsReportJson } from "../src/contracts-report.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

const MAIN = `import "typesugar/required";
import "@typesugar/contracts/syntax";
import { unsafeRefine, type Port, type Positive, type Vec } from "@typesugar/type-system";

export function area(width: Positive, height: Positive): number {
  requires: {
    width > 0;
    height < 100;
    1 < 2;
  }
  return width * height;
}

export const port = unsafeRefine<Port>(80);

import { forall } from "@typesugar/contracts";
export function total(xs: Vec<Positive, number>): number {
  requires: forall(xs, (x) => x > 0);
  return xs.reduce((sum, x) => sum + x, 0);
}

import { cfg } from "typesugar";
// Not in the JavaScript, so not in the report.
export const debug = cfg("nope", () => {
  function half(n: number): number {
    requires: n > 7;
    return n / 2;
  }
  return half(unsafeRefine<Positive>(8));
}, null);
`;

describe.runIf(hasBuild)("typesugar check --contracts-report", () => {
  let dir: string;
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      cwd: dir,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const configure = (contracts: object) =>
    fs.writeFileSync(path.join(dir, ".typesugarrc.json"), JSON.stringify({ contracts }));

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-contracts-report-")));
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
        },
        include: ["src"],
      })
    );
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "main.ts"), MAIN);
    configure({ proveAtCompileTime: true });
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("lists each removed check and what it trusts", () => {
    const { status, stdout, stderr } = cli("check", "--contracts-report");
    expect(status, stderr).toBe(0);
    expect(stdout).toContain(
      "2 checks removed by proof, 1 guarded, 1 kept, 0 stripped by configuration"
    );
    expect(stdout).toContain("src/main.ts:7:5  area requires width > 0  [");
    expect(stdout).toMatch(/refined-parameter width: Positive, so .*width > 0/);
    expect(stdout).toContain("1 more removed check trusts nothing");
    expect(stdout).toContain(
      "Guarded checks, skipped when the arrays they are about are frozen. That says they can't " +
        "change now, not that their elements were ever tested, so each one trusts:\n" +
        "  src/main.ts:18:13  total requires forall(xs, (x) => x > 0)  ["
    );
    expect(stdout).toMatch(/refined-element xs: Vec<Positive, number>, so element > 0/);
    expect(stdout).toContain("src/main.ts:14:21  unsafeRefine: Port");
    expect(stdout).not.toContain("height < 100");
  });

  it("as JSON, with nothing else on stdout and every condition in it", () => {
    const { status, stdout, stderr } = cli("check", "--contracts-report=json", "--verbose");
    expect(status, stderr).toBe(0);
    const report = JSON.parse(stdout) as ContractsReportJson;
    expect(report.version).toBe(1);
    expect(report.totals).toEqual({ removed: 2, guarded: 1, kept: 1, stripped: 0 });
    expect(report.conditions.map((c) => [c.line, c.condition, c.outcome])).toEqual([
      [7, "width > 0", "removed"],
      [8, "height < 100", "kept"],
      [9, "1 < 2", "removed"],
      [18, "forall(xs, (x) => x > 0)", "guarded"],
    ]);
    expect(report.conditions[0].trusts.map((t) => t.source)).toEqual(["refined-parameter"]);
  });

  it("still fails on an error, and says when proving is off", () => {
    configure({ proveAtCompileTime: false });
    fs.writeFileSync(
      path.join(dir, "src", "bad.ts"),
      `import type { Positive } from "@typesugar/type-system";\nexport const bad = -1 as Positive;\n`
    );
    try {
      const { status, stdout, stderr } = cli("check", "--contracts-report");
      expect(status).toBe(1);
      expect(stderr).toContain("casts to the refined type Positive");
      expect(stdout).toContain("contracts.proveAtCompileTime is off");
    } finally {
      fs.rmSync(path.join(dir, "src", "bad.ts"));
      configure({ proveAtCompileTime: true });
    }
  });

  it("is an option of check, and takes text or json", () => {
    expect(cli("build", "--contracts-report").status).toBe(1);
    const { status, stderr } = cli("check", "--contracts-report=xml");
    expect(status).toBe(1);
    expect(stderr).toContain('takes "text" or "json"');
  });
});
