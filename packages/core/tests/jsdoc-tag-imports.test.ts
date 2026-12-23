/**
 * The names a JSDoc macro tag spells. The import cleanup and both check models
 * read them here (`isImportUsedByJSDocTag` is tested with the rule that uses
 * it, in @typesugar/macros), so an import they disagree on can't exist.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { jsDocTagSpelledNames } from "../src/index.js";

function spelled(tagText: string): string[] {
  const sf = ts.createSourceFile(
    "/x.ts",
    `/** ${tagText} */\nexport const x = 1;`,
    ts.ScriptTarget.ES2022,
    true
  );
  return jsDocTagSpelledNames(ts.getJSDocTags(sf.statements[0])[0]);
}

describe("jsDocTagSpelledNames", () => {
  it("is the macro alone for a tag with no names", () => {
    expect(spelled("@tailrec")).toEqual(["tailrec"]);
    expect(spelled("@opaque number | null")).toEqual(["opaque"]);
  });

  it("reads a derive list, not the prose after it", () => {
    expect(spelled("@derive(Eq, Clone) and Show")).toEqual(["derive", "Eq", "Clone"]);
  });

  it("reads every type in an @impl or @instance tag, whatever its shape", () => {
    expect(spelled("@impl Show<Point>")).toEqual(["impl", "Show", "Point"]);
    expect(spelled("@impl Show<Option<Point>[]>")).toEqual(["impl", "Show", "Option", "Point"]);
    expect(spelled("@instance Eq<[A, B | C]>")).toEqual(["instance", "Eq", "A", "B", "C"]);
    expect(spelled("@impl Show<(a: A) => B>")).toEqual(["impl", "Show", "A", "B"]);
    expect(spelled("@impl std.Show<typeof origin>")).toEqual(["impl", "std", "origin"]);
  });

  it("skips property names, literals and prose", () => {
    expect(spelled(`@impl Show<{ Point: "Line" }> like Circle`)).toEqual(["impl", "Show"]);
    expect(spelled("@impl")).toEqual(["impl"]);
  });
});
