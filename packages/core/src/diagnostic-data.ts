/**
 * The structured half of a macro diagnostic, and the edits that fix it.
 *
 * A macro diagnostic becomes a `ts.Diagnostic` whose message is one flattened
 * string. {@link DiagnosticData} travels beside it (`MacroDiagnostic.data`,
 * `TransformDiagnostic.data`, and {@link attachDiagnosticData} on the
 * `ts.Diagnostic`), so `check --json`, `typesugar fix` and the editor read
 * notes, help and fixes from it and never parse the message.
 *
 * Everything here is plain JSON (positions, not nodes), so it survives the
 * transform cache. Positions are offsets in the text of the program the macro
 * ran against; a host that preprocessed that text maps them back to the file
 * as written, as it does the diagnostic's own.
 */

import * as ts from "typescript";
import { isJSDocTagAtLineStart, isSyntheticNode } from "./ast-utils.js";
import { decoratorCallee, decoratorMacro, macroCalleeName } from "./decorator-macro.js";
import type { DiagnosticDescriptor, RichDiagnostic } from "./diagnostics.js";

/** Replace `[start, end)` of `file` with `newText`; an insertion has `start === end`. */
export interface FixEdit {
  file: string;
  start: number;
  end: number;
  newText: string;
}

/** One way to fix a diagnostic. All of its edits apply together, or none does. */
export interface DiagnosticFix {
  /** Stable name of the kind of fix, such as `add-import`. */
  id: string;
  description: string;
  /** The fix to take when only one is taken. */
  preferred: boolean;
  /**
   * Applying it keeps the program's behaviour, its public API and the types it
   * checks with, apart from the error it fixes. `typesugar fix` applies only
   * fixes that are preferred and safe.
   */
  safe: boolean;
  edits: FixEdit[];
}

/** A labelled secondary position of a diagnostic. */
export interface DiagnosticLabel {
  file: string;
  start: number;
  end: number;
  message: string;
}

export interface DiagnosticData {
  /** The message alone: no `[TS9xxx]` prefix, notes or help. */
  message: string;
  /** A {@link DiagnosticCategory} value. */
  category: string;
  notes: string[];
  help?: string;
  labels: DiagnosticLabel[];
  /** The catalogue's explanation, with the diagnostic's arguments filled in. */
  explanation?: string;
  documentationUrl?: string;
  fixes: DiagnosticFix[];
}

type WithData = ts.Diagnostic & { __typesugarData?: DiagnosticData };

/**
 * Attach `data` to a `ts.Diagnostic`. An ordinary property rather than a
 * WeakMap: hosts re-position diagnostics by copying them (`{ ...d, start }`).
 */
export function attachDiagnosticData<D extends ts.Diagnostic>(
  diagnostic: D,
  data: DiagnosticData | undefined
): D {
  if (data) (diagnostic as WithData).__typesugarData = data;
  return diagnostic;
}

/** The data attached to `diagnostic`; undefined for TypeScript's own errors. */
export function diagnosticDataOf(diagnostic: ts.Diagnostic): DiagnosticData | undefined {
  return (diagnostic as WithData).__typesugarData;
}

/** The data of a {@link RichDiagnostic}: its nodes become positions. */
export function diagnosticDataFromRich(rich: RichDiagnostic): DiagnosticData {
  const fallback = rich.primarySpan?.sourceFile;
  const fixes = [...(rich.fixes ?? [])];
  for (const s of rich.suggestions) {
    // A replacement text a macro wrote by hand: offered, never auto-applied.
    const edit = replaceNodeEdit(s.node, s.replacement, fallback);
    if (!edit) continue;
    fixes.push({
      id: s.id,
      description: s.description,
      preferred: s.isPreferred === true,
      safe: false,
      edits: [edit],
    });
  }
  const labels: DiagnosticLabel[] = [];
  for (const label of rich.labels) {
    const sf = sourceFileOf(label.node, fallback);
    if (!sf) continue;
    labels.push({
      file: sf.fileName,
      start: label.node.getStart(sf),
      end: label.node.end,
      message: label.message,
    });
  }
  return {
    message: rich.message,
    category: rich.category,
    notes: [...rich.notes],
    help: rich.help,
    labels,
    explanation: rich.explanation,
    documentationUrl: rich.seeAlso,
    fixes,
  };
}

