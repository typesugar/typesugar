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
    ["a file that opts out of macros", `"use no typesugar macros";\n${DERIVE}`],
    ["a file that opts out of derives", `"use no typesugar derive";\n${DERIVE}`],
    ["a line that opts out", "/** @derive(Eq) */\ninterface P {} // @ts-no-typesugar"],
    ["a function that opts out", `function f() {\n  "use no typesugar";\n  ${DERIVE}}`],
    ["`@opaque` where nothing imports typesugar", "/** @opaque number */\ninterface P {}"],
  ])("leaves out %s", (_, text) => {
    expect(skipped({ "/a.ts": text })).toEqual([]);
  });

  it("goes on after a tag that is opted out", () => {
    const text = `function f() {\n  "use no typesugar";\n  ${DERIVE}}\n${DERIVE}`;
    expect(skipped({ "/a.ts": text })).toEqual([`/a.ts:${text.lastIndexOf("@")} @derive`]);
  });

  it("finds `@opaque` where the file imports typesugar", () => {
    const text = 'import "typesugar";\n/** @opaque number */\ninterface P {}';
    expect(skipped({ "/a.ts": text })).toEqual(["/a.ts:24 @opaque"]);
  });

  it.each(["@refinement $ > 0", "@do-methods bind=chain", "@syntax-labels let"])(
    "finds %s, which has no macro",
    (tag) => {
      const at = [`/a.ts:4 ${tag.split(" ")[0]}`];
      expect(skipped({ "/a.ts": `/** ${tag} */\nexport type A = number;` })).toEqual(at);
    }
  );

  it.each([
    "@typeclass",
    "@impl",
    "@impl Eq<number>",
    "@impl Eq2",
    "@impl\n   * Compares two numbers.",
    "@derive(Eq)",
    "@derive Eq, Clone",
    "@opaque number",
    "@refinement $ > 0",
    "@widens Positive",
    "@column made_at",
    '@column( "made_at" )',
    "@op ===",
    "@contractRequires n > 0",
  ])("finds %s in a `.d.ts`", (tag) => {
    const [name] = /^@\w+/.exec(tag)!;
    const text = `export interface A {\n  /** ${tag} */\n  a: 1;\n}`;
    expect(skipped({ "/x.d.ts": text })).toEqual([`/x.d.ts:27 ${name}`]);
  });

  it("leaves out JavaScript, where TypeScript parses all JSDoc", () => {
    expect(skipped({ "/a.js": "/** @extension */\nexport function f() {}" })).toEqual([]);
  });

  it.each([
    "@impl the caller frees it",
    "@instance",
    "@extension",
    "@internal",
    "@derive from Base",
    "@op this does it",
    '@effect("io")',
    "@pure",
    "@service",
    "@since(2)",
  ])("leaves out %s of someone else's `.d.ts`", (tag) => {
    expect(skipped({ "/x.d.ts": `/** ${tag} */\nexport declare const a: 1;` })).toEqual([]);
  });
});
