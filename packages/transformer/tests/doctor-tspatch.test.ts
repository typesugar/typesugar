/**
 * Tests for `typesugar doctor`'s ts-patch detection (PEP-058 Wave 2).
 *
 * The pre-PEP-058 check grepped all of typescript.js for the bare substring
 * "tsp", which false-positives on identifiers like "tspan" in unpatched
 * builds. The repaired check looks for ts-patch's definitive
 * `/// tsp-module:` header marker in the file head.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  checkPrepareScript,
  checkTransformerPackage,
  checkTransformerPlugin,
  checkTsPatch,
  checkTsPatchActive,
  checkTypeScript,
  checkUnplugin,
} from "../src/doctor.js";

function writeTypescriptJs(tmpDir: string, content: string): void {
  const libDir = path.join(tmpDir, "node_modules", "typescript", "lib");
  fs.mkdirSync(libDir, { recursive: true });
  fs.writeFileSync(path.join(libDir, "typescript.js"), content);
}

describe("checkTsPatchActive", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-doctor-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("passes for a ts-patch-patched typescript.js (tsp-module header)", () => {
    writeTypescriptJs(
      tmpDir,
      `/// tsp-module: {"tsVersion":"5.9.3","patchDetail":{}}\n/// :tsp-module\n"use strict";\nvar ts = {};\n`
    );
    expect(checkTsPatchActive(tmpDir).status).toBe("pass");
  });

  it("fails for an unpatched typescript.js — even one containing 'tspan' (the old false positive)", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ devDependencies: { "ts-patch": "^3.0.0" } })
    );
    writeTypescriptJs(
      tmpDir,
      `"use strict";\n// renders an SVG tspan element in diagnostics output\nvar tspanKind = 1;\nvar ts = {};\n`
    );
    const result = checkTsPatchActive(tmpDir);
    expect(result.status).toBe("fail");
    expect(result.fix).toContain("ts-patch install");
  });

  it("skips when typescript is not installed", () => {
    expect(checkTsPatchActive(tmpDir).status).toBe("skip");
  });
});

/**
 * The ts-patch checks apply to a project that compiles through a patched
 * tsc. One that builds with `typesugar build`, runs under `node --import
 * typesugar/register` or uses a bundler plugin needs neither ts-patch nor
 * the tsconfig transform plugin; doctor used to fail it unless
 * unplugin-typesugar was a direct dependency.
 */
