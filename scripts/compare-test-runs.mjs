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
 * unnoticed, because vitest passes without it. So would a suite that skips itself
 * because a build is missing, so only the files in SKIPS_IN_CI may skip tests.
 *
 * Warns when test-times.json is far from the times measured, in files it doesn't have
 * or in others: the shards are then uneven. update-test-times.mjs refreshes it.
 *
 * With a baseline, prints each file whose counts differ and fails if a file has
 * fewer passed or more skipped tests. After a deliberate deletion, read the list.
 */
import { readFileSync } from "node:fs";
import { loadResults, testFiles } from "./test-results.mjs";

/** Test files the root vitest run leaves out, and why. */
const OTHER_SUITES = [
  "integration/", // the editor job
  "packages/vscode/test/integration/", // runs inside VS Code
  "packages/transformer/templates/", // files `typesugar create` copies out
  "sandbox/", // experiments, run by hand
];

/** Files allowed to skip tests in CI. */
const SKIPS_IN_CI = new Set([
  "tests/benchmark.test.ts", // timings: benchmark.yml runs them
  "tests/benchmark-e2e.test.ts", // the same
  "tests/red-team-mapper.test.ts", // #9
  "packages/transformer/tests/node-loader-compile-review.test.ts", // needs a case-insensitive disk
]);

const problems = [];

function checkEachFileRan(suites) {
  for (const [suite, files] of suites) {
    for (const [file, { parts, skipped }] of files) {
      if (parts.length > 1) problems.push(`${suite}: ${file} ran ${parts.length} times (${parts})`);
      if (skipped > 0 && !SKIPS_IN_CI.has(file)) {
        problems.push(
          `${suite}: ${file} skipped ${skipped} test(s), which SKIPS_IN_CI does not allow`
        );
      }
    }
  }
  const shards = suites.get("shards");
  if (!shards) return problems.push("no test-results-shards--* artifact");
  for (const file of testFiles) {
    if (OTHER_SUITES.some((dir) => file.startsWith(dir))) continue;
    if (!shards.has(file)) problems.push(`shards: ${file} ran in no shard`);
  }
}

/** How far the recorded times may be off, as a share of the shards' test time. */
const MAX_OFF = 0.3;

function checkRecordedTimes(shards) {
  const recorded = JSON.parse(readFileSync(new URL("./test-times.json", import.meta.url), "utf8"));
  const files = [...shards].map(([file, { seconds }]) => ({ seconds, was: recorded[file] ?? 0 }));
  const sum = (of) => files.reduce((total, file) => total + of(file), 0);
  const total = sum((f) => f.seconds);
  if (total === 0) return;
  // A slower runner takes longer over every file, which leaves the split as even as it was.
  const speed = total / (sum((f) => f.was) || total);
  const off = sum((f) => Math.max(0, f.seconds - f.was * speed)) / total;
  const percent = Math.round(100 * off);
  console.log(`shards: ${percent}% of the test time is not where test-times.json has it`);
  if (off > MAX_OFF) {
    console.log(
      `::warning::scripts/test-times.json is out of date (${percent}% of the test time is not where it has it), ` +
        "so the shards are uneven. Refresh it with scripts/update-test-times.mjs."
    );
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

const suites = loadResults(resultsDir);
for (const [suite, files] of suites) {
  const sum = (key) => [...files.values()].reduce((n, f) => n + f[key], 0);
  console.log(`${suite}: ${files.size} files, ${sum("passed")} passed, ${sum("skipped")} skipped`);
}
checkEachFileRan(suites);
if (suites.has("shards")) checkRecordedTimes(suites.get("shards"));
if (baselineDir) compare(suites, loadResults(baselineDir));

for (const problem of problems) console.error(`✗ ${problem}`);
process.exit(problems.length > 0 ? 1 : 0);
