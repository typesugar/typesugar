/**
 * Adding a JSDoc tag to a declaration a macro returns.
 *
 * A decorator is gone after its macro runs, and declaration emit drops it, so
 * what it says about a published declaration must be left behind in a form a
 * `.d.ts` keeps: a JSDoc tag. A consumer then reads the tag through the
 * checker ({@link hasJsDocTag}). `@decidable` and `@pure` do this.
 */

import * as ts from "typescript";
import { forEachDescendant, isJSDocTagAtLineStart, isSyntheticNode } from "./ast-utils.js";

/**
 * Does `declaration` carry the JSDoc tag `name` (without its `@`)? A mention in
 * prose or in a fenced example is not a tag ({@link isJSDocTagAtLineStart}).
 */
export function hasJsDocTag(declaration: ts.Node, name: string): boolean {
  return ts
    .getJSDocTags(declaration)
    .some((tag) => tag.tagName.text === name && isJSDocTagAtLineStart(tag));
}

/**
 * `node` with `tag` (`@pure`, `@decidable runtime`) added to its JSDoc.
 *
 * TypeScript reads only the LAST JSDoc block before a declaration, so the tag
 * is merged into the block `original` already has, not added as a second one.
 * The leading comments are re-emitted as synthetic comments: the others
 * unchanged, then the merged block last. Nothing is added when the original
 * already has a tag of that name.
 *
 * `node` is the updated declaration (decorator removed), `target` the one the
 * macro was given. The comments are read from the declaration in the source,
 * which `target` is not when another macro has already rebuilt it.
 */
export function withJsDocTag<T extends ts.Node>(node: T, target: ts.Node, tag: string): T {
  const original = ts.getOriginalNode(target);
  const name = tag.replace(/^@/, "").split(/\s/, 1)[0];
  if (!isSyntheticNode(original) && hasJsDocTag(original, name)) return node;
  return withJsDocTags(node, target, [tag]);
}

/** {@link withJsDocTag} for several tags, added whatever the block already says. */
export function withJsDocTags<T extends ts.Node>(
  node: T,
  target: ts.Node,
  tags: readonly string[]
): T {
  const rewritten = ts.getSyntheticLeadingComments(node);
  const last = rewritten?.at(-1);
  if (last?.text.startsWith("*\n")) {
    // A macro before this one has already added its own (`@pure @contract`).
    const text = last.text.trimEnd() + tags.map((tag) => `\n * ${tag}`).join("") + "\n ";
    ts.setSyntheticLeadingComments(node, [...rewritten!.slice(0, -1), { ...last, text }]);
    return node;
  }

  const original = ts.getOriginalNode(target);
  const text = isSyntheticNode(original) ? undefined : original.getSourceFile().text;
  const ranges = (text !== undefined && ts.getLeadingCommentRanges(text, original.pos)) || [];
  let jsDocIndex = -1;
  ranges.forEach((r, i) => {
    if (r.kind === ts.SyntaxKind.MultiLineCommentTrivia && text!.startsWith("/**", r.pos)) {
      jsDocIndex = i;
    }
  });
  const lines: string[] = [];
  if (jsDocIndex >= 0) {
    const r = ranges[jsDocIndex];
    // The block's lines, without the `/**`, `*/` and leading ` * `.
    for (const line of text!.slice(r.pos + 3, r.end - 2).split(/\r?\n/)) {
      lines.push(line.replace(/^\s*\*? ?/, "").trimEnd());
    }
    while (lines.length > 0 && lines[0].trim() === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  }
  lines.push(...tags);

  ts.setEmitFlags(node, ts.EmitFlags.NoLeadingComments);
  for (const r of ranges.filter((_, i) => i !== jsDocIndex)) {
    const body =
      r.kind === ts.SyntaxKind.SingleLineCommentTrivia
        ? text!.slice(r.pos + 2, r.end)
        : text!.slice(r.pos + 2, r.end - 2);
    ts.addSyntheticLeadingComment(node, r.kind, body, true);
  }
  ts.addSyntheticLeadingComment(
    node,
    ts.SyntaxKind.MultiLineCommentTrivia,
    `*\n${lines.map((l) => (l ? ` * ${l}` : " *")).join("\n")}\n `,
    true
  );
  return node;
}

/** The tags `@name` on a file's statements and class members, at any depth, that a macro would read. */
export function tagsNamed(sourceFile: ts.SourceFile, name: string): ts.JSDocTag[] {
  const tags = new Set<ts.JSDocTag>();
  forEachDescendant(sourceFile, (node) => {
    if (!ts.isStatement(node) && !ts.isClassElement(node)) return;
    for (const tag of ts.getJSDocTags(node)) {
      if (tag.tagName.text === name && isJSDocTagAtLineStart(tag)) tags.add(tag);
    }
  });
  return [...tags];
}
