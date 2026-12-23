/**
 * `typesugar doctor`'s TypeScript check. typesugar brings its own TypeScript 6,
 * so no version in the project stops it, but another major can disagree with it
 * and can't run its editor plugin.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "node:url";
import { checkTsPatchActive, checkTypeScript } from "../src/doctor.js";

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

  it.each(["7.1.2", "5.9.3"])("warns for an installed %s, and suggests 6", (version) => {
    writeProject(tmpDir, "latest", version);
    const r = checkTypeScript(tmpDir);
    expect(r.status).toBe("warn");
    expect(r.message).toContain(version);
    expect(r.fix).toBe("npm install --save-dev typescript@6");
  });

  it("uses the installed version over the declared range", () => {
    writeProject(tmpDir, "latest", "6.0.3");
    expect(checkTypeScript(tmpDir)).toMatchObject({ status: "pass", message: "v6.0.3" });
  });

  it.each([
    ["^6.0.0", "pass"],
    ["latest", "warn"],
    ["^5.9.0", "warn"],
  ])("judges the declared %s when nothing is installed", (declared, status) => {
    writeProject(tmpDir, declared);
    expect(checkTypeScript(tmpDir).status).toBe(status);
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