describe("ts-patch checks only for a project that uses a patched tsc", () => {
  let tmpDir: string;
  const write = (files: Record<string, unknown>) => {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(tmpDir, name), JSON.stringify(content));
    }
  };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-doctor-"));
    writeTypescriptJs(tmpDir, `"use strict";\nvar ts = {};\n`);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("typesugar build / node --import typesugar/register: all skipped", () => {
    write({
      "package.json": {
        type: "module",
        scripts: {
          build: "typesugar build",
          start: "node --import typesugar/register src/main.ts",
        },
        devDependencies: { typesugar: "^1.0.0", typescript: "^5.9.0" },
      },
      "tsconfig.json": { compilerOptions: { strict: true } },
    });
    for (const check of [
      checkTsPatch,
      checkTsPatchActive,
      checkPrepareScript,
      checkTransformerPlugin,
    ]) {
      const result = check(tmpDir);
      expect(result.status, `${result.name}: ${result.message}`).toBe("skip");
    }
  });

  it("a tsconfig transform plugin and a tsc build script without ts-patch: fails", () => {
    write({
      "package.json": {
        scripts: { build: "tsc -p ." },
        devDependencies: { typesugar: "^1.0.0", typescript: "^5.9.0" },
      },
      "tsconfig.json": { compilerOptions: { plugins: [{ transform: "@typesugar/transformer" }] } },
    });
    expect(checkTsPatch(tmpDir).status).toBe("fail");
    expect(checkTsPatchActive(tmpDir).status).toBe("fail");
    expect(checkTransformerPlugin(tmpDir).status).toBe("pass");
  });

  it("ts-patch installed without the transform plugin: the plugin check fails", () => {
    write({
      "package.json": {
        scripts: { build: "tspc", prepare: "ts-patch install -s" },
        devDependencies: { "ts-patch": "^3.0.0", typescript: "^5.9.0" },
      },
      "tsconfig.json": { compilerOptions: {} },
    });
    expect(checkTransformerPlugin(tmpDir).status).toBe("fail");
    expect(checkTsPatch(tmpDir).status).toBe("pass");
    expect(checkPrepareScript(tmpDir).status).toBe("pass");
  });

  it.each([
    [
      "unplugin-typesugar",
      { "unplugin-typesugar": "^1.0.0" },
      `import typesugar from "unplugin-typesugar/vite";\nexport default { plugins: [typesugar()] };`,
    ],
    [
      "typesugar/vite",
      {},
      `import typesugar from "typesugar/vite";\nexport default { plugins: [typesugar()] };`,
    ],
  ])("ts-patch beside the bundler plugin from %s: all skipped", (_, plugin, viteConfig) => {
    write({
      "package.json": {
        scripts: { build: "tsc --noEmit && vite build" },
        devDependencies: { ...plugin, "ts-patch": "^3.0.0", typescript: "^5.9.0", vite: "^6.0.0" },
      },
      "tsconfig.json": { compilerOptions: {} },
    });
    fs.writeFileSync(path.join(tmpDir, "vite.config.ts"), viteConfig);
    expect(checkTransformerPlugin(tmpDir).status).toBe("skip");
    expect(checkTsPatchActive(tmpDir).status).toBe("skip");
    expect(checkPrepareScript(tmpDir).status).toBe("skip");
    expect(checkUnplugin(tmpDir).status).toBe("pass");
  });

  it.each([
    ["installed", {}],
    ["declared", { "unplugin-typesugar": "^1.0.0" }],
  ])("warns about a bundler that doesn't use the plugin, though it is %s", (_, plugin) => {
    write({
      "package.json": {
        dependencies: { typesugar: "^1.0.0" },
        devDependencies: { vite: "^6.0.0", ...plugin },
      },
      "tsconfig.json": { compilerOptions: {} },
    });
    fs.writeFileSync(path.join(tmpDir, "vite.config.ts"), "export default { plugins: [] };");
    fs.mkdirSync(path.join(tmpDir, "node_modules", "unplugin-typesugar"), { recursive: true });
    const { status, fix } = checkUnplugin(tmpDir);
    expect(status).toBe("warn");
    expect(fix).toContain("vite.config.ts");
  });

  it.each([
    ["tsup.config.ts", `import { withTypesugar } from "typesugar/tsup";`, {}],
    ["vitest.config.mts", `import typesugar from "typesugar/vite";`, {}],
    ["build.mjs", `import typesugar from "typesugar/esbuild";`, { build: "node ./build.mjs" }],
  ])("finds the plugin in %s", (file, text, scripts) => {
    const bundler = file.startsWith("vitest") ? "vite" : "esbuild";
    write({
      "package.json": { scripts, devDependencies: { typesugar: "^1.0.0", [bundler]: "*" } },
      "tsconfig.json": { compilerOptions: {} },
    });
    fs.writeFileSync(path.join(tmpDir, file), text);
    expect(checkUnplugin(tmpDir).status).toBe("pass");
  });

  it("a Vitest config with the plugin doesn't stand for the build", () => {
    write({
      "package.json": {
        scripts: { build: "tsc -p tsconfig.build.json" },
        devDependencies: { "ts-patch": "^3.0.0", typescript: "^5.9.0", vite: "*", vitest: "*" },
      },
      "tsconfig.json": { compilerOptions: {} },
    });
    fs.writeFileSync(
      path.join(tmpDir, "vitest.config.ts"),
      `import typesugar from "typesugar/vite";`
    );
    expect(checkPrepareScript(tmpDir).status).toBe("warn");
    expect(checkUnplugin(tmpDir).status).toBe("pass");
    fs.writeFileSync(path.join(tmpDir, "vite.config.ts"), "export default { plugins: [] };");
    expect(checkUnplugin(tmpDir).status).toBe("warn");
  });

  it.each([
    [["next.config.js", "vite.config.ts"], "plugins` in vite.config.ts (or run typesugar init)"],
    [["tsup.config.ts"], "wrap the config in tsup.config.ts in withTypesugar()"],
    [["vitest.config.ts"], "plugins` in vitest.config.ts"],
  ])("says how to use the plugin in %s", (files, advice) => {
    const tool = files[0].startsWith("tsup") ? "tsup" : "vite";
    write({ "package.json": { devDependencies: { [tool]: "*" } } });
    for (const file of files) fs.writeFileSync(path.join(tmpDir, file), "export default {};");
    const { status, fix } = checkUnplugin(tmpDir);
    expect(status).toBe("warn");
    expect(fix).toContain(advice);
  });

  it("a script argument that is a directory named like a file is not read", () => {
    write({
      "package.json": { scripts: { build: "x src/chart.js" }, devDependencies: { vite: "*" } },
    });
    fs.mkdirSync(path.join(tmpDir, "src", "chart.js"), { recursive: true });
    expect(checkUnplugin(tmpDir).message).toContain("doesn't use unplugin-typesugar");
  });

  it("can't tell what an esbuild script it doesn't know does", () => {
    write({
      "package.json": { devDependencies: { esbuild: "*" } },
      "tsconfig.json": { compilerOptions: {} },
    });
    expect(checkUnplugin(tmpDir).status).toBe("skip");
  });

  it("a bundler plugin beside a tspc build still needs the transform plugin", () => {
    write({
      "package.json": {
        scripts: { build: "tspc -p ." },
        devDependencies: { "unplugin-typesugar": "^1.0.0", "ts-patch": "^3.0.0" },
      },
      "tsconfig.json": { compilerOptions: {} },
    });
    expect(checkTransformerPlugin(tmpDir).status).toBe("fail");
  });
});

