/**
 * Version ranges a reader copies (`examples/standalone/*`, the docs) must
 * install the release they describe. See scripts/check-version-ranges.mjs.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
// @ts-expect-error a plain script, with no declarations
import { rangeIncludes, staleRanges } from "../scripts/check-version-ranges.mjs";

describe("version ranges in examples and docs", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("include this checkout's versions", () => {
    expect(staleRanges(path.resolve(__dirname, ".."))).toEqual([]);
  });

  it.each([
    ["^", "0.4.0", "0.4.2", true],
    ["^", "0.3.0", "0.4.0", false],
    ["^", "0.4.1", "0.4.0", false],
    ["^", "0.0.3", "0.0.4", false],
    ["^", "1.2.0", "1.3.0", true],
    ["^", "1.2.0", "2.0.0", false],
    ["~", "0.4.0", "0.4.1", true],
    ["~", "1.2.0", "1.3.0", false],
    [">=", "0.1.0", "0.4.0", true],
    [">=", "0.5.0", "0.4.0", false],
    ["", "0.4.0", "0.4.0", true],
    ["", "0.4.0", "0.4.1", false],
    ["^", "0.4.0", "0.4.1-rc.0", false],
    ["^", "0.5.0-rc.0", "0.5.0-rc.0", true],
    ["^", "0.5.0-rc.0", "0.5.0", false],
  ])("%s%s against %s: %s", (operator, base, version, included) => {
    expect(rangeIncludes(operator, base, version)).toBe(included);
  });

  it("reports and rewrites a stale range, and leaves the rest of the file alone", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-ranges-"));
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root!, file)), { recursive: true });
      fs.writeFileSync(path.join(root!, file), text);
    };
    write("packages/std/package.json", `{ "name": "@typesugar/std", "version": "0.4.0" }`);
    const page = (std: string) =>
      `# Setup\n\n  "@typesugar/std": "${std}", "vite": "^5.0.0"\n  "@typesugar/std": ">=0.1.0"\n`;
    write("docs/setup.md", page("^0.2.0"));
    write("docs/plans/old.md", page("^0.2.0"));
    write(
      "examples/standalone/app/package.json",
      `{ "dependencies": { "@typesugar/nope": "^1.0.0" } }`
    );

    expect(staleRanges(root, { write: true })).toEqual([
      expect.objectContaining({ pkg: "@typesugar/nope", version: undefined }),
      { file: "docs/setup.md", line: 3, pkg: "@typesugar/std", range: "^0.2.0", version: "0.4.0" },
    ]);
    expect(fs.readFileSync(path.join(root, "docs/setup.md"), "utf-8")).toBe(page("^0.4.0"));
    expect(fs.readFileSync(path.join(root, "docs/plans/old.md"), "utf-8")).toBe(page("^0.2.0"));
  });
});
