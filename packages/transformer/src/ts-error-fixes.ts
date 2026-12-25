/**
 * Fixes for errors TypeScript itself reports where the answer is typesugar's:
 * a typesugar name used without its import, an option that typesugar no longer
 * has. Shared by `check --json`, `typesugar fix` and the editor.
 *
 * Works on the text as written (`sourceFile`, parsed with parent pointers):
 * which name the error is about is read from the node at its position, never
 * from its message.
 */

import * as ts from "typescript";
import {
  addImportFixes,
  packageNameOfFile,
  topLevelNames,
  type DiagnosticFix,
} from "@typesugar/core";
import { hasGenericDerivation, resolveTypeclassNameAt } from "@typesugar/macros";

/** "Cannot find name 'x'", and the same with a spelling suggestion. */
const CANNOT_FIND_NAME = 2304;
const CANNOT_FIND_NAME_DID_YOU_MEAN = 2552;

/** "'X' only refers to a type, but is being used as a value here." */
const TYPE_USED_AS_VALUE = 2693;

// remove-in 0.7.0: REMOVED_OPTIONS, and removedOptionFix with its test and row in cli.md
/** "Object literal may only specify known properties, and 'x' does not exist in type 'T'." */
const UNKNOWN_PROPERTY = 2353;

/** Options that did nothing and are gone, with the package whose types had them. */
const REMOVED_OPTIONS: ReadonlyMap<string, string> = new Map([
  ["cacheable", "@typesugar/core"],
  ["cacheDir", "@typesugar/transformer"],
]);

/** The TypeScript error codes {@link tsErrorFixes} knows. */
export const FIXABLE_TS_CODES: ReadonlySet<number> = new Set([
  CANNOT_FIND_NAME,
  CANNOT_FIND_NAME_DID_YOU_MEAN,
  UNKNOWN_PROPERTY,
]);

/** Parse a file as written for {@link tsErrorFixes}, which needs parent pointers. */
export function parseWritten(fileName: string, text: string): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
}

/** The fixes for a TypeScript error `code` at `start` of `sourceFile`, the file as written. */
export function tsErrorFixes(
  code: number,
  start: number,
  sourceFile: ts.SourceFile,
  program: ts.Program
): DiagnosticFix[] {
  const node = nodeStartingAt(sourceFile, start);
  if (!node) return [];
  if (code === UNKNOWN_PROPERTY) return removedOptionFix(sourceFile, node, program);
  return code === CANNOT_FIND_NAME || code === CANNOT_FIND_NAME_DID_YOU_MEAN
    ? missingImportFixes(sourceFile, node, program)
    : [];
}

/**
 * What typesugar can add to a TypeScript error that has no fix: `Point.Clone`
 * on a type of the file, whose `@derive(Clone)` makes that value.
 */
