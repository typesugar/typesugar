/**
 * Origin tags: which macro invocation produced a piece of expanded code
 * (PEP-060 item 3, policy 2).
 *
 * The transformer tags every root of a macro's output (the node, or each
 * node of a list, that replaced the invocation) with the invocation's span
 * in the text program A was built from. When the expansion is printed, the
 * source-map walk (`generateASTSourceMap`) turns each tagged node into a
 * span of the printed text ({@link OriginSpan}), which the expanded-program
 * check reads to place an error that is only in generated code at the
 * invocation, to drop a cascade inside an invocation that reported its own
 * error, and to treat a source node a macro copied elsewhere (a
 * specialisation reuses the function's parameters) as generated.
 *
 * Keyed by node identity in a WeakMap, so the table holds nothing alive:
 * a node that is gone takes its tag with it, and a tag holds only numbers
 * and a macro name (never a SourceFile, Program or host).
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

/** The invocation a macro's output came from, in the text of program A's SourceFile. */
export interface MacroOrigin {
  /** Start of the invocation (leading trivia excluded). */
  readonly start: number;
  /** End of the invocation. */
  readonly end: number;
  /** The macro, for messages only (never used to decide anything). */
  readonly macro: string;
}

/** A tagged output root's span in the printed (expanded) text. */
export interface OriginSpan extends MacroOrigin {
  readonly genStart: number;
  readonly genEnd: number;
}

const origins = new WeakMap<ts.Node, MacroOrigin>();

// Made by `ts.factory`, including an `update*` of a program node, which
// copies the original's text range (so `isSyntheticNode` says it is real)
// but is a new node the program doesn't own.
const madeByFactory = (n: ts.Node): boolean => (n.flags & ts.NodeFlags.Synthesized) !== 0;

/**
 * Tag `output` (a node or the nodes that replaced `invocation`) as produced
 * by `invocation`. Does nothing when `invocation` has no source position (a
 * macro call inside another macro's output keeps its outer tag), or when an
 * output node already carries a tag (an inner invocation's output that the
 * outer macro returned unchanged keeps its own, tighter tag), or when the
 * output is the invocation itself (nothing was expanded). Only nodes the
 * macro made are tagged: a program-owned node it returned as is has its own
 * position (the map places it), and outlives this pass, so a tag on it would
 * go stale in a watch rebuild that reuses its SourceFile.
 */
export function tagMacroOutput(
  output: ts.Node | readonly ts.Node[] | undefined,
  invocation: ts.Node,
  macro: string,
  span?: { start: number; end: number }
): void {
  if (output === undefined || isSyntheticNode(invocation) || !invocation.parent) return;
  const origin: MacroOrigin = {
    ...(span ?? { start: invocation.getStart(), end: invocation.end }),
    macro,
  };
  for (const n of Array.isArray(output) ? output : [output as ts.Node]) {
    if (n === invocation || origins.has(n) || !madeByFactory(n)) continue;
    origins.set(n, origin);
  }
}

/**
 * The invocation `node` was tagged with, if it is a root of a macro's output,
 * or an update of one (a later pass that rebuilt the root, such as the
 * printed copy's inferred `@opaque` annotations, keeps it through
 * `node.original`).
 */
export function macroOriginOf(node: ts.Node): MacroOrigin | undefined {
  for (let n: ts.Node | undefined = node; n; n = (n as { original?: ts.Node }).original) {
    const o = origins.get(n);
    if (o) return o;
  }
  return undefined;
}

/** Where what a derive made would stand in the source, had someone written it by hand. */
export interface DerivedPlace {
  /** Below the type, or before the `}` of a class in a function, which gets static members. */
  readonly at: number;
  /** The name of the type. An `export { Point as default }` has none. */
  readonly name?: ts.TextSpan;
  /** The words of the source that it stands for: the `export default` of the type. */
  readonly without?: readonly ts.TextSpan[];
}

const derived = new WeakMap<ts.Node, DerivedPlace>();

/** Note that the derives on `declaration` made `nodes`: statements, or members of the class. */
export function markDerived(nodes: readonly ts.Node[], declaration: ts.DeclarationStatement): void {
  // One that a macro made isn't in the source.
  if (isSyntheticNode(declaration) || !declaration.parent) return;
  const { name = declaration, end } = declaration;
  const start = name.getStart();
  for (const node of nodes) {
    const at = ts.isClassElement(node) ? end - 1 : end;
    derived.set(node, { at, name: { start, length: name.end - start } });
  }
}

/**
 * Note that `statement`, `export { Point as default }`, stands for the `export default` of
 * `declarations`, which are all of `Point`.
 */
export function markSeparateDefault(
  statement: ts.ExportDeclaration,
  declarations: readonly ts.Statement[]
): void {
  const written = declarations.flatMap((d) => ts.getParseTreeNode(d, ts.isStatement) ?? []);
  if (written.length === 0) return;
  const { ExportKeyword, DefaultKeyword } = ts.SyntaxKind;
  const words = written
    .flatMap((d) => (ts.canHaveModifiers(d) ? (d.modifiers ?? []) : []))
    .filter(({ kind }) => kind === ExportKeyword || kind === DefaultKeyword);
  derived.set(statement, {
    at: written[written.length - 1].end,
    without: words.map((word) => ({ start: word.getStart(), length: word.end - word.getStart() })),
  });
}

/** The place of a node that a derive made, or of an update of one. */
export function derivedPlaceOf(node: ts.Node): DerivedPlace | undefined {
  for (let n: ts.Node | undefined = node; n; n = (n as { original?: ts.Node }).original) {
    const place = derived.get(n);
    if (place) return place;
  }
  return undefined;
}
