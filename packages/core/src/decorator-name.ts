/**
 * What a decorator's name means in its file: decided by the file's imports,
 * resolved through the checker, never by the name alone.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { packageNameOfFile, packageOfSpecifier } from "./package-identity.js";
import { globalRegistry } from "./registry.js";

/**
 * The name of the macro that the decorator name `id` can mean: the one its
 * macro package exports it by (`derive` for `d`, after `import { derive as d }
 * from "typesugar"`). Undefined when it is known to mean something else: the
 * file's own declaration, or an import that leads to no macro package.
 *
 * `id.text` where the checker can't tell: a node that a macro generated, a name
 * without a declaration, and an ambient one (`declare function derive(…)`),
 * which is how a file types a macro name that it doesn't import.
 *
 * `id` is a node of the checker's own program, or a synthetic one.
 */
export function decoratorMacroName(checker: ts.TypeChecker, id: ts.Identifier): string | undefined {
  if (isSyntheticNode(id)) return id.text;
  let symbol = checker.getSymbolAtLocation(id);
  const isImported = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  const seen = new Set<ts.Symbol>();
  while (symbol && isImported) {
    seen.add(symbol);
    for (const decl of symbol.getDeclarations() ?? []) {
      const written = writtenImport(decl);
      if (written && hasMacro(written.module, written.name)) return written.name;
      const declaredIn = packageNameOfFile(decl.getSourceFile().fileName);
      if (declaredIn && hasMacro(declaredIn, symbol.name)) return symbol.name;
    }
    if (!(symbol.flags & ts.SymbolFlags.Alias)) break;
    const next = checker.getImmediateAliasedSymbol(symbol);
    if (!next || seen.has(next)) break;
    symbol = next;
  }
  const isKnown = isImported || symbol?.getDeclarations()?.some((d) => !isAmbient(d));
  return isKnown ? undefined : id.text;
}

/** The module and name in `import { name as x } from "module"`, and in an `export` like it. */
function writtenImport(decl: ts.Declaration): { module: string; name: string } | undefined {
  if (!ts.isImportSpecifier(decl) && !ts.isExportSpecifier(decl)) return undefined;
  const { moduleSpecifier } = ts.isImportSpecifier(decl)
    ? decl.parent.parent.parent
    : decl.parent.parent;
  if (!moduleSpecifier || !ts.isStringLiteral(moduleSpecifier)) return undefined;
  return { module: moduleSpecifier.text, name: (decl.propertyName ?? decl.name).text };
}

/** Does `module` (a specifier or a package) export a macro by this name? All of typesugar's may. */
function hasMacro(module: string, name: string): boolean {
  const packageName = packageOfSpecifier(module);
  return (
    packageName === "typesugar" ||
    packageName.startsWith("@typesugar/") ||
    [module, packageName].some((m) => globalRegistry.getByModuleExport(m, name) !== undefined)
  );
}

function isAmbient(decl: ts.Declaration): boolean {
  return (
    decl.getSourceFile().isDeclarationFile ||
    (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0
  );
}
