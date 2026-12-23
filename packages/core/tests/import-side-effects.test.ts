/**
 * `package.json` declares `sideEffects: false`, and a config file is a program:
 * loading `@typesugar/core` must not run it.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const RAN = "__typesugarConfigFileRan";
const flags = globalThis as unknown as Record<string, unknown>;
let project: string;
let originalCwd: string;

beforeEach(async () => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-import-")));
  // Stops the upward search here.
  fs.mkdirSync(path.join(project, ".git"));
  fs.writeFileSync(
    path.join(project, "typesugar.config.cjs"),
    `globalThis.${RAN} = true;\nmodule.exports = { tracing: true };\n`
  );
  originalCwd = process.cwd();
  process.chdir(project);
  delete flags[RAN];
  vi.resetModules();
  // The config store outlives a module reset; without this, only the first
  // test in the file would find it empty.
  (await import("../src/config.js")).config.reset();
  vi.resetModules();
});

afterEach(async () => {
  process.chdir(originalCwd);
  (await import("../src/config.js")).config.reset();
  delete flags[RAN];
  fs.rmSync(project, { recursive: true, force: true });
});

it("importing core does not run the project's config file", async () => {
  await import("../src/index.js");
  expect(flags[RAN]).toBeUndefined();
});

it("a tracer reads the config the first time it is asked whether it is enabled", async () => {
  const { ResolutionTracer } = await import("../src/index.js");
  const tracer = new ResolutionTracer();
  expect(flags[RAN]).toBeUndefined();
  expect(tracer.isEnabled()).toBe(true);
  expect(flags[RAN]).toBe(true);
});

it("enable() and disable() win over the config file", async () => {
  const { ResolutionTracer } = await import("../src/index.js");
  const tracer = new ResolutionTracer();
  tracer.disable();
  expect(tracer.isEnabled()).toBe(false);
  expect(flags[RAN]).toBeUndefined();
});
