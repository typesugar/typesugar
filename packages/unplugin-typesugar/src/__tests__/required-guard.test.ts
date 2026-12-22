/**
 * `import "typesugar/required"` with esbuild and Vite: a build with the plugin
 * passes, one without it fails on the guard, and Vite's dependency pre-scan,
 * which reads the files as written, doesn't trip over it.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as esbuild from "esbuild";
import { unpluginFactory } from "../unplugin.js";
import typesugar from "../esbuild.js";

let dir: string;
let entry: string;

beforeEach(() => {
  // Inside the repo so `typesugar` resolves from the root node_modules.
  dir = fs.mkdtempSync(path.join(__dirname, "__fixture_required_"));
  entry = path.join(dir, "main.ts");
  fs.writeFileSync(entry, `import "typesugar/required";\nexport const a = 1;\n`);
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "ESNext", moduleResolution: "Bundler", skipLibCheck: true },
      files: ["main.ts"],
    })
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function build(plugins: esbuild.Plugin[]) {
  return esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    logLevel: "silent",
    plugins,
  });
}

describe("typesugar/required", () => {
  it("builds with the plugin", async () => {
    const plugin = typesugar({ tsconfig: path.join(dir, "tsconfig.json") });
    const result = await build([plugin as esbuild.Plugin]);
    expect(result.outputFiles[0].text).not.toContain('required"');
  });

  it("fails without the plugin, at the guard", async () => {
    await expect(build([])).rejects.toThrow(
      'main.ts:1:7: ERROR: Could not resolve "typesugar/required"'
    );
  });

  it("is resolved only for Vite's dependency scan", () => {
    const plugin = unpluginFactory({}, { framework: "vite" } as never) as {
      vite: { resolveId(id: string, importer?: string, options?: { scan?: boolean }): unknown };
    };
    const { resolveId } = plugin.vite;
    expect(resolveId("typesugar/required", entry, { scan: true })).toEqual({
      id: "typesugar/required",
      external: true,
    });
    expect(resolveId("typesugar/required", entry, {})).toBeNull();
    expect(resolveId("typesugar", entry, { scan: true })).toBeNull();
  });
});
