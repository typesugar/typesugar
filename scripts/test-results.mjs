/** Reads the JSON test results CI uploads. Used by compare-test-runs.mjs and update-test-times.mjs. */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Every tracked test file, as a path from the repository root. */
export const testFiles = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) && existsSync(join(repoRoot, f)));

/** The results hold absolute paths from the machine that ran them. Finds its checkout from a file both have. */
function checkoutRoot(names) {
  const known = new Set(testFiles);
  for (const name of names) {
    for (let i = name.indexOf("/"); i !== -1; i = name.indexOf("/", i + 1)) {
      if (known.has(name.slice(i + 1))) return name.slice(0, i + 1);
    }
  }
  throw new Error("the results share no test file with this checkout");
}

/**
 * Reads the `test-results-<suite>--<part>` directories in `dir`:
 * suite -> file -> { parts, passed, skipped, seconds }.
 */
export function loadResults(dir) {
  const suites = new Map();
  for (const artifact of readdirSync(dir).filter((d) => d.startsWith("test-results-"))) {
    const [suite, part = "all"] = artifact.slice("test-results-".length).split("--");
    const files = suites.get(suite) ?? new Map();
    suites.set(suite, files);
    for (const json of readdirSync(join(dir, artifact)).filter((f) => f.endsWith(".json"))) {
      const { testResults } = JSON.parse(readFileSync(join(dir, artifact, json), "utf8"));
      const root = checkoutRoot(testResults.map((r) => r.name));
      for (const { name, assertionResults, startTime, endTime } of testResults) {
        const file = name.slice(root.length);
        const entry = files.get(file) ?? { parts: [], passed: 0, skipped: 0, seconds: 0 };
        files.set(file, entry);
        entry.parts.push(part);
        entry.seconds += (endTime - startTime) / 1000;
        for (const { status } of assertionResults) {
          if (status === "passed") entry.passed++;
          else if (status !== "failed") entry.skipped++;
        }
      }
    }
  }
  if (suites.size === 0) throw new Error(`no test-results-* directory in ${dir}`);
  return suites;
}
