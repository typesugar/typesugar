/**
 * What `typesugar create` writes. scripts/build-standalone-examples.mjs installs, builds
 * and runs each project it scaffolds.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { runCreate } from "../src/create.js";

const templates = path.join(__dirname, "..", "templates");

describe("typesugar create", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-create-"));
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
    vi.spyOn(console, "log").mockImplementation(() => {});
    // The build replaces this name with the released versions.
    vi.stubGlobal("TYPESUGAR_PACKAGE_VERSIONS", new Proxy({}, { get: () => "1.2.3" }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // The transformer expands `logged()` only if its macro names the package that exports
  // it, so a macro plugin that keeps the template's name expands nothing.
  it.each(["app", "library", "macro-plugin"])(
    "%s: every file uses the project's name",
    async (t) => {
      const { name } = JSON.parse(
        fs.readFileSync(path.join(templates, t, "package.json"), "utf-8")
      );
      await runCreate([t, "@me/demo"]);

      const project = path.join(tmpDir, "@me", "demo");
      const read = (file: string) => fs.readFileSync(path.join(project, file), "utf-8");
      const files = fs
        .readdirSync(project, { recursive: true, encoding: "utf-8" })
        .filter((file) => fs.statSync(path.join(project, file)).isFile());
      expect(files.filter((file) => read(file).includes(name))).toEqual([]);
      expect(JSON.parse(read("package.json")).name).toBe("@me/demo");
      if (t === "macro-plugin") {
        expect(read("src/macros/index.ts")).toContain('const packageName = "@me/demo";');
      }
    }
  );
});
