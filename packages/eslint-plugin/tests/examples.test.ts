/**
 * The recommended preset over every example in the repository: it may remove
 * reports, never add one, and it leaves none about an expression a macro reads.
 */

import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { commentOutMisplacedDecorators } from "../src/macro-syntax.js";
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

it("adds no false report to any example", () => {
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
    // ESLint alone can't parse a misplaced decorator, so it gets the text
    // without them.
    const parsable = commentOutMisplacedDecorators(file, source);
    const without = lint(parsable, { setup: "none", filename: file });
    const extra = messages.filter((m) => !without.includes(m));
    const misread = messages.filter((m) => m.includes("no-unused-expressions"));
    if (extra.length + misread.length > 0) added[file] = [...extra, ...misread];
  }
  expect(added).toEqual({});
  expect(unparsable.sort()).toEqual(UNPARSABLE);
});
