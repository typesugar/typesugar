#!/usr/bin/env node
/**
 * Rewrites scripts/test-times.json, which timed-sequencer.ts balances the shards
 * by, from one CI run's results:
 *
 *   gh run download <run id> --pattern 'test-results-shards--*' --dir results
 *   node scripts/update-test-times.mjs results
 *
 * Worth doing when compare-test-runs.mjs warns, or the shards' times drift apart. Files under a second are left out.
 * vitest reports a file's time without its imports and `beforeAll`, so a file that does its
 * work there counts as quick.
 */
import { writeFileSync } from "node:fs";
import { loadResults } from "./test-results.mjs";

const [dir] = process.argv.slice(2);
if (!dir) {
  console.error("Usage: node scripts/update-test-times.mjs <results>");
  process.exit(2);
}
const shards = loadResults(dir).get("shards");
if (!shards) throw new Error(`no test-results-shards--* directory in ${dir}`);
const times = [...shards]
  .map(([file, { seconds }]) => [file, Math.round(seconds)])
  .filter(([, seconds]) => seconds >= 1)
  .sort(([a], [b]) => (a < b ? -1 : 1));
const out = new URL("./test-times.json", import.meta.url);
writeFileSync(out, JSON.stringify(Object.fromEntries(times), null, 2) + "\n");
console.log(`${times.length} of ${shards.size} files take a second or more`);
