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
  isDeriveName,
  isInOptedOutScope,
  isJSDocTagAtLineStart,
  mayHaveTag,
  mentions,
} from "@typesugar/core";
import { isMacroTag, isOfMissingPackage, TYPESUGAR_TAGS } from "./macro-helpers.js";
import { isMacroNameRegistered } from "./import-resolution.js";
import { scopeFor } from "./type-rewrite-providers.js";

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
    ? [...TYPESUGAR_TAGS.keys()].some((name) => mayHaveTag(file, `@${name}`))
    : mentions(file, "@");
  if (!mayHaveOne) return undefined;
  const parsed = new Set<number>();
  forEachDescendant(file, (node) => {
    for (const comment of jsDocOf(node)) parsed.add(comment.pos);
  });
  const whole = ts.createSourceFile(file.fileName, file.text, file.languageVersion, true);
  const isRead = (tag: ts.JSDocTag, node: ts.Node): boolean => {
    // The macro of a tag that is a macro's own runs only where the file imports it.
    const isMacros = !file.isDeclarationFile && isMacroNameRegistered(nameOf(tag), "attribute");
    const isOurs =
      (!file.isDeclarationFile && isMacroTag(tag, node)) || (!isMacros && declaresSomething(tag));
    return isOurs && !isOptedOut(tag, node);
  };
  const isOptedOut = (tag: ts.JSDocTag, node: ts.Node): boolean => {
    const scope = scopeFor(file, program);
    return (
      isInOptedOutScope(whole, node, scope, "macros") ||
      (isDeriveName(nameOf(tag)) && isInOptedOutScope(whole, node, scope, "derive"))
    );
  };
  let first: ts.JSDocTag | undefined;
  forEachDescendant(whole, (node) => {
    if (first) return false;
    // TypeScript reads only the last comment above a declaration.
    const comment = jsDocOf(node).at(-1);
    if (comment && !parsed.has(comment.pos)) first = comment.tags?.find((tag) => isRead(tag, node));
  });
  return first;
}

/** Does `tag` say something about its declaration to the files that use it? */
function declaresSomething(tag: ts.JSDocTag): boolean {
  const text = ts.getTextOfJSDocComment(tag.comment)?.trim() ?? "";
  return (
    !!TYPESUGAR_TAGS.get(nameOf(tag))?.declares?.test(text) &&
    !isOfMissingPackage(nameOf(tag)) &&
    isJSDocTagAtLineStart(tag)
  );
}

const nameOf = (tag: ts.JSDocTag): string => tag.tagName.text;

const jsDocOf = (node: ts.Node): readonly ts.JSDoc[] =>
  (node as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [];
