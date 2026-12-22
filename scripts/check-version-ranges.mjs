#!/usr/bin/env node
/**
 * Every typesugar version range in `examples/standalone/*` and in the docs
 * pages must include the version this checkout has.
 *
 * Neither is a workspace package, so `changeset version` doesn't bump them, and
 * `build-standalone-examples.mjs` replaces the ranges with tarballs. In 0.x a
 * caret range stops at the next minor version (`^0.3.0` excludes 0.4.0), so
 * without this check a copied example installs an old release, or nothing.
 *
 * `pnpm run version` runs this with `--write` after `changeset version`, so the
 * release pull request carries the new ranges.
 *
 * Usage:
 *   node scripts/check-version-ranges.mjs           # list the ranges that exclude it; exit 1 if any
 *   node scripts/check-version-ranges.mjs --write   # move those ranges to the current version
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Pages that are plans or records, not instructions. */
const NOT_INSTRUCTIONS = new Set(["design", "plans", "rfcs", "vision"]);

/** Pages still to be corrected. Remove an entry when its page is. */
const PENDING = new Set(["docs/guides/authoring-libraries.md"]);

/**
 * `"<package>": "<operator><x.y.z>"`, as in a package.json or a docs snippet of
 * one. Other forms (`0.x`, `>=0.3.0 <0.4.0`, `npm install pkg@^0.3.0`) aren't checked.
 */
const RANGE =
  /("((?:@typesugar\/[a-z-]+)|typesugar|unplugin-typesugar)"\s*:\s*")(\^|~|>=|)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=")/g;

const parse = (version) => version.split(".").map(Number);

/** Whether `operator + base` includes `version`. A prerelease must match exactly. */
export function rangeIncludes(operator, base, version) {
  if (base.includes("-") || version.includes("-")) return base === version;
  const b = parse(base);
  const v = parse(version);
  const first = [0, 1, 2].find((i) => v[i] !== b[i]);
  if (first === undefined) return true;
  if (operator === "" || v[first] < b[first]) return false;
  if (operator === ">=") return true;
  if (operator === "~") return first === 2;
  // ^ keeps the leftmost non-zero part.
  const fixed = b.findIndex((n) => n !== 0);
  return fixed !== -1 && first > fixed;
}

function workspaceVersions(root) {
  const versions = new Map();
  for (const dir of fs.readdirSync(path.join(root, "packages"))) {
    const manifest = path.join(root, "packages", dir, "package.json");
    if (!fs.existsSync(manifest)) continue;
    const pkg = JSON.parse(fs.readFileSync(manifest, "utf-8"));
    if (!pkg.private) versions.set(pkg.name, pkg.version);
  }
  return versions;
}

function* filesToCheck(root) {
  const standalone = path.join(root, "examples", "standalone");
  for (const name of fs.readdirSync(standalone)) {
    const manifest = path.join(standalone, name, "package.json");
    if (fs.existsSync(manifest)) yield manifest;
  }
  const docs = path.join(root, "docs");
  for (const entry of fs.readdirSync(docs, { recursive: true })) {
    const [top] = entry.split(path.sep);
    if (entry.endsWith(".md") && !top.startsWith(".") && !NOT_INSTRUCTIONS.has(top)) {
      yield path.join(docs, entry);
    }
  }
}

/** The ranges under `root` that exclude the current version. With `write`, corrects them. */
export function staleRanges(root, { write = false } = {}) {
  const versions = workspaceVersions(root);
  const stale = [];
  for (const file of filesToCheck(root)) {
    const name = path.relative(root, file).split(path.sep).join("/");
    if (PENDING.has(name)) continue;
    const text = fs.readFileSync(file, "utf-8");
    const next = text.replace(RANGE, (match, before, pkg, operator, base, offset) => {
      const version = versions.get(pkg);
      if (version !== undefined && rangeIncludes(operator, base, version)) return match;
      stale.push({
        file: name,
        line: text.slice(0, offset).split("\n").length,
        pkg,
        range: operator + base,
        version,
      });
      return version === undefined ? match : before + operator + version;
    });
    if (write && next !== text) fs.writeFileSync(file, next);
  }
  return stale;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const write = process.argv.includes("--write");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const stale = staleRanges(root, { write });
  for (const { file, line, pkg, range, version } of stale) {
    const problem =
      version === undefined
        ? "no such package"
        : `excludes ${version}${write ? " (corrected)" : ""}`;
    console.log(`${file}:${line}  ${pkg} ${range}  ${problem}`);
  }
  const left = write ? stale.filter((s) => s.version === undefined) : stale;
  if (left.length > 0) {
    console.error(
      left.every((s) => s.version === undefined)
        ? `\n${left.length} range(s) name a package this repository doesn't publish: correct the name`
        : `\n${left.length} range(s) to correct: node scripts/check-version-ranges.mjs --write`
    );
    process.exit(1);
  }
}
