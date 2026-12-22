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

/**
 * Does the parser stop at a label block used as a value? `const r = let: { … }`
 * isn't TypeScript, and the parser reports the label before the colon. Any
 * other parse error is a fault, in the example or in the plugin.
 */
function stopsAtLabelBlock(source: string, message: string): boolean {
  const [, line, column] = /^(\d+):(\d+) Parsing error/.exec(message)!;
  const lines = source.split("\n");
  const before = [...lines.slice(0, +line - 1), lines[+line - 1].slice(0, +column)].join("\n");
  return (
    /(?:[=(,[?:>]|\breturn)\s*(?:let|seq|par|all|match)$/.test(before) &&
    /^\s*:\s*\{/.test(lines[+line - 1].slice(+column))
  );
}

it("adds no false report to any example", () => {
  expect(files.length).toBeGreaterThan(80);
  const added: Record<string, string[]> = {};
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    const messages = lint(source, { filename: file });
    const parseError = messages.find((m) => m.includes("Parsing error"));
    if (parseError) {
      if (!stopsAtLabelBlock(source, parseError)) added[file] = [parseError];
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
});