/** Data for a diagnostic a host reports itself, without a {@link RichDiagnostic}. */
export function diagnosticDataFromDescriptor(
  descriptor: DiagnosticDescriptor,
  parts: { message?: string; help?: string; fixes?: readonly (DiagnosticFix | undefined)[] } = {}
): DiagnosticData {
  return {
    message: parts.message ?? descriptor.messageTemplate,
    category: descriptor.category,
    notes: [],
    help: parts.help,
    labels: [],
    explanation: descriptor.explanation,
    documentationUrl: descriptor.seeAlso,
    fixes: (parts.fixes ?? []).filter((f) => f !== undefined),
  };
}

/** Moves a span of one text to another; undefined when it has no counterpart there. */
export type SpanMapper = (
  file: string,
  start: number,
  end: number
) => { start: number; end: number } | undefined;

/**
 * `data` with its positions moved by `map`. A label with no counterpart is
 * dropped, and so is a fix unless every one of its edits has one.
 */
export function mapDiagnosticData(data: DiagnosticData, map: SpanMapper): DiagnosticData {
  const move = <S extends { file: string; start: number; end: number }>(span: S) => {
    const to = map(span.file, span.start, span.end);
    return to && { ...span, start: to.start, end: to.end };
  };
  return {
    ...data,
    labels: data.labels.map(move).filter((l) => l !== undefined),
    fixes: data.fixes.flatMap((fix) => {
      const edits = fix.edits.map(move).filter((e) => e !== undefined);
      return edits.length === fix.edits.length ? [{ ...fix, edits }] : [];
    }),
  };
}

/**
 * The {@link SpanMapper} step from `from` (a rewritten text) to `to` (the
 * text it was made from), given the offset map between them. A span the
 * rewrite changed has no counterpart: the text there must be the same.
 */
export function mapUnchangedSpan(
  from: string,
  to: string,
  toOriginal: (pos: number) => number | null,
  start: number,
  end: number
): { start: number; end: number } | undefined {
  const s = toOriginal(start);
  const e = end === start ? s : toOriginal(end);
  if (s === null || e === null || e < s) return undefined;
  if (from.slice(start, end) !== to.slice(s, e)) return undefined;
  // An insertion point has no text of its own: one side of it must match.
  if (start === end && from[start] !== to[s] && from[start - 1] !== to[s - 1]) return undefined;
  return { start: s, end: e };
}

/** The file a node was parsed from; undefined for a macro-generated node. */
function sourceFileOf(node: ts.Node, fallback?: ts.SourceFile): ts.SourceFile | undefined {
  if (isSyntheticNode(node)) return undefined;
  return node.getSourceFile() ?? fallback;
}

/** Replace a node's own text (its leading comments stay). */
export function replaceNodeEdit(
  node: ts.Node,
  newText: string,
  fallback?: ts.SourceFile
): FixEdit | undefined {
  const sf = sourceFileOf(node, fallback);
  return sf && { file: sf.fileName, start: node.getStart(sf), end: node.end, newText };
}

// ============================================================================
// Edit builders: build the node, print only that, splice it (CLAUDE.md)
// ============================================================================

/** Print a node the fix built, for splicing into `sourceFile`. */
export function printFixNode(node: ts.Node, sourceFile: ts.SourceFile): string {
  const newLine = usesCrLf(sourceFile)
    ? ts.NewLineKind.CarriageReturnLineFeed
    : ts.NewLineKind.LineFeed;
  return ts.createPrinter({ newLine }).printNode(ts.EmitHint.Unspecified, node, sourceFile);
}

function usesCrLf(sourceFile: ts.SourceFile): boolean {
  const lf = sourceFile.text.indexOf("\n");
  return lf > 0 && sourceFile.text[lf - 1] === "\r";
}

