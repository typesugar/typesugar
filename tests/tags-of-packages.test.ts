/**
 * A build that skipped typesugar's JSDoc tags says so (TS9709) for the tags that it knows. These
 * find one that it doesn't: a tag in our packages' `.d.ts` files, and the tag of a macro.
 */

import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { forEachDescendant, globalRegistry, isJSDocTagAtLineStart } from "@typesugar/core";
import { skippedTags, TYPESUGAR_TAGS } from "@typesugar/transformer-core";
import { macroEntries } from "./helpers/macro-entries.js";

const packages = path.join(__dirname, "../packages");

/** The other tags in our packages' `.d.ts` files. */
const DOCUMENTATION = new Set([
  "param",
  "returns",
  "example",
  "deprecated",
  "internal",
  "module",
  "throws",
  "template",
  "typeParam",
  "see",
  "packageDocumentation",
  "property",
  "experimental",
  // A line of prose that starts with the name of a macro, a package or a tag of an example.
  "typesugar",
  "invariant",
  "service",
  "compiled",
  "fused",
  "existential",
  "phantom",
  "transition",
  "initial",
  "terminal",
  "macro-only",
]);

function* declarationFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* declarationFiles(at);
    else if (entry.name.endsWith(".d.ts")) yield at;
  }
}

/** Those of the last comment above each declaration, which is the one that TypeScript reads. */
function tagsIn(file: string): Set<string> {
  const text = fs.readFileSync(file, "utf-8");
  const names = new Set<string>();
  forEachDescendant(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true), (node) => {
    for (const tag of ts.getJSDocTags(node)) {
      if (isJSDocTagAtLineStart(tag)) names.add(tag.tagName.text);
    }
  });
  return names;
}

describe("the JSDoc tags of typesugar's packages", () => {
  const dists = fs
    .readdirSync(packages)
    .map((name) => [name, path.join(packages, name, "dist")] as const)
    .filter(([, dist]) => fs.existsSync(dist));

  it("are there", () => {
    expect(dists.length).toBeGreaterThan(15);
  });

  it.each(dists)("%s has none in its `.d.ts` files that a build could skip silently", (_, dist) => {
    const unknown = [...declarationFiles(dist)].flatMap((file) =>
      [...tagsIn(file)]
        .filter((name) => !TYPESUGAR_TAGS.has(name) && !DOCUMENTATION.has(name))
        .map((name) => `@${name} in ${path.relative(packages, file)}`)
    );
    expect(
      unknown,
      "If typesugar's code reads the tag, add it to TYPESUGAR_TAGS in " +
        "packages/transformer-core/src/macro-helpers.ts. If not, add it to DOCUMENTATION here."
    ).toEqual([]);
  });

  it("are found where a file imports the tag's macro, for each macro there is", async () => {
    for (const [, entry] of macroEntries) await import(entry);
    const options: ts.CompilerOptions = { noLib: true, noResolve: true };
    const missed = globalRegistry.getAll().flatMap((macro) => {
      if (macro.kind !== "attribute" || macro.form === "decorator" || !macro.module) return [];
      // JSDoc ends a tag's name at the dot, so `@config.when` is only a decorator.
      if (macro.name.includes(".")) return [];
      const text = `import "${macro.module}";\n/** @${macro.name} */\nexport function f() {}\n`;
      const host: ts.CompilerHost = {
        ...ts.createCompilerHost(options),
        jsDocParsingMode: ts.JSDocParsingMode.ParseForTypeErrors,
        fileExists: (file) => file === "/a.ts",
        readFile: () => text,
        getSourceFile: (file, version) =>
          file === "/a.ts" ? ts.createSourceFile(file, text, version, true) : undefined,
      };
      const [skipped] = skippedTags(ts.createProgram(["/a.ts"], options, host));
      return skipped?.tag.tagName.text === macro.name ? [] : [`${macro.name} of ${macro.module}`];
    });
    expect(missed).toEqual([]);
  });
});
