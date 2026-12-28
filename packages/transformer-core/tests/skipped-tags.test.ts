/** Which tags count as skipped, in a program parsed as the `tsc` command does. */

import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import "@typesugar/macros";
import { skippedTags } from "../src/index.js";

function skipped(texts: Record<string, string>, mode = ts.JSDocParsingMode.ParseForTypeErrors) {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, allowJs: true };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    jsDocParsingMode: mode,
    fileExists: (file) => file in texts,
    readFile: (file) => texts[file],
    getSourceFile: (file, languageVersion) =>
      file in texts ? ts.createSourceFile(file, texts[file], languageVersion) : undefined,
  };
  return skippedTags(ts.createProgram(Object.keys(texts), options, host)).map(
    ({ file, tag }) => `${file.fileName}:${tag.pos} @${tag.tagName.text}`
  );
}

const DERIVE = "/** @derive(Eq) */\ninterface P { n: number }\n";

describe("skippedTags", () => {
  it("finds the first tag of each file, a package's `.d.ts` last", () => {
    const impl = "/** @impl Eq<number> */\nexport declare const eq: unknown;\n";
    expect(skipped({ "/lib.d.ts": impl, "/a.ts": DERIVE + DERIVE, "/b.tsx": DERIVE })).toEqual([
      "/a.ts:4 @derive",
      "/b.tsx:4 @derive",
      "/lib.d.ts:4 @impl",
    ]);
  });

  it("finds none in a program with all its JSDoc", () => {
    expect(skipped({ "/a.ts": DERIVE }, ts.JSDocParsingMode.ParseAll)).toEqual([]);
  });

  it.each([
    ["a comment that TypeScript did parse", "/**\n * @see x\n * @derive(Eq)\n */\ninterface P {}"],
    ["another tool's tag", "/** @remarks x\n * @internal */\nexport const a = 1;"],
    ["a tag in prose", "/** Like @derive(Eq). */\ninterface P {}"],
    ["a string", 'export const a = "/** @derive(Eq) */";'],
    ["a tag of a package that isn't loaded", '/** @schema("x") */\ninterface P {}'],
    ["a comment that isn't the last one", "/** @derive(Eq) */\n/** P */\ninterface P {}"],
    ["a file that opts out", `"use no typesugar";\n${DERIVE}`],
  ])("leaves out %s", (_, text) => {
    expect(skipped({ "/a.ts": text })).toEqual([]);
  });

  it("leaves out JavaScript, where TypeScript parses all JSDoc", () => {
    expect(skipped({ "/a.js": "/** @extension */\nexport function f() {}" })).toEqual([]);
  });

  it.each(["@impl the caller frees it", "@instance", "@extension", "@internal"])(
    "leaves out %s of someone else's `.d.ts`",
    (tag) => {
      expect(skipped({ "/x.d.ts": `/** ${tag} */\nexport declare const a: 1;` })).toEqual([]);
    }
  );
});
