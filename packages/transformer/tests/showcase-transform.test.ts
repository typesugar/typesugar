/**
 * Showcase and example file transformation tests.
 *
 * Ensures every example file across the monorepo can be processed by the
 * transformation pipeline without crashing. Files may produce diagnostics
 * (expected for some macros: the in-memory host resolves no packages), but
 * must never throw, and every `@derive` must derive: a derivation applies to a
 * typeclass by its declaration, so an example has to import the one it names.
 */

import { describe, it, expect } from "vitest";
import { transformCode } from "../src/pipeline.js";
import * as fs from "fs";
import * as path from "path";

// Load macro definitions
import "@typesugar/macros";

const PACKAGES_DIR = path.resolve(__dirname, "../../");

function findExampleFiles(): Array<{ pkg: string; file: string; fullPath: string }> {
  const results: Array<{ pkg: string; file: string; fullPath: string }> = [];

  const packages = fs.readdirSync(PACKAGES_DIR, { withFileTypes: true });
  for (const entry of packages) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;

    const examplesDir = path.join(PACKAGES_DIR, entry.name, "examples");
    if (!fs.existsSync(examplesDir)) continue;

    const files = fs.readdirSync(examplesDir);
    for (const file of files) {
      if (/\.tsx?$/.test(file)) {
        results.push({
          pkg: entry.name,
          file,
          fullPath: path.join(examplesDir, file),
        });
      }
    }
  }

  return results.sort((a, b) => `${a.pkg}/${a.file}`.localeCompare(`${b.pkg}/${b.file}`));
}

const exampleFiles = findExampleFiles();

describe("showcase and example files", () => {
  it("found example files to test", () => {
    expect(exampleFiles.length).toBeGreaterThan(30);
  });

  for (const { pkg, file, fullPath } of exampleFiles) {
    it(`${pkg}/examples/${file} transforms without crashing`, () => {
      const code = fs.readFileSync(fullPath, "utf-8");
      const fileName = fullPath;

      // Must not throw — crashes indicate transformer bugs
      let result: ReturnType<typeof transformCode>;
      expect(() => {
        result = transformCode(code, {
          fileName,
        });
      }).not.toThrow();

      // Log diagnostic count for visibility (not a failure)
      if (result!.diagnostics.length > 0) {
        // Other diagnostics are OK, but "Transform failed: TypeError" indicates a crash that
        // was caught internally — that IS a bug.
        for (const d of result!.diagnostics) {
          expect(d.message).not.toMatch(
            /Transform failed.*TypeError|Transform failed.*ReferenceError|Transform failed.*Cannot read properties/
          );
          expect(d.message).not.toMatch(/^(?:\[[^\]]*\]\s*)*Unknown derive|names no typeclass/);
        }
      }
    });
  }
});
