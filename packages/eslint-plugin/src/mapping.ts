/**
 * Mapping ESLint results from the text a processor handed to ESLint (the
 * "transformed" text) back onto the file the user actually has on disk.
 *
 * Locations (line/column) are mapped through an offset mapper. AUTOFIXES are
 * held to a stricter standard, because ESLint applies `fix.range` /
 * suggestion ranges directly to the ORIGINAL text: a range that is off by a
 * few characters corrupts the file (deep review tooling #2). A fix is kept
 * only when it can be proven to edit the same text in the original:
 *
 *   - every transformed line the fix touches, taken whole, is byte-identical
 *     to the original text at ONE constant offset `d`, where `d` is anchored
 *     by the mapper at the start of the first touched line and lands on an
 *     original line start; and
 *   - the mapper agrees with `d` at the fix's start.
 *
 * Under those conditions applying `[start + d, end + d]` to the original
 * performs exactly the edit ESLint computed on the transformed text, on the
 * same characters. Fixes on (or spanning) any line the transform changed —
 * a commented-out decorator, an HKT rewrite, macro-expanded
 * code — fail the check and are DROPPED (the problem is still reported,
 * just not auto-fixed). Dropping is always safe; mis-applying never is.
 */

import type { Linter, Rule } from "eslint";
import { isInTypesugarImport, readImports } from "./macro-syntax.js";

/** transformed offset -> original offset (null when unmappable) */
export type ToOriginal = (transformedOffset: number) => number | null;

/** Everything postprocess needs to map one file's messages. */
export interface MappingState {
  originalSource: string;
  transformedSource: string;
  toOriginal: ToOriginal;
}

// ---------------------------------------------------------------------------
// Line/column <-> offset (ESLint: 1-based line, 1-based column)
// ---------------------------------------------------------------------------

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

export class LineIndex {
  private readonly starts: number[];
  constructor(private readonly text: string) {
    this.starts = lineStarts(text);
  }

  toOffset(line: number, column: number): number {
    const l = Math.min(Math.max(line, 1), this.starts.length);
    return Math.min(this.starts[l - 1] + Math.max(column, 1) - 1, this.text.length);
  }

  toLineCol(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - this.starts[lo] + 1 };
  }

  lineStartAt(offset: number): number {
    return this.starts[this.toLineCol(offset).line - 1];
  }

  /** offset of the "\n" ending the line containing `offset`, or text length */
  lineEndAt(offset: number): number {
    const nl = this.text.indexOf("\n", offset);
    return nl === -1 ? this.text.length : nl;
  }
}

// ---------------------------------------------------------------------------
// Fix verification
// ---------------------------------------------------------------------------

/**
 * Map one fix range from transformed to original coordinates, or return null
 * when it cannot be proven to touch identical text (see module comment).
 */
function mapFixRange(
  range: readonly [number, number],
  state: MappingState,
  tIndex: LineIndex,
  oIndex: LineIndex
): [number, number] | null {
  const t = state.transformedSource;
  const o = state.originalSource;
  const [start, end] = range;
  if (!(start >= 0 && end >= start && end <= t.length)) return null;

  const lineStart = tIndex.lineStartAt(start);
  const lineEnd = tIndex.lineEndAt(end);

  const anchored = state.toOriginal(lineStart);
  if (anchored === null) return null;
  const d = anchored - lineStart;
  if (oIndex.lineStartAt(anchored) !== anchored) return null;

  const oEnd = lineEnd + d;
  if (oEnd > o.length) return null;
  if (o.slice(anchored, oEnd) !== t.slice(lineStart, lineEnd)) return null;
  // Whole lines on both sides: the original line must end where the
  // transformed one does.
  if (oEnd !== o.length && o.charCodeAt(oEnd) !== 10) return null;

  const mappedStart = state.toOriginal(start);
  if (mappedStart !== null && mappedStart !== start + d) return null;

  return [start + d, end + d];
}

function mapFix(
  fix: Rule.Fix,
  state: MappingState,
  tIndex: LineIndex,
  oIndex: LineIndex
): Rule.Fix | null {
  const range = mapFixRange(fix.range, state, tIndex, oIndex);
  return range ? { range, text: fix.text } : null;
}

// ---------------------------------------------------------------------------
// Message mapping
// ---------------------------------------------------------------------------

/**
 * Map ESLint messages produced on `state.transformedSource` back to
 * `state.originalSource`: locations through the mapper, fixes and
 * suggestions only when provably safe (unsafe ones are removed).
 */
export function mapMessages(
  messages: Linter.LintMessage[],
  state: MappingState
): Linter.LintMessage[] {
  const tIndex = new LineIndex(state.transformedSource);
  const oIndex = new LineIndex(state.originalSource);
  const identity = state.transformedSource === state.originalSource;

  return messages.map((message) => {
    if (identity) return message;
    const result: Linter.LintMessage = { ...message };

    if (message.line !== undefined && message.column !== undefined) {
      const mapped = state.toOriginal(tIndex.toOffset(message.line, message.column));
      if (mapped !== null) {
        const lc = oIndex.toLineCol(mapped);
        result.line = lc.line;
        result.column = lc.column;
        if (message.endLine !== undefined && message.endColumn !== undefined) {
          const mappedEnd = state.toOriginal(tIndex.toOffset(message.endLine, message.endColumn));
          if (mappedEnd !== null && mappedEnd >= mapped) {
            const elc = oIndex.toLineCol(mappedEnd);
            result.endLine = elc.line;
            result.endColumn = elc.column;
          } else {
            delete result.endLine;
            delete result.endColumn;
          }
        }
      }
    }

    if (message.fix) {
      const fix = mapFix(message.fix, state, tIndex, oIndex);
      if (fix) result.fix = fix;
      else delete result.fix;
    }

    if (message.suggestions) {
      const suggestions = message.suggestions.flatMap((s) => {
        const fix = mapFix(s.fix, state, tIndex, oIndex);
        return fix ? [{ ...s, fix }] : [];
      });
      if (suggestions.length > 0) result.suggestions = suggestions;
      else delete result.suggestions;
    }

    return result;
  });
}

// ---------------------------------------------------------------------------
// Shared: typesugar unused-import filtering
// ---------------------------------------------------------------------------

/** A rule's own name. A flat config chooses the prefix: `@typescript-eslint/`, `ts/`. */
export function ruleName(ruleId: string | null | undefined): string {
  return ruleId?.slice(ruleId.lastIndexOf("/") + 1) ?? "";
}

/** Names of rules that report an unused name, and may offer to remove it. */
export const UNUSED_RULES: ReadonlySet<string> = new Set([
  "no-unused-vars",
  "no-unused-modules",
  "no-unused-imports",
]);

/**
 * Whether a lint message (already mapped to ORIGINAL coordinates) is about an
 * unused import from a typesugar package — macro imports are consumed by the
 * transformer, so "unused" is expected.
 */
export function isTypesugarUnusedImportError(
  message: Linter.LintMessage,
  originalSource: string
): boolean {
  if (!UNUSED_RULES.has(ruleName(message.ruleId))) return false;
  if (message.line === undefined || message.column === undefined) return false;
  const offset = new LineIndex(originalSource).toOffset(message.line, message.column);
  return isInTypesugarImport(readImports(originalSource), offset);
}

/** Strip a UTF-8 BOM: ESLint applies fixes to the BOM-less text. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
