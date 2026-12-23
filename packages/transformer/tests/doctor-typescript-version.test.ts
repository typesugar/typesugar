/**
 * `typesugar doctor`'s TypeScript checks. typesugar brings its own TypeScript 6,
 * so no version in the project stops it, but what runs in the project's own
 * needs 6 there, and 5.9 has other defaults.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "node:url";
import { config } from "@typesugar/core";
import {
  checkLanguageServicePlugin,
  checkMacroPackageTypeScript,
  checkPrepareScript,
  checkTransformerPlugin,
  checkTsPatch,
  checkTsPatchActive,
  checkTypeScript,
} from "../src/doctor.js";

function writeProject(dir: string, declared: string, installed?: string): void {
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "p", devDependencies: { typescript: declared } })
  );
  if (installed) {
    const tsDir = path.join(dir, "node_modules", "typescript");
    fs.mkdirSync(tsDir, { recursive: true });
    fs.writeFileSync(
      path.join(tsDir, "package.json"),
      JSON.stringify({ name: "typescript", version: installed })
    );
  }
}

describe("checkTypeScript", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-doctor-ts-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const change = (file: string, edit: (json: Record<string, unknown>) => void) => {
    const at = path.join(tmpDir, file);
    const json = fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, "utf-8")) : {};
    edit(json);
    fs.writeFileSync(at, JSON.stringify(json));
  };
  const listEditorPlugin = () =>
    change("tsconfig.json", (json) => {
      json.compilerOptions = { plugins: [{ name: "@typesugar/transformer/language-service" }] };
    });

  it("warns for an installed 5.9.3, and suggests 6", () => {
    writeProject(tmpDir, "latest", "5.9.3");
    const r = checkTypeScript(tmpDir);
    expect(r.status).toBe("warn");
    expect(r.message).toContain("TypeScript 5.9.3");
    expect(r.message).toContain("its errors differ from tsc's");
    expect(r.fix).toBe("npm install --save-dev typescript@6");
  });

  it("passes for an installed 7.1.2 that nothing of typesugar's runs in", () => {
    writeProject(tmpDir, "latest", "7.1.2");
    fs.writeFileSync(path.join(tmpDir, "tsconfig.json"), "{}");
    expect(checkTypeScript(tmpDir)).toMatchObject({
      status: "pass",
      message: "7.1.2; typesugar runs on its own TypeScript 6",
    });
    expect(checkLanguageServicePlugin(tmpDir).status).toBe("skip");
  });

  it.each<[string, () => void, string]>([
    ["the editor plugin in tsconfig.json", listEditorPlugin, "your editor"],
    [
      "tspc",
      () => change("package.json", (json) => (json.scripts = { build: "tspc" })),
      "ts-patch",
    ],
    [
      "ts-loader",
      () => change("package.json", (json) => (json.dependencies = { "ts-loader": "^9.0.0" })),
      "ts-loader",
    ],
  ])("warns for an installed 7.1.2 with %s", (_, edit, reason) => {
    writeProject(tmpDir, "latest", "7.1.2");
    edit();
    const r = checkTypeScript(tmpDir);
    expect(r.status).toBe("warn");
    expect(r.message).toContain(`${reason} can't run typesugar on 7.1.2`);
    expect(r.fix).toBe("npm install --save-dev typescript@6");
  });

  it.each<[string, Record<string, object>]>([
    ["installed for another package", {}],
    [
      "beside typesugar's own plugin",
      { devDependencies: { "ts-loader": "^9.0.0", "unplugin-typesugar": "^1.0.0" } },
    ],
  ])("passes for an installed 7.1.2 with a ts-loader %s", (_, manifest) => {
    writeProject(tmpDir, "latest", "7.1.2");
    fs.mkdirSync(path.join(tmpDir, "node_modules", "ts-loader"));
    change("package.json", (json) => Object.assign(json, manifest));
    expect(checkTypeScript(tmpDir).status).toBe("pass");
  });

  it.each<[string, Record<string, object>, string, string]>([
    ["a script that runs tspc", { scripts: { build: "tspc" } }, "fail", "run it: build"],
    [
      // As `typesugar init` leaves a Vite project on 6.
      "a prepare script, beside a bundler plugin",
      {
        scripts: { prepare: "ts-patch install -s", build: "vite build" },
        devDependencies: { "ts-patch": "^4.0.1", "unplugin-typesugar": "^1.0.0" },
      },
      "fail",
      "run it: prepare",
    ],
    ["the package alone", { devDependencies: { "ts-patch": "^4.0.1" } }, "warn", "expand macros"],
    [
      "tsc and the transform plugin",
      { scripts: { lint: "tsc --noEmit" } },
      "warn",
      "expand macros",
    ],
  ])("tells a project on 7 to drop ts-patch, with %s", (_, manifest, status, text) => {
    writeProject(tmpDir, "latest", "7.1.2");
    change("package.json", (json) => Object.assign(json, manifest));
    change("tsconfig.json", (json) => {
      json.compilerOptions = { plugins: [{ transform: "@typesugar/transformer" }] };
    });
    const active = checkTsPatchActive(tmpDir);
    expect(active.status).toBe(status);
    expect(active.message).toContain(text);
    expect(checkTypeScript(tmpDir).status).toBe("warn");
    // Nothing tells it to set up more of ts-patch.
    for (const check of [checkTsPatch, checkPrepareScript, checkTransformerPlugin]) {
      expect(check(tmpDir).status).toBe("skip");
    }
  });

  it("finds the ts-patch of the workspace that has the project's TypeScript 7", () => {
    writeProject(tmpDir, "latest", "7.1.2");
    change("package.json", (json) => (json.scripts = { prepare: "ts-patch install -s" }));
    const inside = path.join(tmpDir, "packages", "a");
    fs.mkdirSync(inside, { recursive: true });
    fs.writeFileSync(path.join(inside, "package.json"), '{"name":"a"}');
    const active = checkTsPatchActive(inside);
    expect(active.status).toBe("fail");
    expect(active.message).toContain("run it: prepare (in ../../package.json)");
  });

  it("leaves the ts-patch of another transformer alone on 5.9", () => {
    writeProject(tmpDir, "latest", "5.9.3");
    const devDependencies = {
      "ts-patch": "^3.3.0",
      typia: "^9.0.0",
      "unplugin-typesugar": "^1.0.0",
    };
    change("package.json", (json) =>
      Object.assign(json, { scripts: { prepare: "ts-patch install" }, devDependencies })
    );
    expect(checkTsPatchActive(tmpDir).status).toBe("skip");
  });

  it("warns that an old Node.js can't run outside macro packages next to TypeScript 7", () => {
    writeProject(tmpDir, "latest", "7.1.2");
    expect(checkMacroPackageTypeScript(tmpDir, false).status).toBe("skip");
    config.set({ security: { allowedMacroPackages: ["some-macros"] } });
    try {
      expect(checkMacroPackageTypeScript(tmpDir, false).status).toBe("warn");
      expect(checkMacroPackageTypeScript(tmpDir, true).status).toBe("pass");
      writeProject(tmpDir, "latest", "6.0.3");
      expect(checkMacroPackageTypeScript(tmpDir, false).status).toBe("pass");
    } finally {
      config.reset();
    }
  });

  it("reads the approved macro packages from the project's config", () => {
    const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
    const line = (approved: string[]) => {
      writeProject(tmpDir, "latest", "7.1.2");
      change("package.json", (json) => {
        json.typesugar = { security: { allowedMacroPackages: approved } };
      });
      const { stdout } = spawnSync(process.execPath, [cli, "doctor"], {
        cwd: tmpDir,
        encoding: "utf-8",
      });
      return stdout.split("\n").find((l) => l.includes("Macro packages from outside typesugar"));
    };
    expect(line([])).toContain("○");
    expect(line(["some-macros"])).toMatch(/[✓⚠]/);
  });

  it("uses the installed version over the declared range", () => {
    writeProject(tmpDir, "latest", "6.0.3");
    expect(checkTypeScript(tmpDir)).toMatchObject({ status: "pass", message: "v6.0.3" });
  });

  it.each([
    ["^6.0.0", "pass"],
    ["7.x", "pass"],
    ["^5.9.0", "warn"],
    // These don't say which version they are.
    ["latest", "none is installed"],
    ["*", "none is installed"],
    [">=5 <7", "none is installed"],
    ["catalog:react18", "none is installed"],
    ["npm:@typescript/native-preview@latest", "none is installed"],
  ])("judges the declared %s when nothing is installed", (declared, result) => {
    writeProject(tmpDir, declared);
    fs.writeFileSync(path.join(tmpDir, "tsconfig.json"), "{}");
    const r = checkTypeScript(tmpDir);
    expect(result.startsWith("none") ? r.message : r.status).toContain(result);
    if (result.startsWith("none")) {
      expect(checkLanguageServicePlugin(tmpDir).status).toBe("skip");
    }
  });

  it("passes for a project without TypeScript", () => {
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "p" }));
    expect(checkTypeScript(tmpDir).status).toBe("pass");
  });

  it("warns for a project without TypeScript whose tsconfig.json lists the editor plugin", () => {
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "p" }));
    fs.writeFileSync(
      path.join(tmpDir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { plugins: [{ name: "@typesugar/ts-plugin" }] } })
    );
    const r = checkTypeScript(tmpDir);
    expect(r.status).toBe("warn");
    expect(r.fix).toBe("npm install --save-dev typescript@6");
  });

  it("does not take typesugar's own package for the project's TypeScript", () => {
    const forwarder = fileURLToPath(new URL("../../typescript", import.meta.url));
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "p" }));
    fs.mkdirSync(path.join(tmpDir, "node_modules"));
    fs.symlinkSync(forwarder, path.join(tmpDir, "node_modules", "typescript"), "dir");
    expect(checkTypeScript(tmpDir)).toMatchObject({
      status: "pass",
      message: "none in the project; typesugar has its own",
    });
    expect(checkTsPatchActive(tmpDir).status).toBe("skip");
  });

  it("skips (not fails) when there is no package.json", () => {
    // checkPackageJson already reports the missing file; a second failure
    // saying it "could not be parsed" was wrong.
    const r = checkTypeScript(tmpDir);
    expect(r.status).toBe("skip");
    expect(r.message).toBe("No package.json");
  });

  it("still fails on a package.json that does not parse", () => {
    fs.writeFileSync(path.join(tmpDir, "package.json"), "{ not json");
    const r = checkTypeScript(tmpDir);
    expect(r.status).toBe("fail");
    expect(r.message).toBe("Could not parse package.json");
  });
});
