/**
 * Macro errors that a `// @ts-expect-error` accepts (PEP-069 Wave 6).
 *
 * Some code breaks a rule on purpose: `expect(() => clamp(5, 100, 0)).toThrow()`
 * tests that a contract's check runs. TypeScript applies its comment directives
 * to its own errors only, so a check whose errors can be meant asks here first.
 *
 * TypeScript doesn't know that such a directive was needed, and reports it as
 * unused (TS2578). A host that shows TypeScript's own diagnostics takes that
 * error away with {@link withoutUsedDirectives}.
 *
 * The record is per `SourceFile`: a watch keeps the object of a file that did
 * not change, with what its last expansion accepted.
 */

import * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

/** TS2578: "Unused '@ts-expect-error' directive." */
export const UNUSED_EXPECT_ERROR = 2578;

/** A `@ts-expect-error` or `@ts-ignore` comment, as TypeScript's scanner records it. */
export interface CommentDirective {
  readonly range: ts.TextRange;
  readonly type: number;
}

const usedDirectives = sharedAcrossBuilds("usedDirectives@1", () => {
  return new WeakMap<ts.SourceFile, Set<number>>();
});

/** The comment directives in `file` (internal to TypeScript; none if it lacks them). */
export function commentDirectives(file: ts.SourceFile): readonly CommentDirective[] {
  return (file as { commentDirectives?: readonly CommentDirective[] }).commentDirectives ?? [];
}

/**
 * The file as written, whose text `file` holds after a preprocessor changed it.
 * What the preprocessor is for doesn't parse, and then TypeScript can miss the
 * directives below it, so they are those of `file`: a preprocessor copies
 * comments as they are, so the nth copy of one's text there is the nth here.
 */
export function parseAsWritten(file: ts.SourceFile, original: string): ts.SourceFile {
  const written = ts.createSourceFile(file.fileName, original, ts.ScriptTarget.Latest, false);
  const directives = commentDirectives(file).flatMap((directive) => {
    const text = file.text.slice(directive.range.pos, directive.range.end);
    let pos = original.indexOf(text);
    for (let i = file.text.indexOf(text); i < directive.range.pos && pos >= 0; ) {
      i = file.text.indexOf(text, i + 1);
      pos = original.indexOf(text, pos + 1);
    }
    return pos < 0 ? [] : [{ ...directive, range: { pos, end: pos + text.length } }];
  });
  (written as { commentDirectives?: readonly CommentDirective[] }).commentDirectives = directives;
  return written;
}

/**
 * The directive that applies to an error at `position`, by TypeScript's own
 * rule: the nearest one above its line, with only blank and `//` lines between.
 */
export function directiveAbove(
  file: ts.SourceFile,
  position: number
): CommentDirective | undefined {
  const directives = commentDirectives(file);
  if (directives.length === 0) return undefined;
  const lineOf = (at: number): number => file.getLineAndCharacterOfPosition(at).line;
  const starts = file.getLineStarts();
  for (let line = lineOf(position) - 1; line >= 0; line--) {
    const found = directives.find((d) => lineOf(d.range.end) === line);
    if (found) return found;
    const text = file.text.slice(starts[line], starts[line + 1]).trim();
    if (text !== "" && !text.startsWith("//")) return undefined;
  }
  return undefined;
}

/**
 * The start of the code that a directive ending at `end` covers: the first line
 * after it that is not blank or a `//` comment, as TypeScript applies it.
 */
export function lineCoveredBy(text: string, end: number): number | undefined {
  let p = text.indexOf("\n", end);
  while (p >= 0) {
    const next = text.indexOf("\n", p + 1);
    const line = text.slice(p + 1, next < 0 ? text.length : next);
    const trimmed = line.trim();
    if (trimmed !== "" && !trimmed.startsWith("//")) {
      return p + 1 + (line.length - line.trimStart().length);
    }
    p = next;
  }
  return undefined;
}

/**
 * Does the user expect an error at `position`? A `// @ts-nocheck` file expects
 * them all. If so, don't report it: the directive above it counts as used.
 */
export function acceptsError(file: ts.SourceFile, position: number): boolean {
  const { checkJsDirective } = file as { checkJsDirective?: { enabled: boolean } };
  if (checkJsDirective?.enabled === false) return true;
  const directive = directiveAbove(file, position);
  if (!directive) return false;
  const used = usedDirectives.get(file) ?? new Set();
  usedDirectives.set(file, used.add(directive.range.pos));
  return true;
}

/** The positions of the directives in `file` that accepted a macro's error. */
export function usedDirectivesIn(file: ts.SourceFile): ReadonlySet<number> {
  return usedDirectives.get(file) ?? new Set();
}

/** `file` is about to be expanded again. */
export function forgetUsedDirectives(file: ts.SourceFile): void {
  usedDirectives.delete(file);
}

/** `diagnostics` without "unused directive" errors about those that accepted a macro's error. */
export function withoutUsedDirectives<T extends ts.Diagnostic>(diagnostics: readonly T[]): T[] {
  return diagnostics.filter(
    ({ code, file, start }) =>
      !(code === UNUSED_EXPECT_ERROR && file && usedDirectivesIn(file).has(start ?? -1))
  );
}
