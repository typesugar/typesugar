#!/usr/bin/env node
/**
 * Temporary code says which release it must be gone from, in a comment:
 *
 *   // remove-in 0.7.0: TS9054, the lookup behind it and its page
 *   <!-- remove-in 0.7.0: this section -->
 *   // remove-in never: why this stays
 *
 * Everything that goes together carries the same version, so
 * `git grep "remove-in 0.7.0"` finds all of it.
 *
 * `pnpm run version` runs this after `changeset version`. When the new version
 * is 0.7.0 or later and such code is still there, that step fails, and no release
 * pull request is opened or updated until the code is gone or its marker is moved.
 *
 * tests/removals.test.ts checks on every pull request that no marker is due in
 * the version that is released already, which also stops a publish from `main`
 * after an older release pull request was merged. It checks that each marker can
 * be read, and that whatever says it is deprecated has one, too.
 *
 * Usage:
 *   node scripts/check-removals.mjs   # list the markers; exit 1 if one is due, or can't be read
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Where the marker is described, not used: the rule, plans, records and this check. */
const DESCRIBES_IT =
  /^((AGENTS|CLAUDE)\.md|peps\/.*|\.changeset\/.*|(.*\/)?CHANGELOG\.md|scripts\/check-removals\.mjs|tests\/removals\.test\.ts)$/;

const MARKER = /\bremove-in (\d+\.\d+\.\d+|never): (\S.*?)\s*(?:\*\/|-->)?\s*$/;

/** What was meant as a marker, however it is spelt: `Remove in v0.7.0: …`. */
const MEANT = /\bremove-in\b|\bremove[-_ ]in[ :]+v?\d[\d.]*\s*:/i;

/** The markers in `text`. One that can't be read has no `version`. */
export function markersIn(text) {
  return text.split(/\r?\n/).flatMap((line, i) => {
    if (!MEANT.test(line)) return [];
    const [, version, what] = MARKER.exec(line) ?? [];
    return [{ line: i + 1, version, what: what ?? line.trim() }];
  });
}

/** Whether code marked with `version` must be gone from `release`. A prerelease counts as its release. */
export function isDue(version, release) {
  if (version === "never") return false;
  const parse = (v) => v.split("-")[0].split(".").map(Number);
  const [marked, current] = [parse(version), parse(release)];
  const first = [0, 1, 2].find((i) => marked[i] !== current[i]);
  return first === undefined || marked[first] < current[first];
}

/** The lines of `text` with a `@deprecated` whose comment, or the `//` lines right above it, has no marker. */
export function undatedDeprecations(text) {
  const undated = [];
  for (const comment of text.matchAll(
    /(?:^[ \t]*\/\/.*\r?\n)*[ \t]*\/\*\*(?:[^*]|\*(?!\/))*\*\//gm
  )) {
    const doc = comment[0].indexOf("/**");
    const tag = /(?<![`\w])@deprecated\b/.exec(comment[0].slice(doc));
    if (!tag || markersIn(comment[0]).some((m) => m.version)) continue;
    const upToTag = text.slice(0, comment.index + doc + tag.index);
    undated.push(upToTag.split("\n").length);
  }
  return undated;
}

/** Every marker in the repository's tracked files. */
export function findMarkers(root) {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf-8" });
  return files
    .split("\0")
    .filter((file) => /\.([cm]?[jt]sx?|sts|stsx|md|json|ya?ml|sh|html|vue|css)$/.test(file))
    .filter((file) => !DESCRIBES_IT.test(file))
    .filter((file) => fs.existsSync(path.join(root, file)))
    .flatMap((file) =>
      markersIn(fs.readFileSync(path.join(root, file), "utf-8")).map((m) => ({ file, ...m }))
    );
}

/** The highest version of the published packages: typesugar's own, since the core packages lead. */
export function releaseVersion(root) {
  return fs
    .readdirSync(path.join(root, "packages"))
    .map((dir) => path.join(root, "packages", dir, "package.json"))
    .filter((manifest) => fs.existsSync(manifest))
    .map((manifest) => JSON.parse(fs.readFileSync(manifest, "utf-8")))
    .filter((pkg) => !pkg.private)
    .map((pkg) => pkg.version)
    .reduce((highest, version) => (isDue(highest, version) ? version : highest));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const release = releaseVersion(root);
  const markers = findMarkers(root);
  const print = ({ file, line, version, what }) =>
    console.log(`  ${file}:${line}  ${version ? `${version}: ` : ""}${what}`);

  const unreadable = markers.filter((m) => !m.version);
  const due = markers.filter((m) => m.version && isDue(m.version, release));
  const later = markers.filter((m) => m.version && !due.includes(m));
  if (later.length > 0) console.log(`Stays in ${release}:`);
  later.forEach(print);
  if (unreadable.length > 0) console.log(`\nWrite "remove-in <x.y.z>: <what goes>":`);
  unreadable.forEach(print);
  if (due.length > 0) console.log(`\nMust be gone from ${release}:`);
  due.forEach(print);
  if (unreadable.length > 0 || due.length > 0) {
    if (due.length > 0) {
      console.error(
        `\n${due.length} temporary piece(s) of code are still here. Remove them before releasing ${release}, or move a marker to a later version and say why in that pull request.`
      );
    }
    process.exit(1);
  }
}
