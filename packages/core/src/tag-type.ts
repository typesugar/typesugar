/**
 * The type a JSDoc tag names (`@opaque A | null`), cut from the description
 * that may follow it.
 *
 * A tag's comment is text the checker has no node for, so it is parsed here,
 * as a type (CLAUDE.md, exception list). What the type means is never read
 * from the parsed node: the checker is asked (`representation-probe.ts`).
 */

import * as ts from "typescript";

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
  const type = parseType(comment);
  if (type && !hasUntypedMember(type.node)) return type;
  // `{number}` parses as an object with a member of that name.
  const braced = /^\s*\{/.exec(comment);
  const inner = braced && parseType(comment.slice(braced[0].length), "}");
  if (inner) return inner;
  // `number.`: a full stop that ends the type would start a qualified name.
  const stop = /\.(?=\s|$)/.exec(comment);
  return type ?? (stop ? parseType(comment.slice(0, stop.index)) : undefined);
}

/** `text` up to the end of the type it starts with, which `followedBy` has to follow. */
function parseType(text: string, followedBy = ""): TagType | undefined {
  const before = "type __U = ";
  const source = ts.createSourceFile(
    "tag.ts",
    before + text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  const [statement] = source.statements;
  if (!statement || !ts.isTypeAliasDeclaration(statement)) return undefined;
  const node = statement.type;
  const { parseDiagnostics = [] } = source as unknown as {
    parseDiagnostics?: readonly { start?: number }[];
  };
  if (parseDiagnostics.some((d) => (d.start ?? 0) < node.end) || hasMissingPart(node)) {
    return undefined;
  }
  if (!source.text.slice(node.end).trimStart().startsWith(followedBy)) return undefined;
  const textOf = (n: ts.Node): string => source.text.slice(n.pos, n.end).trim();
  return { text: textOf(node), node, textOf };
}

/** Did the parser make up a name, as for `A extends` with nothing after it? */
function hasMissingPart(node: ts.Node): boolean {
  if (ts.isIdentifier(node) && node.pos === node.end) return true;
  return ts.forEachChild(node, (n) => hasMissingPart(n) || undefined) ?? false;
}

function hasUntypedMember(node: ts.TypeNode): boolean {
  return (
    ts.isTypeLiteralNode(node) &&
    node.members.some((m) => ts.isPropertySignature(m) && m.type === undefined)
  );
}
