/**
 * The type a JSDoc tag names (`@opaque A | null`), cut from the description
 * that may follow it.
 *
 * A tag's comment is text the checker has no node for, so it is parsed here,
 * as a type (CLAUDE.md, exception list). What the type means is never read
 * from the parsed node: the checker is asked (`representation-probe.ts`).
 */

import * as ts from "typescript";
import { getOrCreateWeak } from "./weak-cache.js";

export interface TagType {
  /** The type as written, without the description. */
  readonly text: string;
  /** Its syntax, parsed on its own: no parents, in no program. */
  readonly node: ts.TypeNode;
  /** The text of a node within `node`. */
  textOf(node: ts.Node): string;
}

/**
 * The type `comment` starts with; undefined when it doesn't start with one.
 * The type ends where the parser ends it, so a description needs no mark
 * before it (`number The distance`, `number, in metres`). JSDoc's braces
 * (`{number}`) are taken off.
 */
export function typeInTag(comment: string): TagType | undefined {
  // `Date. A date`: a full stop at the end of the type, not a qualified name.
  for (const stop of comment.matchAll(/\.(?=\s|$)/g)) {
    const sentence = comment.slice(0, stop.index);
    const type = parseType(sentence);
    if (type && sentence.trim() === type.text) return type;
  }
  const type = parseType(comment);
  if (type && !hasUntypedMember(type.node)) return type;
  // `{number}` parses as an object with a member of that name.
  const braced = /^\s*\{/.exec(comment);
  return (braced && parseType(comment.slice(braced[0].length), "}")) ?? type;
}

/** `text` up to the end of the type it starts with, which `followedBy` has to follow. */
function parseType(comment: string, followedBy = ""): TagType | undefined {
  const start = parseAlias(comment);
  if (!start || !start.source.text.slice(start.node.end).trimStart().startsWith(followedBy)) {
    return undefined;
  }
  // The parser ends `string [see the docs]` at `string [see`. What is cut off
  // has to be a type by itself: no bracket left open, and no part missing.
  const text = start.source.text.slice(start.node.pos, start.node.end).trim();
  const whole = parseAlias(`${text};`);
  if (!whole || whole.source.statements.length > 1 || whole.errors.length > 0) return undefined;
  const { source, node } = whole;
  return { text, node, textOf: (n) => source.text.slice(n.pos, n.end).trim() };
}

function parseAlias(
  type: string
): { source: ts.SourceFile; node: ts.TypeNode; errors: readonly unknown[] } | undefined {
  const source = ts.createSourceFile(
    "tag.ts",
    `type __U = ${type}`,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  const [statement] = source.statements;
  if (!statement || !ts.isTypeAliasDeclaration(statement)) return undefined;
  const { parseDiagnostics } = source as unknown as { parseDiagnostics?: readonly unknown[] };
  return { source, node: statement.type, errors: parseDiagnostics ?? [] };
}

function hasUntypedMember(node: ts.TypeNode): boolean {
  return (
    ts.isTypeLiteralNode(node) &&
    node.members.some((m) => ts.isPropertySignature(m) && m.type === undefined)
  );
}

const namedModules = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/**
 * The modules that `file` names as `import("…")`, in its comments too: a tag can name one that the
 * file doesn't import (`@impl import("./show.js").Show<Dot>`), also over more than one line. To
 * TypeScript the file doesn't rest on those in comments. An example in prose counts.
 */
export function modulesNamedIn(file: ts.SourceFile): ReadonlySet<string> {
  return getOrCreateWeak(namedModules, file, () => {
    if (!file.text.includes("import(")) return new Set();
    const names = file.text.matchAll(/\bimport\(\s*(?:\*\s*)*(["'])([^"'\n]+)\1/g);
    return new Set(Array.from(names, ([, , name]) => name!));
  });
}
