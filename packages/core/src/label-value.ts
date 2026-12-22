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

const PREFIX = "__labelvalue_";
const TAG = /^__labelvalue_\d+$/;

/** The `n`th tag of a file. */
export function labelValueTag(n: number): string {
  return `${PREFIX}${n}`;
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
