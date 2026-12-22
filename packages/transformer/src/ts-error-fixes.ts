/**
 * Fixes for errors TypeScript itself reports where the answer is typesugar's:
 * a typesugar name used without its import, and a macro decorator on a
 * declaration that can't have decorators. Shared by `check --json`,
 * `typesugar fix` and the editor.
 *
 * Works on the text as written (`sourceFile`, parsed with parent pointers):
 * which name or decorator the error is about is read from the node at its
 * position, never from its message.
 */

import * as ts from "typescript";
import {
  addImportFixes,
  jsDocTagEdit,
  printFixNode,
  topLevelNames,
  type DiagnosticFix,
  type FixEdit,
} from "@typesugar/core";
import { hasGenericDerivation, resolveTypeclassNameAt } from "@typesugar/macros";
import { isMacroModuleSpecifier, JSDOC_MACRO_TAGS } from "@typesugar/transformer-core";

/** "Cannot find name 'x'", and the same with a spelling suggestion. */
const CANNOT_FIND_NAME = 2304;
const CANNOT_FIND_NAME_DID_YOU_MEAN = 2552;
/** "Decorators are not valid here." */
const DECORATORS_NOT_VALID = 1206;

/** "'X' only refers to a type, but is being used as a value here." */
const TYPE_USED_AS_VALUE = 2693;

/** The TypeScript error codes {@link tsErrorFixes} knows. */
export const FIXABLE_TS_CODES: ReadonlySet<number> = new Set([
  CANNOT_FIND_NAME,
  CANNOT_FIND_NAME_DID_YOU_MEAN,
  DECORATORS_NOT_VALID,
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
  if (code === DECORATORS_NOT_VALID) return decoratorToJSDocFix(sourceFile, node) ?? [];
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

/** `@derive(Eq) interface P {}` → a JSDoc `@derive(Eq)` on `P`. */
function decoratorToJSDocFix(sourceFile: ts.SourceFile, at: ts.Node): DiagnosticFix[] | undefined {
  let node: ts.Node | undefined = at;
  while (node && !ts.isDecorator(node)) node = node.parent;
  const owner = node?.parent;
  if (!owner || !("modifiers" in owner)) return undefined;
  const modifiers: readonly ts.Node[] =
    (owner.modifiers as ts.NodeArray<ts.ModifierLike> | undefined) ?? [];
  const decorators = modifiers.filter(ts.isDecorator);
  // One fix for all of the declaration's decorators: any left would still be
  // an error, and only the last JSDoc comment of a declaration is read.
  const tags = decorators.map((d) => jsDocTagOf(d, sourceFile));
  if (tags.length === 0 || !tags.every((t) => t !== undefined)) return undefined;

  const removals: FixEdit[] = decorators.map((d) => ({
    file: sourceFile.fileName,
    start: d.getStart(sourceFile),
    end: startOfNextToken(sourceFile, d.end),
    newText: "",
  }));
  // Comments between the decorators and the declaration would go with them.
  if (removals.some((r, i) => hasComment(sourceFile, decorators[i].end, r.end))) return undefined;
  const added = jsDocTagEdit(sourceFile, owner, tags, removals[0].start);
  if (!added) return undefined;
  // A new comment takes the first decorator's place.
  const [first, ...others] = removals;
  const edits =
    added.start === first.start
      ? [{ ...first, newText: added.newText }, ...others]
      : [added, first, ...others];
  const description = `Write ${tags.join(" ")} as a JSDoc tag`;
  return [{ id: "decorator-to-jsdoc", description, preferred: true, safe: true, edits }];
}

/** The macro a decorator's name is imported as from typesugar or a macro package. */
function importedMacroName(name: string, sourceFile: ts.SourceFile): string | undefined {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const el = named.elements.find((e) => e.name.text === name);
    if (!el) continue;
    return isMacroModuleSpecifier(stmt.moduleSpecifier.text)
      ? (el.propertyName ?? el.name).text
      : undefined;
  }
  return undefined;
}

/** The JSDoc form of a macro decorator; undefined when it has none, or isn't typesugar's. */
function jsDocTagOf(decorator: ts.Decorator, sourceFile: ts.SourceFile): string | undefined {
  const { expression } = decorator;
  const call = ts.isCallExpression(expression) ? expression : undefined;
  const callee = call ? call.expression : expression;
  const macro = ts.isIdentifier(callee) ? importedMacroName(callee.text, sourceFile) : undefined;
  if (!macro || !JSDOC_MACRO_TAGS.has(macro)) return undefined;
  const args = call?.arguments ?? [];
  if (args.length === 0) return `@${macro}`;
  // Only a list of names means the same in both forms.
  if (macro !== "derive" && macro !== "deriving") return undefined;
  if (!args.every(ts.isIdentifier)) return undefined;
  return `@${macro}(${args.map((a) => printFixNode(a, sourceFile)).join(", ")})`;
}

function startOfNextToken(sourceFile: ts.SourceFile, pos: number): number {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    sourceFile.languageVariant,
    sourceFile.text,
    undefined,
    pos
  );
  scanner.scan();
  return scanner.getTokenStart();
}

function hasComment(sourceFile: ts.SourceFile, start: number, end: number): boolean {
  return sourceFile.text.slice(start, end).trim() !== "";
}