/** The file's own line break. */
export function newLineOf(sourceFile: ts.SourceFile): string {
  return usesCrLf(sourceFile) ? "\r\n" : "\n";
}

/** The whitespace before the first token of the line `pos` is on. */
export function indentAt(sourceFile: ts.SourceFile, pos: number): string {
  const text = sourceFile.text;
  const lineStart = sourceFile.getPositionOfLineAndCharacter(
    sourceFile.getLineAndCharacterOfPosition(pos).line,
    0
  );
  let end = lineStart;
  while (end < text.length && (text[end] === " " || text[end] === "\t")) end++;
  return text.slice(lineStart, end);
}

/** A string literal in the quotes the file's imports use. */
export function moduleSpecifierLiteral(sourceFile: ts.SourceFile, module: string) {
  const first = sourceFile.statements.find(ts.isImportDeclaration)?.moduleSpecifier;
  const single = !!first && sourceFile.text[first.getStart(sourceFile)] === "'";
  return ts.factory.createStringLiteral(module, single);
}

/** One name to import. */
export interface ImportName {
  name: string;
  /** Import it as a type (`import type` / a `type` specifier). */
  typeOnly?: boolean;
  /** It is the module's default export, which `name` names here (`import name from`). Alone. */
  isDefault?: boolean;
  /** The module to import it from, where that is known. */
  module?: string;
}

/**
 * The edit that imports `names` from `module` (none: a side-effect import).
 * Added to the file's existing import of `module` when it has one with named
 * bindings, else as a new import after the last one, or first in the file
 * with `first`. Undefined when the import is already there.
 */
export function importEdit(
  sourceFile: ts.SourceFile,
  module: string,
  names: readonly ImportName[],
  options: { first?: boolean } = {}
): FixEdit | undefined {
  const f = ts.factory;
  const file = sourceFile.fileName;
  const imports = sourceFile.statements.filter(ts.isImportDeclaration);
  const ofModule = imports.filter(
    (i) => ts.isStringLiteral(i.moduleSpecifier) && i.moduleSpecifier.text === module
  );
  const specifier = (n: ImportName, inTypeImport: boolean) =>
    f.createImportSpecifier(!!n.typeOnly && !inTypeImport, undefined, f.createIdentifier(n.name));

  if (names.length === 0) {
    if (ofModule.some((i) => !i.importClause)) return undefined;
  } else {
    for (const decl of ofModule) {
      const clause = decl.importClause;
      const named = clause?.namedBindings;
      if (names[0].isDefault) {
        if (!named || clause.isTypeOnly || clause.name) continue;
        const start = named.getStart(sourceFile);
        return { file, start, end: start, newText: `${names[0].name}, ` };
      }
      if (!clause || !named || !ts.isNamedImports(named) || named.elements.length === 0) continue;
      // A value can't be added to `import type { ... }`.
      if (clause.isTypeOnly && names.some((n) => !n.typeOnly)) continue;
      const have = new Set(named.elements.map((e) => e.name.text));
      const added = names.filter((n) => !have.has(n.name));
      if (added.length === 0) return undefined;
      const last = named.elements[named.elements.length - 1];
      const end = named.elements.hasTrailingComma ? named.elements.end : last.end;
      const start = last.getStart(sourceFile);
      const multiline =
        sourceFile.getLineAndCharacterOfPosition(start).line !==
        sourceFile.getLineAndCharacterOfPosition(named.getStart(sourceFile)).line;
      const separator = multiline
        ? `,${newLineOf(sourceFile)}${indentAt(sourceFile, start)}`
        : ", ";
      const printed = added.map((n) => printFixNode(specifier(n, clause.isTypeOnly), sourceFile));
      // A comment after the last name is about that name: go before it.
      if (ts.getTrailingCommentRanges(sourceFile.text, end)) {
        const newText = printed.map((p) => p + separator).join("");
        return { file, start, end: start, newText };
      }
      const newText = printed.map((p) => separator + p).join("");
      return { file, start: last.end, end: last.end, newText };
    }
  }

  const allTypes = names.length > 0 && names.every((n) => n.typeOnly);
  const declaration = f.createImportDeclaration(
    undefined,
    names.length === 0
      ? undefined
      : f.createImportClause(
          allTypes,
          names[0].isDefault ? f.createIdentifier(names[0].name) : undefined,
          names[0].isDefault
            ? undefined
            : f.createNamedImports(names.map((n) => specifier(n, allTypes)))
        ),
    moduleSpecifierLiteral(sourceFile, module)
  );
  const printed = printFixNode(declaration, sourceFile);
  const nl = newLineOf(sourceFile);

  if (!options.first && imports.length > 0) {
    const at = endWithTrailingComments(sourceFile, imports[imports.length - 1]);
    return { file, start: at, end: at, newText: nl + printed };
  }
  // First in the file: after `"use client"`-style directives, which must stay
  // first, and before the first statement.
  const statements = sourceFile.statements;
  let i = 0;
  while (i < statements.length && isDirective(statements[i])) i++;
  const next = statements[i];
  if (!next) {
    if (i === 0) {
      const at = sourceFile.text.length;
      return { file, start: at, end: at, newText: printed + nl };
    }
    const at = statements[i - 1].end;
    return { file, start: at, end: at, newText: nl + printed };
  }
  const at = startWithAttachedComments(sourceFile, next);
  // A blank line between the new import and code; none before another import.
  const gap = ts.isImportDeclaration(next) ? nl : nl + nl;
  return { file, start: at, end: at, newText: printed + gap };
}

