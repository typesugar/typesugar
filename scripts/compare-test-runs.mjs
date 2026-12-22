#!/usr/bin/env node
/**
 * compare-test-runs: per-file test counts from the JSON results CI uploads.
 *
 *   node scripts/compare-test-runs.mjs <results>              every file ran once
 *   node scripts/compare-test-runs.mjs <results> <baseline>   and lost no tests
 *
 * Each argument is a directory holding the `test-results-*` artifacts of one run:
 *
 *   gh run download <run id> --pattern 'test-results-*' --dir <results>
 *
 * Check out the commit <results> came from: the list of files that should have run
 * is read from the checkout.
 *
 * An artifact is named `test-results-<suite>--<part>`. The parts of a suite split
 * its files between jobs, so a file in two parts of one suite is an error. The
 * `shards` suite must also hold every test file in the repository, except those in
 * OTHER_SUITES. A file dropped by a shard or by a config glob would otherwise go
 * unnoticed, because vitest passes without it.
 *
 * With a baseline, prints each file whose counts differ and fails if a file has
 * fewer passed or more skipped tests. After a deliberate deletion, read the list.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Test files the root vitest run leaves out, and why. */
const OTHER_SUITES = [
  "integration/", // the editor job
  "packages/vscode/test/integration/", // runs inside VS Code
  "packages/transformer/templates/", // files `typesugar create` copies out
  "sandbox/", // experiments, run by hand
];

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const problems = [];

const testFiles = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" })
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

/** suite -> file -> { parts, passed, skipped } */
function load(dir) {
  const suites = new Map();
  for (const artifact of readdirSync(dir).filter((d) => d.startsWith("test-results-"))) {
    const [suite, part = "all"] = artifact.slice("test-results-".length).split("--");
    const files = suites.get(suite) ?? new Map();
    suites.set(suite, files);
    for (const json of readdirSync(join(dir, artifact)).filter((f) => f.endsWith(".json"))) {
      const { testResults } = JSON.parse(readFileSync(join(dir, artifact, json), "utf8"));
      const root = checkoutRoot(testResults.map((r) => r.name));
      for (const { name, assertionResults } of testResults) {
        const file = name.slice(root.length);
        const entry = files.get(file) ?? { parts: [], passed: 0, skipped: 0 };
        files.set(file, entry);
        entry.parts.push(part);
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

function checkEachFileRanOnce(suites) {
  for (const [suite, files] of suites) {
    for (const [file, { parts }] of files) {
      if (parts.length > 1) problems.push(`${suite}: ${file} ran ${parts.length} times (${parts})`);
    }
  }
  const shards = suites.get("shards");
  if (!shards) return problems.push("no test-results-shards--* artifact");
  for (const file of testFiles) {
    if (OTHER_SUITES.some((dir) => file.startsWith(dir))) continue;
    if (!shards.has(file)) problems.push(`shards: ${file} ran in no shard`);
  }
}

function compare(suites, baseline) {
  for (const suite of new Set([...baseline.keys(), ...suites.keys()])) {
    const now = suites.get(suite) ?? new Map();
    const before = baseline.get(suite) ?? new Map();
    for (const file of [...new Set([...before.keys(), ...now.keys()])].sort()) {
      const a = before.get(file) ?? { passed: 0, skipped: 0 };
      const b = now.get(file) ?? { passed: 0, skipped: 0 };
      if (a.passed === b.passed && a.skipped === b.skipped && before.has(file) === now.has(file)) {
        continue;
      }
      const note = !now.has(file) ? " (gone)" : !before.has(file) ? " (new)" : "";
      const line = `${suite}: ${file}${note} passed ${a.passed} -> ${b.passed}, skipped ${a.skipped} -> ${b.skipped}`;
      if (!now.has(file) || b.passed < a.passed || b.skipped > a.skipped) problems.push(line);
      else console.log(line);
    }
  }
}

const [resultsDir, baselineDir] = process.argv.slice(2);
if (!resultsDir) {
  console.error("Usage: node scripts/compare-test-runs.mjs <results> [<baseline>]");
  process.exit(2);
}

const suites = load(resultsDir);
for (const [suite, files] of suites) {
  const sum = (key) => [...files.values()].reduce((n, f) => n + f[key], 0);
  console.log(`${suite}: ${files.size} files, ${sum("passed")} passed, ${sum("skipped")} skipped`);
}
checkEachFileRanOnce(suites);
if (baselineDir) compare(suites, load(baselineDir));

for (const problem of problems) console.error(`✗ ${problem}`);
process.exit(problems.length > 0 ? 1 : 0);