/** A workspace often declares and installs its tools at the root only. */
describe("a workspace package that relies on the root's node_modules", () => {
  let root: string;
  let pkg: string;
  const write = (file: string, content: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(content));
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-doctor-ws-"));
    pkg = path.join(root, "packages", "a");
    write("package.json", {
      workspaces: ["packages/*"],
      scripts: { prepare: "ts-patch install -s" },
      devDependencies: { typescript: "^5.9.0", "ts-patch": "^3.0.0", typesugar: "^1.0.0" },
    });
    write("packages/a/package.json", { scripts: { build: "tsc -p ." } });
    write("packages/a/tsconfig.json", {
      compilerOptions: { plugins: [{ transform: "@typesugar/transformer" }] },
    });
    write("node_modules/ts-patch/package.json", { version: "3.3.0" });
    write("node_modules/typesugar/package.json", { version: "1.0.0" });
    write("node_modules/typescript/package.json", { version: "5.9.3" });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("passes when the root's TypeScript is supported and patched", () => {
    writeTypescriptJs(root, "/// tsp-module: {}\n");
    for (const check of [
      checkTypeScript,
      checkTransformerPackage,
      checkTsPatch,
      checkTsPatchActive,
      checkPrepareScript,
    ]) {
      const result = check(pkg);
      expect(result.status, `${result.name}: ${result.message}`).toBe("pass");
    }
  });

  it("still fails when the root's TypeScript is not patched", () => {
    writeTypescriptJs(root, "var ts = {};\n");
    expect(checkTsPatchActive(pkg).status).toBe("fail");
  });
});
