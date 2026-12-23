/**
 * The TypeScript version guard (PEP-060 item 1, PEP-071 Wave 1).
 *
 * TypeScript 7 ships only `version`/`versionMajorMinor` from its root entry.
 * Without a guard, the first `ts.factory` access throws an opaque "Cannot read
 * properties of undefined". These tests use modules of other versions' shapes.
 *
 * Build first: `pnpm --filter @typesugar/core build`.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import {
  assertSupportedTypeScript,
  getUnsupportedTypeScriptReason,
  UnsupportedTypeScriptError,
  TYPESCRIPT_SUPPORT_URL,
} from "@typesugar/core";

const ts7 = () => ({ version: "7.1.2", versionMajorMinor: "7.1" });
const withApi = (version: string) => ({
  version,
  versionMajorMinor: version.split(".").slice(0, 2).join("."),
  factory: {},
  createProgram: () => undefined,
});

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");

/** Two copies would not know each other's symbols, and npm would install one for each package. */
it("every package that runs on TypeScript gets core's", () => {
  const packages = path.resolve(dist, "../..");
  const other = fs.readdirSync(packages).filter((name) => {
    const manifest = path.join(packages, name, "package.json");
    if (name === "core" || !fs.existsSync(manifest)) return false;
    const { dependencies = {}, peerDependencies = {} } = JSON.parse(
      fs.readFileSync(manifest, "utf-8")
    );
    const wanted = "workspace:@typesugar/typescript@*";
    return peerDependencies.typescript || (dependencies.typescript ?? wanted) !== wanted;
  });
  expect(other).toEqual([]);

  // Exactly the one of this release, as they ask for core: with a range, a project would get the
  // next release's, with a core and a compiler of its own for every package.
  const { version, dependencies } = JSON.parse(
    fs.readFileSync(path.join(packages, "typescript/package.json"), "utf-8")
  );
  expect(dependencies).toEqual({ "@typesugar/core": "workspace:*" });
  // npm goes by version alone, and would give core this one for its `typescript@^6`.
  expect(version).not.toMatch(/^6\./);
});

describe("TypeScript version guard", () => {
  // An `overrides` entry for `typescript` in the project's package.json does this.
  it("stops the package from loading with TypeScript 7", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-core-with-7-"));
    const modules = path.join(dir, "node_modules");
    const manifest = { name: "typescript", version: "7.1.2", main: "version.cjs" };
    fs.mkdirSync(path.join(modules, "typescript"), { recursive: true });
    fs.writeFileSync(path.join(modules, "typescript/package.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(modules, "typescript/version.cjs"), `exports.version = "7.1.2";`);
    fs.cpSync(dist, path.join(modules, "@typesugar/core/dist"), { recursive: true });
    fs.copyFileSync(
      path.join(dist, "../package.json"),
      path.join(modules, "@typesugar/core/package.json")
    );
    for (const name of ["cosmiconfig", "magic-string"]) {
      fs.symlinkSync(path.join(dist, "../node_modules", name), path.join(modules, name), "dir");
    }
    for (const load of [`require("@typesugar/core")`, `import("@typesugar/core")`]) {
      const { stderr } = spawnSync(process.execPath, ["-e", load], { cwd: dir, encoding: "utf-8" });
      expect(stderr).toContain("typesugar needs its own TypeScript 6 but got TypeScript 7.1.2.");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("says what replaced typesugar's own TypeScript 6", () => {
    expect(() => assertSupportedTypeScript(ts7())).toThrow(UnsupportedTypeScriptError);
    expect(() => assertSupportedTypeScript(ts7())).toThrow(
      "[typesugar] typesugar needs its own TypeScript 6 but got TypeScript 7.1.2. An " +
        '"overrides" or "resolutions" entry for "typescript" in your package.json replaces it ' +
        `for every package; see ${TYPESCRIPT_SUPPORT_URL}`
    );
  });

  it("says which program runs another version", () => {
    expect(() => assertSupportedTypeScript(withApi("5.9.3"), "The editor")).toThrow(
      "[typesugar] The editor runs TypeScript 5.9.3, and typesugar needs TypeScript 6 there: " +
        `npm install --save-dev typescript@6; see ${TYPESCRIPT_SUPPORT_URL}`
    );
  });

  it("links to a troubleshooting anchor that exists in the docs", async () => {
    const fs = await import("node:fs");
    expect(TYPESCRIPT_SUPPORT_URL).toBe(
      "https://typesugar.org/getting-started/troubleshooting#typescript-7"
    );
    const doc = fs.readFileSync(
      new URL("../../../docs/getting-started/troubleshooting.md", import.meta.url),
      "utf8"
    );
    expect(doc).toContain("{#typescript-7}");
  });

  it.each(["4.9.5", "5.8.3", "5.9.3", "7.1.2", "16.0.0"])("rejects %s", (version) => {
    // By its version, whatever API it has.
    expect(getUnsupportedTypeScriptReason(withApi(version))).toContain(`TypeScript ${version}`);
  });

  it("rejects a module of a supported version that has no compiler API", () => {
    expect(getUnsupportedTypeScriptReason({ version: "6.0.3", versionMajorMinor: "6.0" })).toMatch(
      /TypeScript 6\.0\.3 without its compiler API/
    );
  });

  it.each(["6.0.3", "6.1.0"])("accepts %s", (version) => {
    expect(getUnsupportedTypeScriptReason(withApi(version))).toBeUndefined();
    expect(() => assertSupportedTypeScript(withApi(version))).not.toThrow();
  });

  it("looks through an ESM-interop `default` wrapper", () => {
    expect(getUnsupportedTypeScriptReason({ default: withApi("6.0.3") })).toBeUndefined();
    expect(getUnsupportedTypeScriptReason({ default: ts7() })).toMatch(/7\.1\.2/);
  });

  it("accepts the TypeScript this package depends on (default argument)", () => {
    expect(() => assertSupportedTypeScript()).not.toThrow();
    expect(() => assertSupportedTypeScript(ts)).not.toThrow();
  });
});
