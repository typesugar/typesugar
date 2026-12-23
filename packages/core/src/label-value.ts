/**
 * The tag a labeled block's value is read through (PEP-066).
 *
 * A labeled block in expression position (`const r = sum: { … }`) does not
 * parse, so `@typesugar/transformer` rewrites the text before parsing: the
 * block moves to statement position, followed by a statement that reads its
 * value through a tag (`sum: { … } const r = __labelvalue_0;`). The
 * transformer fills the tag with the macro's expression
 * (`@typesugar/transformer-core` `label-value.ts`). Never in user source, and
 * in the output only after an error.
 */

import * as ts from "typescript";

const PREFIX = "__labelvalue_";
const TAG = /^__labelvalue_w?\d+$/;
const WRAPPER_TAG = /^__labelvalue_w\d+$/;

/**
 * The `n`th tag of a file. `wrapper` when an arrow made for the block returns
 * it: `f(x(), (() => { sum: { … } return __labelvalue_w0; })())`, where the
 * block stands in the middle of an expression.
 */
export function labelValueTag(n: number, wrapper = false): string {
  return `${PREFIX}${wrapper ? "w" : ""}${n}`;
}

/** Is `name` a label-value tag? */
export function isLabelValueTag(name: string): boolean {
  return TAG.test(name);
}

/** Can `text` contain a label-value tag at all (a cheap test)? */
export function mayContainLabelValueTag(text: string): boolean {
  return text.includes(PREFIX);
}

/** Does a label-value tag start at `position` in `text`? */
export function startsWithLabelValueTag(text: string, position: number): boolean {
  return text.startsWith(PREFIX, position);
}

/**
 * Is `node` the arrow function the rewrite put around a labeled block
 * (`() => { sum: { … } return __labelvalue_w0; }`)? It is not in the user's
 * code and not in the output.
 */
export function isLabelValueWrapper(node: ts.Node): node is ts.ArrowFunction {
  if (!ts.isArrowFunction(node) || node.parameters.length > 0) return false;
  const last = ts.isBlock(node.body) ? node.body.statements.at(-1) : undefined;
  const value = last && ts.isReturnStatement(last) ? last.expression : undefined;
  return !!value && ts.isIdentifier(value) && WRAPPER_TAG.test(value.text);
}

/**
 * The function `node` is in, as the user wrote it: a wrapper the rewrite put
 * around a labeled block is skipped. A macro that asks about its enclosing
 * function (is it async? whose `this`?) uses this, not a walk of its own.
 */
export function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && !isLabelValueWrapper(n)) return n;
  }
  return undefined;
}