/** The end of a node, with the comments that follow it on its line. */
function endWithTrailingComments(sourceFile: ts.SourceFile, { end }: ts.Node): number {
  return ts.getTrailingCommentRanges(sourceFile.text, end)?.at(-1)?.end ?? end;
}

/** `"use strict"`, `"use client"`: a string alone in a statement. */
function isDirective(stmt: ts.Statement): boolean {
  return ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression);
}

/**
 * Where to insert a statement before `stmt`: before a comment that belongs to
 * `stmt`. For an import that is only a comment directive on the line above it
 * (`// @ts-ignore`, `// eslint-disable-next-line`), so a licence header or a
 * `/// <reference>` stays at the top of the file; for any other statement, its
 * JSDoc and the comments on the lines directly above it.
 */
export function startWithAttachedComments(sourceFile: ts.SourceFile, stmt: ts.Statement): number {
  const text = sourceFile.text;
  const lineOf = (pos: number) => sourceFile.getLineAndCharacterOfPosition(pos).line;
  let at = stmt.getStart(sourceFile);
  const comments = ts.getLeadingCommentRanges(text, stmt.getFullStart()) ?? [];
  for (const c of [...comments].reverse()) {
    if (lineOf(c.end) < lineOf(at) - 1) break;
    const body = text.slice(c.pos, c.end);
    if (body.startsWith("#!") || body.startsWith("///")) break;
    const inner = body.slice(2).trimStart();
    // File-wide pragmas belong to the file, not to the statement.
    if (inner.startsWith("@ts-nocheck") || inner.startsWith("@ts-check")) break;
    if (ts.isImportDeclaration(stmt)) {
      const forNextLine =
        inner.startsWith("@ts-ignore") ||
        inner.startsWith("@ts-expect-error") ||
        inner.startsWith("eslint-disable-next-line") ||
        inner.startsWith("prettier-ignore");
      if (!forNextLine) break;
    } else if (c.pos === 0 && c.kind === ts.SyntaxKind.MultiLineCommentTrivia) {
      // A block comment that opens the file is its header, unless it is JSDoc.
      if (!body.startsWith("/**")) break;
    }
    at = c.pos;
  }
  return at;
}

/**
 * The edit that puts the tag lines `tags` (such as `@derive(Eq)`) in the JSDoc
 * of `node`: lines of its last JSDoc comment, or a new comment at `at` (by
 * default, the start of the node). Undefined when a tag can't be written in a
 * comment, or would be in an example that the comment ends with, or a new
 * comment would follow something on its line: TypeScript doesn't take that for
 * the JSDoc of `node`.
 */
