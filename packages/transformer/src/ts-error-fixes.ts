/**
 * Fixes for errors TypeScript itself reports where the answer is typesugar's:
 * a typesugar name used without its import. Shared by `check --json`,
 * `typesugar fix` and the editor.
 *
 * Works on the text as written (`sourceFile`, parsed with parent pointers):
 * which name the error is about is read from the node at its position, never
 * from its message.
 */

import * as ts from "typescript";
import { addImportFixes, topLevelNames, type DiagnosticFix } from "@typesugar/core";
import { hasGenericDerivation, resolveTypeclassNameAt } from "@typesugar/macros";

/** "Cannot find name 'x'", and the same with a spelling suggestion. */
const CANNOT_FIND_NAME = 2304;
const CANNOT_FIND_NAME_DID_YOU_MEAN = 2552;

/** "'X' only refers to a type, but is being used as a value here." */
const TYPE_USED_AS_VALUE = 2693;

/** The TypeScript error codes {@link tsErrorFixes} knows. */
export const FIXABLE_TS_CODES: ReadonlySet<number> = new Set([
  CANNOT_FIND_NAME,
  CANNOT_FIND_NAME_DID_YOU_MEAN,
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
