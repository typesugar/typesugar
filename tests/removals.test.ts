/**
 * Temporary code says which release it goes in (`remove-in 0.7.0: …`), and the
 * release step stops at that version until it is gone. See scripts/check-removals.mjs.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_CATALOG } from "../packages/core/src/diagnostics.js";
import { effectDiagnostics } from "../packages/effect/src/diagnostics.js";
import {
  findMarkers,
  isDue,
  markersIn,
  releaseVersion,
  undatedDeprecations,
  // @ts-expect-error a plain script, with no declarations
} from "../scripts/check-removals.mjs";

interface Marker {
  file: string;
  line: number;
  version?: string;
  what: string;
}

const root = path.resolve(__dirname, "..");
const markers: Marker[] = findMarkers(root);
const HOW = 'say when it goes: a comment "remove-in <x.y.z>: <what>", or "remove-in never: <why>"';
const PROSE = "If this only talks about it, ";

describe("this repository's temporary code", () => {
  it("has markers that can be read", () => {
    expect(markers.length).toBeGreaterThan(0);
    expect(
      markers.filter((m) => !m.version),
      `${HOW}. ${PROSE}leave out the colon after the version`
    ).toEqual([]);
  });

  // The release step stops at a due marker, but a release pull request that was
  // open before the marker came can still be merged. This then fails on `main`,
  // and nothing is published until CI passes there.
  it("has nothing left that is due in the version released already", () => {
    const release = releaseVersion(root);
    expect(
      markers.filter((m) => m.version && isDue(m.version, release)),
      `${release} is out, and this was to be gone from it: remove it, or move the marker to a later version and say why`
    ).toEqual([]);
  });

  it("dates every @deprecated in the packages", () => {
    const sources = execFileSync(
      "git",
      ["ls-files", "packages/*/src/**", "packages/*/templates/**"],
      {
        cwd: root,
        encoding: "utf-8",
      }
    );
    const undated = sources
      .split("\n")
      .filter(
        (file) => /(?<!\.test)\.[cm]?tsx?$/.test(file) && fs.existsSync(path.join(root, file))
      )
      .flatMap((file) =>
        undatedDeprecations(fs.readFileSync(path.join(root, file), "utf-8")).map(
          (line: number) => `${file}:${line}`
        )
      );
    expect(undated, `${HOW}. ${PROSE}put @deprecated in backticks`).toEqual([]);
  });

  it("dates every diagnostic that says it is about a change between releases", () => {
    const passing =
      /\bdeprecated\b|\b(later|next|future) (release|version)\b|\bfor (one|a) release\b|\bwill be removed\b|\btypesugar 0\.\d/i;
    const undated = [
      ...[...DIAGNOSTIC_CATALOG.values()].map((d) => [`TS${d.code}`, d] as const),
      ...Object.entries(effectDiagnostics),
    ]
      .filter(([, d]) => passing.test(d.messageTemplate + "\n" + d.explanation))
      .map(([code]) => code)
      .filter((code) => !markers.some((m) => m.what.includes(code)));
    expect(undated, HOW + ", naming the code").toEqual([]);
  });
});

describe("the check", () => {
  it("reads a marker in any kind of comment", () => {
    const text = [
      "// remove-in 0.7.0: TS9054 and its page",
      " * remove-in 1.0.0: the alias */",
      "<!-- remove-in 0.7.0: this section -->",
      "# remove-in never: other tools read it",
      "// nothing to remove in 0.7.0",
      "// remove-in 0.7: too short",
      "// remove-in 0.7.0:",
      "// Remove in v0.7.0: spelt another way",
    ].join("\n");
    expect(markersIn(text)).toEqual([
      { line: 1, version: "0.7.0", what: "TS9054 and its page" },
      { line: 2, version: "1.0.0", what: "the alias" },
      { line: 3, version: "0.7.0", what: "this section" },
      { line: 4, version: "never", what: "other tools read it" },
      { line: 6, version: undefined, what: "// remove-in 0.7: too short" },
      { line: 7, version: undefined, what: "// remove-in 0.7.0:" },
      { line: 8, version: undefined, what: "// Remove in v0.7.0: spelt another way" },
    ]);
  });

  it.each([
    ["0.7.0", "0.6.9", false],
    ["0.7.0", "0.7.0", true],
    ["0.7.0", "0.7.1", true],
    ["0.7.0", "0.10.0", true],
    ["0.7.0", "1.0.0", true],
    ["1.0.0", "0.9.0", false],
    ["1.0.0", "1.0.0-rc.0", true],
    ["never", "9.0.0", false],
  ])("remove-in %s is due in %s: %s", (version, release, due) => {
    expect(isDue(version, release)).toBe(due);
  });

  it("finds a @deprecated with no marker", () => {
    const text = [
      "/** @deprecated Use b. */",
      "const a = 1;",
      "// remove-in 1.0.0: c",
      "/** @deprecated Use d. */",
      "const c = 1;",
      "/**",
      " * Old.",
      " * @deprecated Use f.",
      " */",
      "const e = 1;",
      "/** What `@deprecated` does. */",
      "// Skips @deprecated members.",
      "/** The rest. */",
    ].join("\n");
    expect(undatedDeprecations(text)).toEqual([1, 8]);
    expect(undatedDeprecations(text.replaceAll("\n", "\r\n"))).toEqual([1, 8]);
  });

  it("takes the release from the packages that lead", () => {
    const own = JSON.parse(
      fs.readFileSync(path.join(root, "packages/typesugar/package.json"), "utf-8")
    );
    expect(isDue(own.version, releaseVersion(root))).toBe(true);
  });
});