export function jsDocTagEdit(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  tags: readonly string[],
  at: number = node.getStart(sourceFile)
): FixEdit | undefined {
  if (tags.length === 0 || tags.some((t) => t.includes("*/") || t.includes("\n"))) return undefined;
  const edit = tagLinesEdit(sourceFile, node, tags, at);
  return edit && readsTags(sourceFile, node, edit, tags) ? edit : undefined;
}

/** Are `tags` read as tags in the comment that `edit` makes, and not as part of an example? */
function readsTags(
  { text }: ts.SourceFile,
  node: ts.Node,
  { start, end, newText }: FixEdit,
  tags: readonly string[]
): boolean {
  const from = lastJSDoc(node)?.pos ?? start;
  const to = lastJSDoc(node)?.end ?? end;
  const comment = text.slice(from, start) + newText + text.slice(end, to);
  const probe = ts.createSourceFile("a.ts", `${comment}\nlet x;`, ts.ScriptTarget.Latest, true);
  const read = ts.getJSDocTags(probe.statements[0]).filter(isJSDocTagAtLineStart);
  return tags.every((t) => read.some((r) => r.pos >= start - from && comment.startsWith(t, r.pos)));
}

/** The comment that TypeScript reads as the JSDoc of `node`: its last one. */
function lastJSDoc(node: ts.Node): ts.JSDoc | undefined {
  const doc = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).at(-1);
  return doc?.parent === node ? doc : undefined;
}

function tagLinesEdit(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  tags: readonly string[],
  at: number
): FixEdit | undefined {
  const file = sourceFile.fileName;
  const nl = newLineOf(sourceFile);
  const indent = indentAt(sourceFile, at);
  const lines = tags.map((t) => `${nl}${indent} * ${t}`).join("");
  const doc = lastJSDoc(node);
  if (!doc) {
    const line = sourceFile.text.lastIndexOf("\n", at - 1) + 1;
    if (sourceFile.text.slice(line, at).trim()) return undefined;
    const comment = tags.length === 1 ? `/** ${tags[0]} */` : `/**${lines}${nl}${indent} */`;
    return { file, start: at, end: at, newText: `${comment}${nl}${indent}` };
  }
  const text = sourceFile.text;
  const close = doc.end - 2;
  const content = text.slice(doc.pos + 3, close).trim();
  if (content && !text.slice(doc.pos, close).includes("\n")) {
    // `/** Text. */`: the text gets a line of its own, too.
    const newText = `${nl}${indent} * ${content}${lines}${nl}${indent} `;
    return { file, start: doc.pos + 3, end: close, newText };
  }
  // Before the closing `*/`, replacing only the whitespace in front of it.
  let contentEnd = close;
  while (contentEnd > doc.pos + 3 && /\s/.test(text[contentEnd - 1])) contentEnd--;
  return {
    file,
    start: contentEnd,
    end: close,
    newText: `${lines}${nl}${indent} `,
  };
}

/**
 * The edit that adds `name` to the `@derive(...)` of a type declaration, or
 * gives it one. Undefined when it has a `@derive` whose list isn't in
 * parentheses. Without a `checker`, which knows what a decorator's name means,
 * by its name.
 */
export function addDeriveEdit(
  sourceFile: ts.SourceFile,
  node: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration,
  name: string,
  checker?: ts.TypeChecker
): FixEdit | undefined {
  const file = sourceFile.fileName;
  const modifiers: readonly ts.Node[] = node.modifiers ?? [];
  const derive = modifiers.filter(ts.isDecorator).find((decorator) => {
    const callee = decoratorCallee(decorator);
    if (!callee) return false;
    return checker
      ? decoratorMacro(checker, callee)?.isDerive
      : macroCalleeName(callee) === "derive";
  })?.expression;
  if (derive && ts.isCallExpression(derive)) {
    const args = derive.arguments;
    if (args.length === 0) return undefined;
    const at = args[args.length - 1].end;
    return { file, start: at, end: at, newText: `, ${name}` };
  }
  const tag = ts.getJSDocTags(node).find((t) => t.tagName.text === "derive");
  if (tag) {
    // The list is comment text, not syntax: find its closing parenthesis.
    const open = sourceFile.text.indexOf("(", tag.tagName.end);
    const close = sourceFile.text.indexOf(")", tag.tagName.end);
    if (open !== tag.tagName.end || close < 0 || close > tag.end) return undefined;
    const list = sourceFile.text.slice(open + 1, close).trim();
    const separator = list === "" || list.endsWith(",") ? "" : ", ";
    return { file, start: close, end: close, newText: separator + name };
  }
  return jsDocTagEdit(sourceFile, node, [`@derive(${name})`]);
}

