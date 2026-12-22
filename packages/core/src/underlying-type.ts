/**
 * The representation an `@opaque` or `@adt` type declares, as a type node.
 */

import * as ts from "typescript";
import type { TypeRewriteEntry } from "./type-rewrite-registry.js";

/**
 * Per rewrite entry: its underlying type as a type node with no positions,
 * or null when the text isn't a single type. Entries are made per program
 * from their declaration (core's type-rewrite index), so this is a cache
 * keyed by declaration identity.
 */
const parsedUnderlying = new WeakMap<TypeRewriteEntry, ts.TypeNode | null>();

/**
 * The entry's underlying type as a type node. The `@opaque` tag (and an
 * `@adt`'s variant list) carries it only as text: there is no AST of it
 * anywhere to start from, so it is parsed once, as a type, here (CLAUDE.md,
 * exception list).
 */
export function underlyingTypeOf(entry: TypeRewriteEntry): ts.TypeNode | undefined {
  let node = parsedUnderlying.get(entry);
  if (node === undefined) {
    node = parseTypeText(entry.underlyingTypeText) ?? null;
    parsedUnderlying.set(entry, node);
  }
  return node ?? undefined;
}

/** `text` as one type node with no positions; undefined when it isn't a single type. */
export function parseTypeText(text: string): ts.TypeNode | undefined {
  const source = ts.createSourceFile(
    "underlying.ts",
    `type __U = ${text};`,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
  if (diagnostics && diagnostics.length > 0) return undefined;
  const [statement] = source.statements;
  if (source.statements.length !== 1 || !statement || !ts.isTypeAliasDeclaration(statement)) {
    return undefined;
  }
  return statement.type;
}
