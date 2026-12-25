/**
 * Which instance `summon` and `implicit()` find (PEP-073), for the types in
 * `fixtures/instance-goals`. The goals come from the prototype in
 * `peps/reviews/2026-12-generic-instances/repros`. How the files are read is in
 * `instance-goals.ts`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { answersOf, derivedAnswersOf, goalFiles } from "./instance-goals.js";
import { transformAll } from "./external-types-harness.js";

/** What the upgrade warnings add comes later in Wave 1. */
const withoutLater = (answer: string): string => answer.replace(/ \| TS9054.*/, "");

describe.each(["summon", "implicit"] as const)("%s finds the instance", (use) => {
  it.each(goalFiles)("of each goal in %s.ts", (file) => {
    const answers = answersOf(file, use);
    const list = (of: "actual" | "expected") =>
      answers.map((a) => `${a.goal}: ${withoutLater(a[of])}`);
    expect(list("actual")).toEqual(list("expected"));
  });
});

describe("a derive finds the instance", () => {
  it.each(goalFiles)("of each field in %s.ts", (file) => {
    const answers = derivedAnswersOf(file);
    const list = (of: "actual" | "expected") =>
      answers.map((a) => `${a.goal}: ${withoutLater(a[of])}`);
    expect(list("actual")).toEqual(list("expected"));
  });
});

describe("TS9012", () => {
  it("for each declaration in refused.ts that can't be an instance", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const text = fs.readFileSync(path.join(here, "fixtures/instance-goals/refused.ts"), "utf8");
    const t = transformAll({ "refused.ts": text });
    const marked = text.split("\n").flatMap((l, i) => (l.endsWith("// TS9012") ? [i + 1] : []));
    expect(marked.length).toBe(19);
    expect(t.located["refused.ts"].map((d) => [d.line, d.message.slice(0, 8)])).toEqual(
      marked.map((line) => [line, "[TS9012]"])
    );
  });
});
