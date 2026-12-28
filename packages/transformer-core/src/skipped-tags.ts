/**
 * typesugar's JSDoc tags that TypeScript didn't parse.
 *
 * The `tsc` command parses the JSDoc of a `.ts` file only where it has `@see` or `@link`
 * (`JSDocParsingMode.ParseForTypeErrors`). A tag in any other comment is then in no node, and
 * nothing that reads tags can tell. The file says how it was parsed, so this holds for each host.
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  globalResolutionScope,
  isJSDocTagAtLineStart,
  mayHaveTag,
  mentions,
  scanImportsForScope,
} from "@typesugar/core";
import { isMacroTag } from "./macro-helpers.js";

/**
 * Tags that say what a declaration is to the files that use it, as a package's `.d.ts` has them.
 * No other tool has these words, except `impl`, which has a type after it here.
 */
const DECLARATION_TAGS: ReadonlySet<string> = new Set([
  "typeclass",
  "impl",
  "opaque",
  "syntax-labels",
  "syntax-methods",
  "syntax-operators",
]);

const isDeclarationTag = (tag: ts.JSDocTag): boolean =>
  DECLARATION_TAGS.has(tag.tagName.text) &&
  isJSDocTagAtLineStart(tag) &&
  (tag.tagName.text !== "impl" || !!ts.getTextOfJSDocComment(tag.comment)?.includes("<"));

/** The first such tag in each file of `program` that has one: the project's own files first. */
export function skippedTags(program: ts.Program): { file: ts.SourceFile; tag: ts.JSDocTag }[] {
  const found = program.getSourceFiles().flatMap((file) => {
    const tag = wasParsedInPart(file) ? firstSkippedTag(file, program) : undefined;
    return tag ? [{ file, tag }] : [];
  });
  const isDeclared = ({ file }: { file: ts.SourceFile }) => Number(file.isDeclarationFile);
  return found.sort((a, b) => isDeclared(a) - isDeclared(b));
}

/** `jsDocParsingMode` is internal in TypeScript's types. A file of TypeScript 7.1 has none. */
function wasParsedInPart(file: ts.SourceFile): boolean {
  const { jsDocParsingMode = ts.JSDocParsingMode.ParseAll } = file as {
    jsDocParsingMode?: ts.JSDocParsingMode;
  };
  return jsDocParsingMode !== ts.JSDocParsingMode.ParseAll;
}

/** Parses `file` again with all its JSDoc, to compare. The tag is a node of that copy. */
function firstSkippedTag(file: ts.SourceFile, program: ts.Program): ts.JSDocTag | undefined {
  const mayHaveOne = file.isDeclarationFile
    ? [...DECLARATION_TAGS].some((name) => mayHaveTag(file, `@${name}`))
    : mentions(file, "@");
  if (!mayHaveOne) return undefined;
  const parsed = new Set<number>();
  forEachDescendant(file, (node) => {
    for (const comment of jsDocOf(node)) parsed.add(comment.pos);
  });
  const whole = ts.createSourceFile(file.fileName, file.text, file.languageVersion, true);
  let first: ts.JSDocTag | undefined;
  forEachDescendant(whole, (node) => {
    if (first) return false;
    // TypeScript reads only the last comment above a declaration.
    const comment = jsDocOf(node).at(-1);
    if (!comment || parsed.has(comment.pos)) return;
    first = comment.tags?.find(
      (tag) => isDeclarationTag(tag) || (!file.isDeclarationFile && isMacroTag(tag, node))
    );
  });
  if (!first) return undefined;
  scanImportsForScope(file, globalResolutionScope, program);
  return globalResolutionScope.getScope(file.fileName).optedOut ? undefined : first;
}

const jsDocOf = (node: ts.Node): readonly ts.JSDoc[] =>
  (node as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [];
