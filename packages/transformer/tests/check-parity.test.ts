/**
 * Where `typesugar check` and `typesugar check --check=expanded` disagree.
 *
 * The default check types the source and hides the errors macro expansion
 * would remove; the expanded check types the expanded program, so it is the
 * reference for what a real error is. `fixtures/check-parity/` is checked once
 * by each, as one project. Every difference is accepted in the source, by a
 * marker right before the token the error starts at:
 *
 * - `/*!TS2322@expanded*\/`: only the expanded check reports it, so the default
 *   check misses a real error.
 * - `/*!TS2322@source*\/`: only the default check reports it, so it rejects a
 *   valid program (or reports the mistake under another code).
 * - `/*!TS2322*\/`: both report it.
 *
 * A fix to either check fails the case until its marker goes; a new
 * difference fails it until it is fixed or marked. The check corpus
 * (check-corpus.test.ts) states what must be reported; this file lists what is
 * known to be wrong.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect, beforeAll } from "vitest";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { JsonDocument } from "../src/json-output.js";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";
import { asText, marksIn, type ErrorPlace, type Model } from "./error-marks.js";

const casesDir = fileURLToPath(new URL("fixtures/check-parity/", import.meta.url));
const caseFiles = fs.readdirSync(casesDir).filter((f) => f.endsWith(".ts"));
const textOf = (file: string) => fs.readFileSync(casesDir + file, "utf-8");

describe.skipIf(!hasBuild)("the default check against --check=expanded", () => {
  const project = cliProjects();
  let reported: Record<Model, (ErrorPlace & { file: string | null })[]>;

  beforeAll(async () => {
    const texts = Object.fromEntries(caseFiles.map((f) => [f, textOf(f)]));
    const options = { module: "ESNext", moduleResolution: "Bundler", types: [] };
    const { cli } = project("cases", texts, { options });
    const errorsOf = async (...args: string[]) => {
      const { diagnostics }: JsonDocument = JSON.parse(
        (await cli("check", "--json", ...args)).stdout
      );
      return diagnostics
        .filter((d) => d.severity === "error")
        .map(({ file, code, start }) => ({ file, code: Number(code!.slice(2)), ...start }));
    };
    const [source, expanded] = await Promise.all([errorsOf(), errorsOf("--check=expanded")]);
    reported = { source, expanded };
  }, CLI_TIMEOUT);

  it("no error is outside the cases", () => {
    for (const errors of Object.values(reported)) {
      expect(errors.filter(({ file }) => file === null || !caseFiles.includes(file))).toEqual([]);
    }
  });

  it.each(caseFiles)("%s: the checks differ only where marked", (file) => {
    const said = (model: Model) => asText(reported[model].filter((d) => d.file === file));
    const marked = (model: Model) => asText(marksIn(textOf(file), model));
    expect({ source: said("source"), expanded: said("expanded") }).toEqual({
      source: marked("source"),
      expanded: marked("expanded"),
    });
  });
});