export function tsErrorHelp(
  code: number,
  start: number,
  sourceFile: ts.SourceFile,
  program: ts.Program
): string | undefined {
  if (code !== TYPE_USED_AS_VALUE) return undefined;
  const node = nodeStartingAt(sourceFile, start);
  const access = node?.parent;
  if (!node || !ts.isIdentifier(node) || !access || !ts.isPropertyAccessExpression(access)) {
    return undefined;
  }
  const isDeclaredHere = sourceFile.statements.some(
    (s) =>
      (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name.text === node.text
  );
  const file = program.getSourceFile(sourceFile.fileName);
  const member = access.name.text;
  // By what the name means in the file, as `@derive` itself reads it.
  const typeclass =
    isDeclaredHere &&
    file &&
    resolveTypeclassNameAt(program.getTypeChecker(), member, file, program);
  if (!typeclass || !hasGenericDerivation(typeclass)) return undefined;
  return (
    `\`${node.text}.${member}\` exists when \`${node.text}\` derives it: ` +
    `write \`/** @derive(${member}) */\` before its declaration.`
  );
}

/** The innermost node whose first token is at `pos`. */
function nodeStartingAt(sourceFile: ts.SourceFile, pos: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (pos < node.pos || pos >= node.end) return;
    if (node.getStart(sourceFile) === pos) found = node;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Delete an option of {@link REMOVED_OPTIONS}, with the comments that are only about it. */
function removedOptionFix(
  sourceFile: ts.SourceFile,
  name: ts.Node,
  program: ts.Program
): DiagnosticFix[] {
  const option = name.parent;
  if (!ts.isIdentifier(name) || !ts.isPropertyAssignment(option) || option.name !== name) return [];
  const owner = REMOVED_OPTIONS.get(name.text);
  // Deleting `cacheable: log()` would delete the call.
  if (!owner || !hasNoEffect(option.initializer)) return [];
  // Whose option it is goes by where the other options of the type are declared.
  const file = program.getSourceFile(sourceFile.fileName);
  if (file?.text !== sourceFile.text) return [];
  const literal = nodeStartingAt(file, option.getStart(sourceFile))?.parent.parent;
  if (!literal || !ts.isObjectLiteralExpression(literal)) return [];
  // `options?: PipelineOptions` is a union with `undefined`, which has no properties.
  const type = program.getTypeChecker().getContextualType(literal);
  const known = type?.getNonNullableType().getProperties() ?? [];
  const isTheirs = known.some((p) =>
    p.declarations?.some((d) => packageNameOfFile(d.getSourceFile().fileName) === owner)
  );
  if (!isTheirs) return [];
  return [
    {
      id: "remove-option",
      description: `Remove \`${name.text}\`, which typesugar no longer has`,
      preferred: true,
      safe: true,
      edits: [removeOptionEdit(sourceFile, option)],
    },
  ];
}

function hasNoEffect(value: ts.Expression): boolean {
  return (
    ts.isLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    ts.isIdentifier(value)
  );
}

/** The whole lines of `option` when it has them to itself, else the option and one comma. */
function removeOptionEdit(sourceFile: ts.SourceFile, option: ts.PropertyAssignment) {
  const { text, fileName } = sourceFile;
  const comma = /^\s*,/.exec(text.slice(option.end));
  const end = option.end + (comma?.[0].length ?? 0);
  const comments = ts.getLeadingCommentRanges(text, option.pos) ?? [];
  const start = comments[0]?.pos ?? option.getStart(sourceFile);
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const trailing = ts.getTrailingCommentRanges(text, end) ?? [];
  const restOfLine = /^[^\S\n]*(\r?\n|$)/.exec(text.slice(trailing.at(-1)?.end ?? end));
  if (restOfLine && text.slice(lineStart, start).trim() === "") {
    const lineEnd = (trailing.at(-1)?.end ?? end) + restOfLine[0].length;
    return { file: fileName, start: lineStart, end: lineEnd, newText: "" };
  }
  const { properties } = option.parent;
  const next = properties[properties.indexOf(option) + 1];
  const previous = properties[properties.indexOf(option) - 1];
  // `{ a, cacheDir: false }` loses the comma before it, `{ cacheDir: false, a }` the one after.
  if (!next && previous) {
    return { file: fileName, start: previous.end, end: comma ? end : option.end, newText: "" };
  }
  if (!next) {
    // `{ cacheDir: false }` becomes `{}`.
    const inside = { start: option.parent.getStart(sourceFile) + 1, end: option.parent.end - 1 };
    const others = text.slice(inside.start, start) + text.slice(end, inside.end);
    if (others.trim() === "") return { file: fileName, ...inside, newText: "" };
  }
  const until = next ? next.getStart(sourceFile) : end;
  return { file: fileName, start: option.getStart(sourceFile), end: until, newText: "" };
}

function missingImportFixes(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  program: ts.Program
): DiagnosticFix[] {
  if (!ts.isIdentifier(node)) return [];
  const name = node.text;
  if (topLevelNames(sourceFile).has(name)) return [];
  return addImportFixes(program, sourceFile, [{ name, typeOnly: !usedAsValue(sourceFile, name) }]);
}

/** Is `name` read as a value anywhere in the file? */
function usedAsValue(sourceFile: ts.SourceFile, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === name && isValueRead(node)) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function isValueRead(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPartOfTypeNode(node) || ts.isQualifiedName(parent)) return false;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  // `export { x }` exports the value of `x`, `export { x as y } from "m"` reads nothing here.
  if (ts.isExportSpecifier(parent)) {
    const { isTypeOnly, moduleSpecifier } = parent.parent.parent;
    const local = parent.propertyName ?? parent.name;
    return local === node && !parent.isTypeOnly && !isTypeOnly && !moduleSpecifier;
  }
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;
  // The name of a declaration, property or parameter.
  return !("name" in parent && parent.name === node);
}
