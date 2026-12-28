/**
 * The source of a file that TypeScript has with another text than was written.
 *
 * In a file with calls of extensions that have an `= implicit()` parameter, `p.same(q)` is
 * `same(p, q)` in the text that is parsed (transformer-core's function-calls.ts). A macro that
 * shows its argument, in a message or in what a failed check prints, shows the source: by
 * {@link sourceTextOf} instead of `node.getText()`.
 *
 * Kept by SourceFile: `watch` and the editor go on with those of an earlier program.
 */

import * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

export interface SourceOfText {
  readonly source: string;
  /** Where in the source what the file has from `start` to `end` is from. */
  rangeOf(start: number, end: number): ts.TextRange;
  /** Does the text have the start of a chain before the function that `call` calls? */
  startsChain(call: ts.CallExpression): boolean;
}

const sources = sharedAcrossBuilds(
  "sourceOfText@1",
  () => new WeakMap<ts.SourceFile, SourceOfText>()
);

export function recordSourceOfText(file: ts.SourceFile, source: SourceOfText): void {
  sources.set(file, source);
}

/** For `to`, which has the text of `from` and more in it: `placeOf` says where a place of `to` is in `from`. */
export function moveSourceOfText(
  from: ts.SourceFile,
  to: ts.SourceFile,
  placeOf: (offset: number) => number
): void {
  const source = sources.get(from);
  if (!source) return;
  const rangeOf = (start: number, end: number) => source.rangeOf(placeOf(start), placeOf(end));
  recordSourceOfText(to, { ...source, rangeOf });
}

/** `node.getText(file)`, as it was written. Like that, it throws on a node with no source. */
export function sourceTextOf(node: ts.Node, file: ts.SourceFile = node.getSourceFile()): string {
  const { pos, end } = sourceRangeOf(node, file);
  return (sources.get(file)?.source ?? file.text).slice(pos, end);
}

/** Where `node` starts and ends in the source, as it was written. */
export function sourceRangeOf(
  node: ts.Node,
  file: ts.SourceFile = node.getSourceFile()
): ts.TextRange {
  const [pos, end] = [node.getStart(file), node.end];
  return sources.get(file)?.rangeOf(pos, end) ?? { pos, end };
}

/**
 * The import declarations that `file` was written with. One that typesugar added to its text is only
 * for the call that needs it: what another call in the file gets doesn't depend on it.
 */
export function writtenImportsOf(file: ts.SourceFile): ts.ImportDeclaration[] {
  return file.statements.filter(ts.isImportDeclaration).filter((statement) => {
    const { pos, end } = sourceRangeOf(statement, file);
    return pos !== end;
  });
}

/**
 * Is `call`, of a function, one that was written `it?.label(x)`? What is before the arguments
 * then is only for TypeScript to narrow by, and isn't run: `it?.constructor.toString()…label(it!, x)`.
 */
export function isWrittenChain(call: ts.CallExpression): boolean {
  const original = ts.getOriginalNode(call);
  const file = original.getSourceFile() as ts.SourceFile | undefined;
  const source = file && sources.get(file);
  return source !== undefined && source.startsChain(original as ts.CallExpression);
}
