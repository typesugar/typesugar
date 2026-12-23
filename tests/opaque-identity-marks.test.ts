/**
 * `@opaque-identity` tells a consumer that a constructor of an `@opaque` type
 * may be erased. typesugar checks the mark where it expands the declaring file,
 * but this repo's packages are built by plain `tsc`, so nothing checks theirs:
 * this test does, by body, with the function the transformer decides by.
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { isJSDocTagAtLineStart, OPAQUE_IDENTITY_TAG, returnsItsParameter } from "@typesugar/core";

const PACKAGES = path.resolve(__dirname, "..", "packages");

const isMarked = (node: ts.Node): boolean =>
  ts
    .getJSDocTags(node)
    .some((tag) => tag.tagName.text === OPAQUE_IDENTITY_TAG && isJSDocTagAtLineStart(tag));

function sourcesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return /^(__tests__|node_modules)$/.test(e.name) ? [] : sourcesUnder(file);
    return /\.tsx?$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name) ? [file] : [];
  });
}

const files = fs
  .readdirSync(PACKAGES)
  .flatMap((p) => sourcesUnder(path.join(PACKAGES, p, "src")))
  .filter((f) => fs.readFileSync(f, "utf8").includes(`@${OPAQUE_IDENTITY_TAG}`));

describe("the packages' @opaque-identity marks", () => {
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    noResolve: true,
    types: [],
  });
  // Binds the files: a node's JSDoc is found through its parent.
  const checker = program.getTypeChecker();
  const marked = files.flatMap((f) =>
    program
      .getSourceFile(f)!
      .statements.filter(isMarked)
      .map((node) => ({ name: path.relative(PACKAGES, f), node }))
  );

  it("are on fp's Some", () => {
    expect(
      marked.map(({ name, node }) => `${name}: ${(node as ts.FunctionDeclaration).name?.text}`)
    ).toContain("fp/src/data/option.ts: Some");
  });

  it.each(marked)("$name: the body only returns the argument", ({ node }) => {
    expect(ts.isFunctionDeclaration(node)).toBe(true);
    expect(returnsItsParameter(node as ts.FunctionDeclaration, program.getTypeChecker())).toBe(
      true
    );
  });
});
