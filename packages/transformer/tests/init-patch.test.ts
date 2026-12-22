/**
 * Tests for `typesugar init`'s bundler-config patching (PEP-058 Wave 2).
 *
 * The pre-PEP-058 `patchBundlerConfig` computed-but-discarded its result
 * when a bundler config already existed — it never patched an existing
 * vite/webpack/rollup config, silently no-oping in the most common
 * brownfield case. These tests pin the repaired behavior.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { detectStack, patchBundlerConfig, injectPluginIntoConfig } from "../src/init.js";

describe("injectPluginIntoConfig", () => {
  it("patches an ESM vite config with an existing plugins array", () => {
    const input = `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
});
`;
    const result = injectPluginIntoConfig(input, "vite");
    expect(result).toBeDefined();
    expect(result).toContain('import typesugar from "unplugin-typesugar/vite";');
    expect(result).toContain("plugins: [typesugar(), react()]");
    // Import inserted after the last existing import, not at the top.
    const lines = result!.split("\n");
    expect(lines[2]).toBe('import typesugar from "unplugin-typesugar/vite";');
  });

  it("patches an empty plugins array without a trailing separator", () => {
    const input = `import { defineConfig } from "vite";

export default defineConfig({
  plugins: [],
});
`;
    const result = injectPluginIntoConfig(input, "vite");
    expect(result).toContain("plugins: [typesugar()]");
  });

  it("patches a multi-line plugins array", () => {
    const input = `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    react(),
  ],
});
`;
    const result = injectPluginIntoConfig(input, "vite");
    expect(result).toContain("plugins: [typesugar(), \n    react(),");
  });

  it("patches a CJS webpack config using require and .default", () => {
    const input = `const path = require("path");

module.exports = {
  entry: "./src/index.ts",
  plugins: [],
};
`;
    const result = injectPluginIntoConfig(input, "webpack");
    expect(result).toBeDefined();
    expect(result).toContain('const typesugar = require("unplugin-typesugar/webpack").default;');
    expect(result).toContain("plugins: [typesugar()]");
    // require inserted after the existing require.
    const lines = result!.split("\n");
    expect(lines[1]).toBe('const typesugar = require("unplugin-typesugar/webpack").default;');
  });

  it("returns undefined when there is no plugins array (caller falls back to hint)", () => {
    const input = `import { defineConfig } from "vite";
export default defineConfig({ build: { target: "es2020" } });
`;
    expect(injectPluginIntoConfig(input, "vite")).toBeUndefined();
  });

  it("adds the import after a multi-line import", () => {
    const input = `import {
  defineConfig,
} from "vite";

export default defineConfig({
  plugins: [],
});
`;
    expect(injectPluginIntoConfig(input, "vite")).toBe(`import {
  defineConfig,
} from "vite";
import typesugar from "unplugin-typesugar/vite";

export default defineConfig({
  plugins: [typesugar()],
});
`);
  });

  it.each([
    [
      "PostCSS's plugins",
      "vite",
      `export default { css: { postcss: { plugins: [autoprefixer()] } }, plugins: [react()] };\n`,
      `plugins: [autoprefixer()] } }, plugins: [typesugar(), react()]`,
    ],
    [
      "webpack's resolve plugins",
      "webpack",
      `module.exports = { resolve: { plugins: [paths()] }, plugins: [html()] };\n`,
      `resolve: { plugins: [paths()] }, plugins: [typesugar(), html()]`,
    ],
    [
      "an array in a comment",
      "vite",
      `// was: plugins: [vue()]\nexport default { plugins: [react()] };\n`,
      `// was: plugins: [vue()]\nexport default { plugins: [typesugar(), react()] }`,
    ],
  ] as const)(
    "adds the plugin to the config's own array, not to %s",
    (_, bundler, input, expected) => {
      expect(injectPluginIntoConfig(input, bundler)).toContain(expected);
    }
  );

  it("returns undefined when the only plugins array belongs to something else", () => {
    const input = `export default { css: { postcss: { plugins: [autoprefixer()] } } };\n`;
    expect(injectPluginIntoConfig(input, "vite")).toBeUndefined();
  });

  it.each([
    ["an arrow function", `export default defineConfig(({ mode }) => ({ plugins: [react()] }));`],
    [
      "a function body",
      `export default defineConfig(() => {\n  return { plugins: [react()] };\n});`,
    ],
    ["a const", `const config: UserConfig = { plugins: [react()] };\nexport default config;`],
    ["satisfies", `export default { plugins: [react()] } satisfies UserConfig;`],
  ])("finds the config in %s", (_, input) => {
    expect(injectPluginIntoConfig(input, "vite")).toContain("plugins: [typesugar(), react()]");
  });

  it.each([
    ["an array of configs", `export default [{ plugins: [a()] }, { plugins: [b()] }];`],
    [
      "two returns",
      `export default () => { if (x) return { plugins: [a()] }; return { plugins: [] }; };`,
    ],
    ["a spread that may replace the array", `export default { plugins: [a()], ...base };`],
  ])("leaves %s to the user", (_, input) => {
    expect(injectPluginIntoConfig(input, "rollup")).toBeUndefined();
  });

  it("adds the require before the config that uses it", () => {
    const input = `const config = { plugins: [] };\nconst smp = require("smp")();\nmodule.exports = config;\n`;
    expect(injectPluginIntoConfig(input, "webpack")).toMatch(
      /^const typesugar = require\(.*\nconst config = \{ plugins: \[typesugar\(\)\] \};/
    );
  });

  it.each([
    `import typesugar from "./my-plugin";`,
    `import typesugar = require("./my-plugin");`,
    `class typesugar {}`,
  ])("leaves a config that already has something named typesugar to the user: %s", (first) => {
    const input = `${first}\nexport default { plugins: [typesugar] };\n`;
    expect(injectPluginIntoConfig(input, "vite")).toBeUndefined();
  });

  it("keeps a #! line and a directive first", () => {
    expect(
      injectPluginIntoConfig(`#!/usr/bin/env node\nexport default { plugins: [] };\n`, "rollup")
    ).toMatch(/^#!\/usr\/bin\/env node\nimport typesugar /);
    expect(
      injectPluginIntoConfig(`"use strict";\nmodule.exports = { plugins: [] };\n`, "webpack")
    ).toMatch(/^"use strict";\nconst typesugar = require/);
  });
});

describe("detectStack", () => {
  let tmpDir: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-init-stack-"));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it.each(["bun.lock", "bun.lockb"])("detects bun from %s", (lockFile) => {
    fs.writeFileSync(path.join(tmpDir, lockFile), "");
    expect(detectStack(tmpDir).packageManager).toBe("bun");
  });

  it.each([
    ["vite", "vite.config.mjs"],
    ["vite", "vite.config.mts"],
    ["webpack", "webpack.config.cjs"],
    ["webpack", ".webpack/webpack.config.js"],
    ["rollup", "rollup.config.mjs"],
  ])("finds %s's %s", (bundler, file) => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ devDependencies: { [bundler]: "*" } })
    );
    fs.mkdirSync(path.dirname(path.join(tmpDir, file)), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, file), "");
    expect(detectStack(tmpDir).configFile).toBe(file);
  });

  it("finds the file Vite loads when there are two", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ devDependencies: { vite: "*" } })
    );
    fs.writeFileSync(path.join(tmpDir, "vite.config.ts"), "");
    fs.writeFileSync(path.join(tmpDir, "vite.config.js"), "");
    expect(detectStack(tmpDir).configFile).toBe("vite.config.js");
  });
});

describe("patchBundlerConfig", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-init-patch-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("patches an existing vite config in place", () => {
    const configPath = path.join(tmpDir, "vite.config.ts");
    fs.writeFileSync(
      configPath,
      `import { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [],\n});\n`
    );

    const result = patchBundlerConfig(tmpDir, "vite", "vite.config.ts");

    expect(result.patched).toBe(true);
    expect(result.created).toBe(false);
    const written = fs.readFileSync(configPath, "utf-8");
    expect(written).toContain("unplugin-typesugar/vite");
    expect(written).toContain("plugins: [typesugar()]");
  });

  it("is idempotent: reports alreadyConfigured on a second run", () => {
    const configPath = path.join(tmpDir, "vite.config.ts");
    fs.writeFileSync(
      configPath,
      `import { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [],\n});\n`
    );

    patchBundlerConfig(tmpDir, "vite", "vite.config.ts");
    const second = patchBundlerConfig(tmpDir, "vite", "vite.config.ts");

    expect(second.patched).toBe(false);
    expect(second.alreadyConfigured).toBe(true);
    const written = fs.readFileSync(configPath, "utf-8");
    expect(written.match(/typesugar\(\)/g)?.length).toBe(1);
  });

  it.each([
    `import { unplugin as typesugar } from "unplugin-typesugar";\nexport default { plugins: [typesugar.vite()] };\n`,
    `import ts from "unplugin-typesugar/rolldown";\nexport default { plugins: [ts()] };\n`,
    `import ts from "typesugar/vite";\nexport default { plugins: [ts()] };\n`,
    `import ts = require("unplugin-typesugar/vite");\nexport = { plugins: [ts.default()] };\n`,
  ])("recognises the plugin from another entry: %s", (original) => {
    fs.writeFileSync(path.join(tmpDir, "vite.config.ts"), original);
    expect(patchBundlerConfig(tmpDir, "vite", "vite.config.ts").alreadyConfigured).toBe(true);
    expect(fs.readFileSync(path.join(tmpDir, "vite.config.ts"), "utf-8")).toBe(original);
  });

  it.each([
    `import type { TypesugarPluginOptions } from "unplugin-typesugar";`,
    `import type plugin = require("unplugin-typesugar/vite");`,
    `import { type TypesugarPluginOptions } from "unplugin-typesugar";`,
  ])("a type is not the plugin: %s", (first) => {
    fs.writeFileSync(
      path.join(tmpDir, "vite.config.ts"),
      `${first}\nexport default { plugins: [] };\n`
    );
    expect(patchBundlerConfig(tmpDir, "vite", "vite.config.ts").patched).toBe(true);
  });

  it("still creates a fresh config when none exists", () => {
    const result = patchBundlerConfig(tmpDir, "vite", undefined);
    expect(result.created).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, "vite.config.ts"))).toBe(true);
  });

  it("falls back to hint (patched: false, file set) for a config with no plugins array", () => {
    const configPath = path.join(tmpDir, "vite.config.ts");
    const original = `import { defineConfig } from "vite";\nexport default defineConfig({});\n`;
    fs.writeFileSync(configPath, original);

    const result = patchBundlerConfig(tmpDir, "vite", "vite.config.ts");

    expect(result.patched).toBe(false);
    expect(result.alreadyConfigured).toBeUndefined();
    expect(result.file).toBe("vite.config.ts");
    // Untouched — nothing half-written.
    expect(fs.readFileSync(configPath, "utf-8")).toBe(original);
  });

  it("leaves esbuild build scripts hint-only even when they have a plugins array", () => {
    const configPath = path.join(tmpDir, "build.js");
    const original = `const { build } = require("esbuild");\nbuild({ plugins: [] });\n`;
    fs.writeFileSync(configPath, original);

    const result = patchBundlerConfig(tmpDir, "esbuild", "build.js");

    expect(result.patched).toBe(false);
    expect(fs.readFileSync(configPath, "utf-8")).toBe(original);
  });

  it("does not overwrite an esbuild project's own build.js", () => {
    const original = `require("esbuild").build({ entryPoints: ["src/main.ts"] });\n`;
    fs.writeFileSync(path.join(tmpDir, "build.js"), original);

    const result = patchBundlerConfig(tmpDir, "esbuild", detectStack(tmpDir).configFile);

    expect(result).toEqual({ created: false, patched: false, file: "build.js" });
    expect(fs.readFileSync(path.join(tmpDir, "build.js"), "utf-8")).toBe(original);
  });

  it("does nothing for next (unsupported) and none", () => {
    expect(patchBundlerConfig(tmpDir, "next", "next.config.js")).toEqual({
      created: false,
      patched: false,
    });
    expect(patchBundlerConfig(tmpDir, "none", undefined)).toEqual({
      created: false,
      patched: false,
    });
  });
});