/** Remove one name of an import: {@link removeCodeEdits}. Undefined when it stays. */
export function removeImportEdit(
  sf: ts.SourceFile,
  specifier: ts.ImportSpecifier
): FixEdit | undefined {
  return removeCodeEdits(sf, [], [specifier])?.[0];
}

/**
 * Remove `statements` ({@link removeStatementEdits}), and `names` from their
 * imports, each import with its last name. A name stays when a comment would go
 * with it, or apply to the next line. For code that goes together, one call:
 * what stays next to it is worked out from all of it.
 */
export function removeCodeEdits(
  sf: ts.SourceFile,
  statements: readonly ts.Statement[],
  names: readonly ts.ImportSpecifier[]
): FixEdit[] | undefined {
  const removed = new Set<ts.Node>([...statements, ...names]);
  const edits: FixEdit[] = [];
  for (const name of names) {
    const { elements, parent: clause } = name.parent;
    if (elements.some((e) => !removed.has(e))) {
      const edit = removeNameEdit(sf, name, removed);
      if (edit) edits.push(edit);
    } else if (!clause.name && !losesComment(sf, clause.parent as ts.ImportDeclaration)) {
      removed.add(clause.parent);
    }
  }
  const imports = sf.statements.filter((s) => ts.isImportDeclaration(s) && removed.has(s));
  // Without an import or export, the file's names would be global ones.
  if (imports.length > 0 && !sf.statements.some((s) => !removed.has(s) && makesModule(s))) {
    edits.push(replaceNodeEdit(imports.pop()!, "export {};", sf)!);
  }
  const all = [...statements, ...imports].sort((a, b) => a.pos - b.pos);
  const removals = removeStatementEdits(sf, all);
  return removals && [...edits, ...removals];
}

/** Remove `specifier` from an import that keeps a name; the names in `removed` go too. */
function removeNameEdit(
  sf: ts.SourceFile,
  specifier: ts.ImportSpecifier,
  removed: ReadonlySet<ts.Node>
): FixEdit | undefined {
  const { elements } = specifier.parent;
  const i = elements.indexOf(specifier);
  const file = sf.fileName;
  if (hasCommentInside(sf, specifier)) return undefined;
  if (elements.slice(i + 1).some((e) => !removed.has(e))) {
    const end = elements[i + 1].getStart(sf);
    if (hasText(sf, specifier.end, end)) return undefined;
    return { file, start: specifier.getStart(sf), end, newText: "" };
  }
  const start = elements[i - 1].end;
  if (hasText(sf, start, specifier.getStart(sf))) return undefined;
  return { file, start, end: specifier.end, newText: "" };
}

/** Is there more than white space and one comma from `start` to `end`? */
function hasText(sf: ts.SourceFile, start: number, end: number): boolean {
  return sf.text.slice(start, end).replace(",", "").trim() !== "";
}

/** Does `stmt` make its file a module? */
function makesModule(stmt: ts.Statement): boolean {
  return (
    ts.isImportDeclaration(stmt) ||
    ts.isExportDeclaration(stmt) ||
    ts.isExportAssignment(stmt) ||
    (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)) ||
    (ts.canHaveModifiers(stmt) &&
      ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true)
  );
}

