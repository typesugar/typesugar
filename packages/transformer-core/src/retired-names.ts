/**
 * A macro used under a name it no longer has (`renamedTo`): the retired form
 * TS9232 reports once per file, where the first use is dispatched. Its fix
 * changes the name throughout the file, the import included.
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  globalResolutionScope,
  isInOptedOutScope,
  isProgramFile,
  removeStatementEdits,
  renameImportEdits,
  replaceNodeEdit,
  reportRetiredForm,
  reportRetiredName,
  tagsNamed,
  usesOfImport,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import { isMacroModuleSpecifier, resolveModuleSpecifier } from "./import-resolution.js";

/** The fix that makes `edits`, if there are any: `from` is called `to` now. */
export function renameFix(from: string, to: string, edits: FixEdit[]): DiagnosticFix | undefined {
  if (edits.length === 0) return undefined;
  const description = `Rename ${from} to ${to} in this file`;
  return { id: "rename-retired", description, preferred: true, safe: true, edits };
}

/**
 * Warn that the macro `from`, used at `at` (a callee, a decorator or a tag),
 * is now called `to`. An attribute macro's JSDoc tags change with it.
 */
export function reportRenamedMacro(
  ctx: Pick<MacroContext, "sourceFile" | "diagnostic" | "program" | "typeChecker">,
  at: ts.Node,
  from: string,
  to: string,
  isAttribute: boolean
): void {
  const sign = isAttribute ? "@" : "";
  reportRetiredName(ctx, at, sign + from, () => ({
    form: `\`${sign}${from}\``,
    instead: `write \`${sign}${to}\``,
    help: `Import \`${to}\` from the package that declares \`${from}\`: it does the same.`,
    fix: renameFix(sign + from, sign + to, renameMacroEdits(ctx, from, to, isAttribute) ?? []),
  }));
}

/** Undefined when a module this file has `from` from doesn't export `to`, or isn't found. */
function renameMacroEdits(
  ctx: Pick<MacroContext, "sourceFile" | "program" | "typeChecker">,
  from: string,
  to: string,
  isAttribute: boolean
): FixEdit[] | undefined {
  if (!isProgramFile(ctx)) return undefined;
  const { sourceFile, typeChecker } = ctx;
  const edits: FixEdit[] = [];
  const rename = (id: ts.Node): void => {
    const edit = replaceNodeEdit(id, to, sourceFile);
    if (edit) edits.push(edit);
  };

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    const module = typeChecker.getSymbolAtLocation(statement.moduleSpecifier);
    const old = module && macroPackageOf(typeChecker, module, from);
    const specifier =
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.find((e) => (e.propertyName ?? e.name).text === from);
    // Not installed, so nothing says what it exports.
    if (specifier && !module) return undefined;
    if (!bindings || !old) continue;
    const isRenamable = macroPackageOf(typeChecker, module, to) === old;
    if (ts.isNamedImports(bindings)) {
      if (!specifier) continue;
      if (!isRenamable) return undefined;
      edits.push(...renameImportEdits(sourceFile, specifier, to, usesOfImport(ctx, specifier)));
    } else if (isRenamable) {
      const namespace = typeChecker.getSymbolAtLocation(bindings.name);
      forEachDescendant(sourceFile, (node) => {
        const isUse =
          ts.isPropertyAccessExpression(node) &&
          node.name.text === from &&
          typeChecker.getSymbolAtLocation(node.expression) === namespace;
        if (isUse) rename(node.name);
      });
    }
  }
  if (isAttribute) for (const tag of tagsNamed(sourceFile, from)) rename(tag.tagName);
  return edits;
}

/** The macro package that declares what `module` exports as `name`. */
function macroPackageOf(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  name: string
): string | undefined {
  const exported = checker.tryGetMemberInModuleExports(name, module);
  if (!exported) return undefined;
  const target =
    exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  const file = target.declarations?.[0]?.getSourceFile().fileName;
  const packageName = file && resolveModuleSpecifier(file);
  return packageName && isMacroModuleSpecifier(packageName) ? packageName : undefined;
}

/** Warn about the directive `"use extension"`, which nothing reads. */
export function reportRetiredDirective(ctx: Pick<MacroContext, "sourceFile" | "diagnostic">): void {
  const { sourceFile } = ctx;
  const directives = sourceFile.statements.filter(
    (s): s is ts.ExpressionStatement =>
      ts.isExpressionStatement(s) &&
      ts.isStringLiteral(s.expression) &&
      s.expression.text === "use extension"
  );
  if (directives.length === 0) return;
  if (isInOptedOutScope(sourceFile, directives[0], globalResolutionScope, "macros")) return;
  const edits = removeStatementEdits(sourceFile, directives);
  reportRetiredForm(ctx, directives[0], {
    form: '`"use extension"`',
    instead: "delete it, it has no effect",
    fix: edits && {
      id: "remove-directive",
      description: 'Delete "use extension"',
      preferred: true,
      safe: true,
      edits,
    },
  });
}
