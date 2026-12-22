/**
 * The recommended preset over every example in the repository: it may remove
 * reports, never add one, and every file parses.
 */

import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { lint } from "./lint.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const files = execFileSync(
  "git",
  ["ls-files", "docs/examples/*.ts", "packages/*/examples/*.ts", "examples/*.ts"],
  { cwd: root, encoding: "utf8" }
)
  .trim()
  .split("\n");

/** `const r = let: { … }` isn't TypeScript, so ESLint's parser stops at the brace. */
const UNPARSABLE = [
  "docs/examples/effect/do-comprehensions.ts",
  "docs/examples/effect/service-layer.ts",
  "packages/effect/examples/effect-adapter-example.ts",
];

it("adds no report to any example", () => {
  expect(files.length).toBeGreaterThan(80);
  const added: Record<string, string[]> = {};
  const unparsable: string[] = [];
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    const messages = lint(source, { filename: file });
    if (messages.some((m) => m.includes("Parsing error"))) {
      unparsable.push(file);
      continue;
    }
    const without = lint(source, { setup: "none", filename: file });
    // Without the processor a misplaced decorator is the file's only report.
    if (without.some((m) => m.includes("Parsing error"))) continue;
    const extra = messages.filter((m) => !without.includes(m));
    if (extra.length > 0) added[file] = extra;
  }
  expect(added).toEqual({});
  expect(unparsable.sort()).toEqual(UNPARSABLE);
});