/** Is there a comment in `node`, after its first token? */
function hasCommentInside(sf: ts.SourceFile, node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    found = n.pos > node.pos && sf.text.slice(n.pos, n.getStart(sf)).trim() !== "";
    n.getChildren(sf).forEach(visit);
  };
  visit(node);
  return found;
}

/**
 * The edits of one fix to one file, with those that touch made into one. Text
 * inserted next to a removal has no certain place, and `typesugar fix` skips
 * such a fix.
 */
export function joinTouchingEdits(edits: readonly FixEdit[]): FixEdit[] {
  const joined: FixEdit[] = [];
  for (const e of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = joined.at(-1);
    if (last?.end !== e.start) joined.push(e);
    else joined[joined.length - 1] = { ...last, end: e.end, newText: last.newText + e.newText };
  }
  return joined;
}

/**
 * Remove `statements` of one list, in source order, with their line breaks.
 * Comments stay, before one and after one on its line. When there are blank
 * lines on both sides, one goes. Undefined when a comment would go with a
 * statement, or would apply to the next one instead (`// @ts-ignore`).
 */
export function removeStatementEdits(
  sf: ts.SourceFile,
  statements: readonly ts.Statement[]
): FixEdit[] | undefined {
  const runs: Array<{ start: number; end: number; first: ts.Statement; last: ts.Statement }> = [];
  for (const stmt of statements) {
    if (losesComment(sf, stmt)) return undefined;
    const start = stmt.getStart(sf);
    const run = runs.at(-1);
    if (run && !sf.text.slice(run.end, start).trim())
      Object.assign(run, { end: stmt.end, last: stmt });
    else runs.push({ start, end: stmt.end, first: stmt, last: stmt });
  }
  const removed = new Set<ts.Node>(statements);
  return runs.map(({ start, end, first, last }) => {
    const edit = removeRunEdit(sf, start, end);
    const list = (first.parent as Partial<ts.BlockLike>).statements ?? ts.factory.createNodeArray();
    const before = list
      .slice(0, list.indexOf(first))
      .filter((s) => !removed.has(s))
      .at(-1);
    const after = list.slice(list.indexOf(last) + 1).find((s) => !removed.has(s));
    // Without a semicolon of its own, the statement before would go on in the next.
    const joins =
      before &&
      after &&
      sf.text[before.end - 1] !== ";" &&
      /[([`+\-/<]/.test(sf.text[after.getStart(sf)]);
    return joins ? { ...edit, newText: ";" } : edit;
  });
}

/** Would a comment go with `stmt`, or apply to the next line instead? */
function losesComment(sf: ts.SourceFile, stmt: ts.Statement): boolean {
  const above = sf.text.slice(stmt.getFullStart(), stmt.getStart(sf));
  return /@ts-(ignore|expect-error)\b/.test(above) || hasCommentInside(sf, stmt);
}

/** Remove the statements from `start` to `stop`. */
function removeRunEdit(sf: ts.SourceFile, start: number, stop: number): FixEdit {
  const { text } = sf;
  const after = /^[ \t]*(\r?\n)?/.exec(text.slice(stop))!;
  const isWholeLine = /(^|\n)[ \t]*$/.test(text.slice(0, start));
  if (!isWholeLine) {
    const end = after[1] ? stop : stop + after[0].length;
    return { file: sf.fileName, start, end, newText: "" };
  }
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  let end = stop + after[0].length;
  const isAfterBlank = lineStart === 0 || /\n[ \t]*\r?\n$/.test(text.slice(0, lineStart));
  const blank = /^[ \t]*\r?\n/.exec(text.slice(end));
  if (isAfterBlank && blank) end += blank[0].length;
  return { file: sf.fileName, start: lineStart, end, newText: "" };
}

/**
 * Remove a tag that has no text from its JSDoc comment, and the comment with
 * it when that says nothing else. Undefined for a tag with text.
 */
export function removeJsDocTagEdit(sf: ts.SourceFile, tag: ts.JSDocTag): FixEdit | undefined {
  const { text, fileName: file } = sf;
  const comment = tag.parent;
  if (tag.comment || !ts.isJSDoc(comment)) return undefined;
  if (comment.tags?.length === 1 && !comment.comment) {
    const rest = /^[ \t]*(\r?\n)?[ \t]*/.exec(text.slice(comment.end))![0];
    return { file, start: comment.pos, end: comment.end + rest.length, newText: "" };
  }
  const lineStart = text.lastIndexOf("\n", tag.pos - 1) + 1;
  const isOwnLine =
    lineStart > comment.pos && /^[ \t]*\*?[ \t]*$/.test(text.slice(lineStart, tag.pos));
  const rest = /^[ \t]*(\r?\n)?/.exec(text.slice(tag.tagName.end))!;
  if (isOwnLine && rest[1]) {
    return { file, start: lineStart, end: tag.tagName.end + rest[0].length, newText: "" };
  }
  // `/** @contract @pure */`, or the last tag of a comment that closes on its line.
  return { file, start: tag.pos, end: tag.tagName.end + rest[0].length, newText: "" };
}

/**
 * Remove `decorator`, with the white space after it. Undefined when a comment
 * would go with it, or would apply to the next line instead (`// @ts-ignore`),
 * or the field before it would go on in its member.
 */
export function removeDecoratorEdit(
  sf: ts.SourceFile,
  decorator: ts.Decorator
): FixEdit | undefined {
  const { text, fileName: file } = sf;
  const { parent } = decorator;
  const above = text.slice(parent.getFullStart(), parent.getStart(sf));
  if (/@ts-(ignore|expect-error)\b/.test(above)) return undefined;
  const end = decorator.end + /^\s*/.exec(text.slice(decorator.end))![0].length;
  if (/^\/[/*]/.test(text.slice(end, end + 2)) || hasCommentInside(sf, decorator)) return undefined;
  if (/^(?:[[*(]|in\b|instanceof\b)/.test(text.slice(end)) && followsOpenField(sf, parent)) {
    return undefined;
  }
  return { file, start: decorator.getStart(sf), end, newText: "" };
}

/** Is the member before `member` a field without a semicolon, `x = o`? */
function followsOpenField(sf: ts.SourceFile, member: ts.Node): boolean {
  const members: readonly ts.Node[] = ts.isClassLike(member.parent) ? member.parent.members : [];
  const before = members[members.indexOf(member) - 1];
  return !!before && ts.isPropertyDeclaration(before) && sf.text[before.end - 1] !== ";";
}

/** Add `statement` on a line of its own after `node`. */
export function addStatementAfterEdit(
  sf: ts.SourceFile,
  node: ts.Node,
  statement: ts.Statement
): FixEdit {
  const at = endWithTrailingComments(sf, node);
  const line = newLineOf(sf) + indentAt(sf, node.getStart(sf));
  const text = printFixNode(statement, sf);
  // Not inside a template literal, where it would be part of the text.
  const newText = line + (text.includes("`") ? text : text.replace(/\r?\n/g, line));
  return { file: sf.fileName, start: at, end: at, newText };
}

/** The names a file binds at its top level: imports and declarations. */
export function topLevelNames(sourceFile: ts.SourceFile): Set<string> {
  return new Set(sourceFile.statements.flatMap(namesDeclaredBy));
}

/** The names that `statement`, an import or a declaration, binds. */
export function namesDeclaredBy(statement: ts.Statement): string[] {
  const namesIn = (name: ts.BindingName): string[] =>
    ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap((el) => (ts.isOmittedExpression(el) ? [] : namesIn(el.name)));
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((d) => namesIn(d.name));
  }
  if (ts.isImportDeclaration(statement)) {
    const { name, namedBindings } = statement.importClause ?? {};
    const elements = namedBindings && ts.isNamedImports(namedBindings) && namedBindings.elements;
    const named = elements || (namedBindings ? [namedBindings as ts.NamespaceImport] : []);
    return [name, ...named.map((n) => n.name)].flatMap((id) => (id ? [id.text] : []));
  }
  const isDeclaration =
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement);
  return isDeclaration && statement.name ? [statement.name.text] : [];
}
