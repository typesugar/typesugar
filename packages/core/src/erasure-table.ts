/**
 * What each erased expression stood for: the side table of
 * erased-expression.ts, in a module of its own so that `cloneNodeDeep`
 * (ast-utils.ts) can carry an entry over to a copy.
 */

import type * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

/** A name the checked text needs and the file may not import. */
export interface KeptImport {
  readonly name: string;
  readonly as: string;
  readonly module: string;
}

export interface Erasure {
  /** The expression as written, around the value as it is now. */
  readonly keep: (value: ts.Expression) => ts.Expression;
  /** Were parentheses added around the value? They are for the JavaScript only. */
  readonly parenthesized?: boolean;
  /** Is what `keep` gives a member read (`b.value`) or a method call the JavaScript doesn't have? */
  readonly isRead?: boolean;
  /** Must a check of the expanded program confirm that the value read is an erased one? */
  readonly isUnsure?: boolean;
  /** What `keep` refers to that must be imported in the checked text. */
  readonly imports?: readonly KeptImport[];
  /** On a copy with no positions: what `keep` gives must have none either. */
  readonly detached?: boolean;
}

/**
 * Keyed by the generated node: live, same-pass state, shared by the package's
 * CJS and ESM builds.
 */
const erasures = sharedAcrossBuilds("erasures@1", () => new WeakMap<ts.Node, Erasure>());

export function recordErasure(erased: ts.Node, erasure: Erasure): void {
  erasures.set(erased, erasure);
}

export function ownErasureOf(node: ts.Node): Erasure | undefined {
  return erasures.get(node);
}

/**
 * What `node` stood for, if it is an erased expression, or an update of one: a
 * macro that changes something inside it rebuilds it, with a link to the node
 * it was.
 */
export function erasureOf(node: ts.Node): Erasure | undefined {
  for (let n: ts.Node | undefined = node; n; n = (n as { original?: ts.Node }).original) {
    const found = erasures.get(n);
    if (found) return found;
  }
  return undefined;
}

/** Statements that only the JavaScript has, as live as the erasures. */
const javaScriptOnly = sharedAcrossBuilds("javaScriptOnly@1", () => new WeakSet<ts.Node>());

/** `statement`, a declaration the expansion needs and the source has none of, isn't in the checked text. */
export function recordJavaScriptOnly(statement: ts.Statement): void {
  javaScriptOnly.add(statement);
}

export function isJavaScriptOnly(node: ts.Node): boolean {
  return javaScriptOnly.has(node);
}

/** What a statement was that the JavaScript has less of, or nothing. As live as the erasures. */
const writtenStatements = sharedAcrossBuilds(
  "writtenStatements@1",
  () => new WeakMap<ts.Node, ts.Statement>()
);

export function recordWrittenStatement(left: ts.Statement, written: ts.Statement): void {
  writtenStatements.set(left, written);
}

/** Through an update of it, as {@link erasureOf}. */
export function writtenStatementOf(node: ts.Node): ts.Statement | undefined {
  for (let n: ts.Node | undefined = node; n; n = (n as { original?: ts.Node }).original) {
    const found = writtenStatements.get(n);
    if (found) return found;
  }
  return undefined;
}

/** The expansions whose call the type check and the declarations read. As live as the erasures. */
const checkedAsWritten = sharedAcrossBuilds(
  "checkedAsWritten@1",
  () => new WeakMap<ts.Node, LeftOut>()
);

/** The arguments of a macro's call that aren't in its expansion. */
export interface LeftOut {
  /** Plain TypeScript, which the check reads as it is. */
  readonly plain?: readonly ts.Expression[];
  /** Code that isn't in the JavaScript: its macros are expanded for the check only. */
  readonly unused?: readonly ts.Expression[];
}

/**
 * `expansion`, the result of an expression macro, is only for the JavaScript: the type check and the
 * declarations read the macro's call, which has the type the user sees. For a macro whose expansion
 * could be an error where the call is none: `pipe(1, () => 3)` is `(() => 3)(1)`, and what
 * `comptime` computed for a `Record<string, number>` is `{ a: 1 }`.
 *
 * An argument that isn't in the expansion has to be in `leftOut`.
 */
export function checkAsWritten<T extends ts.Expression>(expansion: T, leftOut: LeftOut = {}): T {
  checkedAsWritten.set(expansion, leftOut);
  return expansion;
}

/** What {@link checkAsWritten} was told of an expansion; undefined for any other. */
export function checkedAsWrittenWith(expansion: ts.Node): LeftOut | undefined {
  return checkedAsWritten.get(expansion);
}

/** `clone`, a copy of `node` with no positions and no link to it, stands for the same. */
export function copyErasure(node: ts.Node, clone: ts.Node): void {
  const found = erasureOf(node);
  if (found) erasures.set(clone, { ...found, detached: true });
  if (javaScriptOnly.has(node)) javaScriptOnly.add(clone);
}
