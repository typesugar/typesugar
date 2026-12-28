/**
 * Fixes for errors TypeScript itself reports where the answer is typesugar's:
 * a typesugar name or an extension used without its import, an option that
 * typesugar no longer has. Shared by `check --json`, `typesugar fix` and the editor.
 *
 * Works on the text as written (`sourceFile`, parsed with parent pointers):
 * which name the error is about is read from the node at its position, never
 * from its message.
 */

import * as ts from "typescript";
import {
  addImportFixes,
  deriveNamesOf,
  extensionImportHint,
  forEachDescendant,
  packageNameOfFile,
  topLevelNames,
  type DiagnosticFix,
} from "@typesugar/core";
import { hasGenericDerivation, isTypeDeclaration, resolveTypeclassNameAt } from "@typesugar/macros";
import { extensionForMethod, NO_SUCH_PROPERTY } from "./extension-import-hint.js";

/** "Cannot find name 'x'", and the same with a spelling suggestion. */
const CANNOT_FIND_NAME = 2304;
const CANNOT_FIND_NAME_DID_YOU_MEAN = 2552;

/** "'X' only refers to a type, but is being used as a value here." */
const TYPE_USED_AS_VALUE = 2693;

/**
 * "Duplicate identifier 'X'", and what else TypeScript says of two declarations of one name that
 * can't be merged: by their order, by their exports, as an import, an enum or a default export.
 */
const CANT_BE_MERGED: ReadonlySet<number> = new Set([2300, 2395, 2434, 2440, 2451, 2567, 2652]);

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
  ...NO_SUCH_PROPERTY,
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
  if (NO_SUCH_PROPERTY.has(code)) return extensionImportFixes(sourceFile, node, program);
  return code === CANNOT_FIND_NAME || code === CANNOT_FIND_NAME_DID_YOU_MEAN
    ? missingImportFixes(sourceFile, node, program)
    : [];
}

const isBlock = (n: ts.Node): boolean =>
  ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCaseBlock(n) || ts.isSourceFile(n);

/**
 * What typesugar can add to a TypeScript error `code` at `start` that has no fix: the import of the
 * extension that `n.isEven()` calls, or a word on what a derive makes.
 */
export function tsErrorHelp(
  code: number,
  start: number,
  sourceFile: ts.SourceFile,
  program: ts.Program
): string | undefined {
  if (NO_SUCH_PROPERTY.has(code)) {
    const name = nodeStartingAt(sourceFile, start);
    const extension = name && extensionForMethod(name, program);
    return extension && extensionImportHint(name.getText(sourceFile), extension.module);
  }
  const isClash = CANT_BE_MERGED.has(code);
  if (code !== TYPE_USED_AS_VALUE && !isClash) return undefined;
  const name = nodeStartingAt(sourceFile, start);
  const file = program.getSourceFile(sourceFile.fileName);
  if (!file || !name || !ts.isIdentifier(name)) return undefined;
  return isClash
    ? nameTakenHelp(code, start, name.text, file, program)
    : notDerivedHelp(name, file, program);
}

/** About another value `Point` beside the one that a derive makes. */
function nameTakenHelp(
  code: number,
  start: number,
  text: string,
  file: ts.SourceFile,
  program: ts.Program
): string | undefined {
  // Not of one that is there without the derive.
  const asWritten = program.getSemanticDiagnostics(file);
  if (asWritten.some((d) => d.code === code && d.start === start)) return undefined;
  // In a namespace or a function too: the type declared beside it, or in another block of the same
  // namespace.
  const checker = program.getTypeChecker();
  const name = nodeStartingAt(file, start);
  const blockOf = (n: ts.Node | undefined) => ts.findAncestor(n?.parent, isBlock);
  const symbol = name && checker.getSymbolAtLocation(name);
  const derived: string[] = [];
  forEachDescendant(file, (n) => {
    if (!isTypeDeclaration(n) || n.name?.text !== text) return;
    const isSame = symbol !== undefined && checker.getSymbolAtLocation(n.name) === symbol;
    if (isSame || blockOf(n) === blockOf(name)) derived.push(...deriveNamesOf(checker, n));
  });
  if (derived.length === 0) return undefined;
  return (
    `\`@derive(${derived.join(", ")})\` makes a \`namespace ${text}\` for what it derives, ` +
    `and TypeScript can't merge it with the other declaration.`
  );
}

