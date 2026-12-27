/**
 * Every `= implicit()` parameter in our packages has its tag, `/** @implicit *\/` (PEP-076).
 * They are built without the transformer, which writes it in the `.d.ts` of others. Without it
 * a user's call leaves the instance out, and nothing says so before it runs.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { forEachDescendant, leadingTag } from "@typesugar/core";
import { IMPLICIT_TAG, isImplicitDefault } from "@typesugar/macros";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const packages = path.resolve(__dirname, "../packages");

/** Where a parameter with one of the two lacks the other: `file.ts:12 name`. */
function halfTagged(file: string, text: string): string[] {
  if (!text.includes("implicit")) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  forEachDescendant(source, (node) => {
    if (!ts.isParameter(node)) return;
    const isFilled = isImplicitDefault(node.initializer);
    if (isFilled === (leadingTag(node, IMPLICIT_TAG) !== undefined)) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    found.push(`${file}:${line + 1} ${node.name.getText()}`);
  });
  return found;
}

const sourcesOf = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, encoding: "utf-8" })
    .filter((f) => /\.tsx?$/.test(f) && !/(^|\/)__tests__\/|\.(test|d)\.tsx?$/.test(f))
    .map((f) => path.join(dir, f));

describe("the = implicit() parameters of typesugar's packages", () => {
  it("have the tag that their .d.ts needs", () => {
    const files = fs
      .readdirSync(packages)
      .map((name) => path.join(packages, name, "src"))
      .filter((dir) => fs.existsSync(dir))
      .flatMap(sourcesOf);
    expect(files.length).toBeGreaterThan(300);
    const missing = files.flatMap((file) =>
      halfTagged(path.relative(packages, file), fs.readFileSync(file, "utf-8"))
    );
    expect(missing, "Write `/** @implicit */ S: Show<A> = implicit()`: both").toEqual([]);
  });

  it("are found by the rule", () => {
    const text = `function a<A>(x: A, S: Show<A> = implicit()) {}
class B { constructor(/** @implicit */ S: Show<A> = implicit()) {} m = (S: Show<A> = implicit()) => S; }
function c(/** @implicit */ S?: Show<A>, n = 1) {}`;
    expect(halfTagged("x.ts", text)).toEqual(["x.ts:1 S", "x.ts:2 S", "x.ts:3 S"]);
  });
});