/** About `Point.Clone`, where `@derive(Clone)` on the file's type `Point` would make that value. */
function notDerivedHelp(
  type: ts.Identifier,
  file: ts.SourceFile,
  program: ts.Program
): string | undefined {
  const access = type.parent;
  if (!ts.isPropertyAccessExpression(access)) return undefined;
  const member = access.name.text;
  const checker = program.getTypeChecker();
  const declarations = file.statements.filter(
    (s) => isTypeDeclaration(s) && s.name?.text === type.text
  );
  // Where it is written, and made nothing, the derive failed and says so, or is switched off.
  const isDerived = declarations.some((d) => deriveNamesOf(checker, d).includes(member));
  if (declarations.length === 0 || isDerived) return undefined;
  // By what the name means in the file, as `@derive` itself reads it.
  const typeclass = resolveTypeclassNameAt(checker, member, file, program);
  if (!typeclass || !hasGenericDerivation(typeclass)) return undefined;
  return (
    `\`${type.text}.${member}\` exists when \`${type.text}\` derives it: ` +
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

type Option = ts.PropertyAssignment | ts.ShorthandPropertyAssignment;

/** Delete an option of {@link REMOVED_OPTIONS}, with the comments that are only about it. */
function removedOptionFix(
  sourceFile: ts.SourceFile,
  name: ts.Node,
  program: ts.Program
): DiagnosticFix[] {
  const option = name.parent;
  if (!ts.isPropertyAssignment(option) && !ts.isShorthandPropertyAssignment(option)) return [];
  if (option.name !== name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) return [];
  const owner = REMOVED_OPTIONS.get(name.text);
  // Deleting `cacheable: log()` would delete the call.
  if (!owner || (ts.isPropertyAssignment(option) && !hasNoEffect(option.initializer))) return [];
  // Whose option it is goes by where the other options of the type are declared.
  const file = program.getSourceFile(sourceFile.fileName);
  if (file?.text !== sourceFile.text) return [];
  const literal = nodeStartingAt(file, option.getStart(sourceFile))?.parent.parent;
  if (!literal || !ts.isObjectLiteralExpression(literal)) return [];
  // `options?: PipelineOptions` is a union with `undefined`, which has no properties.
  const type = program.getTypeChecker().getContextualType(literal);
  const known = type?.getNonNullableType().getProperties() ?? [];
  const isTheirs = known.every((p) =>
    p.declarations?.some((d) => packageNameOfFile(d.getSourceFile().fileName) === owner)
  );
  if (known.length === 0 || !isTheirs) return [];
  return [
    {
      id: "remove-option",
      description: `Remove \`${name.text}\`, which typesugar no longer has`,
      preferred: true,
      safe: true,
      edits: [{ file: sourceFile.fileName, ...rangeOfOption(sourceFile, option), newText: "" }],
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

/**
 * What to delete for `option`: whole lines when it has them to itself, with the
 * comments directly above it and after it, else it and one comma. A comment
 * that may be about something else stays.
 */
function rangeOfOption({ text }: ts.SourceFile, option: Option): { start: number; end: number } {
  const start = option.end - option.getText().length;
  // The comma may be after a comment: `cacheDir: false /* why */,`.
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true);
  scanner.setText(text, option.end);
  const end = scanner.scan() === ts.SyntaxKind.CommaToken ? scanner.getTokenEnd() : option.end;
  const lineOf = (pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
  const isBlank = (from: number, to: number) => text.slice(from, to).trim() === "";

  const trailing = ts.getTrailingCommentRanges(text, end)?.at(-1)?.end ?? end;
  const restOfLine = /^[^\S\n]*(\r?\n|$)/.exec(text.slice(trailing));
  if (restOfLine && isBlank(lineOf(start), start)) {
    let from = lineOf(start);
    for (const { pos, end } of (ts.getLeadingCommentRanges(text, option.pos) ?? []).reverse()) {
      // Not one on the line of the option before, nor one with an empty line after it.
      const isDirectlyAbove = isBlank(end, from) && !/\n[^\S\n]*\n/.test(text.slice(end, from));
      if (!isDirectlyAbove || !isBlank(lineOf(pos), pos)) break;
      from = lineOf(pos);
    }
    return { start: from, end: trailing + restOfLine[0].length };
  }

  const { properties } = option.parent;
  const next = properties[properties.indexOf(option) + 1];
  const previous = properties[properties.indexOf(option) - 1];
  // `{ a, cacheDir: false }` loses the comma before it, `{ cacheDir: false, a }` the one after.
  if (next && isBlank(end, next.getStart())) return { start, end: next.getStart() };
  if (!next && previous && /^\s*,\s*$/.test(text.slice(previous.end, start))) {
    return { start: previous.end, end };
  }
  // `{ cacheDir: false }` becomes `{}`.
  const inside = { start: option.parent.getStart() + 1, end: option.parent.end - 1 };
  if (!isBlank(end, inside.end)) return { start, end };
  return isBlank(inside.start, start) ? inside : { start, end: inside.end };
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

function extensionImportFixes(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  program: ts.Program
): DiagnosticFix[] {
  const extension = extensionForMethod(node, program);
  if (!extension) return [];
  const { module, takesAnything } = extension;
  const fixes = addImportFixes(program, sourceFile, [{ name: node.getText(sourceFile), module }]);
  return takesAnything ? fixes.map((fix) => ({ ...fix, preferred: false, safe: false })) : fixes;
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
