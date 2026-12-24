/**
 * What a decorator's name means in its file: decided by the file's imports,
 * resolved through the checker, never by the name alone.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { packageNameOfFile, packageOfSpecifier } from "./package-identity.js";
import { globalRegistry } from "./registry.js";

/** The macro that a decorator names. */
export interface DecoratorMacro {
  /** The name its package exports it by: `derive` for `d`, after `import { derive as d } …`. */
  name: string;
  /** Is it typesugar's `@derive` (or `@deriving`), which is no registered macro? */
  isDerive: boolean;
  /** Does a typesugar package export it? Also where the checker can't tell. */
  isTypesugars: boolean;
}

/**
 * The macro that the decorator name `id` can mean. Undefined when it is known
 * to mean something else: the file's own declaration, or an import that leads
 * to no macro.
 *
 * By the name itself where the checker can't tell: a node that a macro
 * generated, a name without a declaration, and an ambient one (`declare
 * function derive(…)`), which is how a file types a macro that it doesn't
 * import. An imported name can mean a macro registered without a module, too.
 *
 * `id` is a node of the checker's own program, or a synthetic one.
 */
export function decoratorMacro(
  checker: ts.TypeChecker,
  id: ts.Identifier
): DecoratorMacro | undefined {
  const symbol = isSyntheticNode(id) ? undefined : checker.getSymbolAtLocation(id);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) return importedMacro(checker, id, symbol);
  const isOwn = symbol?.getDeclarations()?.some((d) => !isAmbient(d));
  if (isOwn) return undefined;
  return { name: id.text, isDerive: isDeriveName(id.text), isTypesugars: true };
}

/**
 * The name that typesugar exports `decorator` by, for a macro that reads the
 * decorators of a declaration itself, such as `@since(2)` on a field. As
 * {@link decoratorMacro} decides it; undefined for any other decorator, and
 * for `@ns.name`, which no macro expands.
 */
export function typesugarDecoratorName(
  checker: ts.TypeChecker,
  decorator: ts.Decorator
): string | undefined {
  const { expression } = decorator;
  const callee = ts.isCallExpression(expression) ? expression.expression : expression;
  const macro = ts.isIdentifier(callee) ? decoratorMacro(checker, callee) : undefined;
  return macro?.isTypesugars ? macro.name : undefined;
}

/** Is `name` that of the derive macro, or its older one? */
export function isDeriveName(name: string): boolean {
  return name === "derive" || name === "deriving";
}

/** The macro that `id`, which an import binds to `binding`, leads to. */
function importedMacro(
  checker: ts.TypeChecker,
  id: ts.Identifier,
  binding: ts.Symbol
): DecoratorMacro | undefined {
  let name = id.text;
  const names = new Set<string>();
  const seen = new Set<ts.Symbol>();
  for (let symbol: ts.Symbol | undefined = binding; symbol && !seen.has(symbol); ) {
    seen.add(symbol);
    for (const decl of symbol.getDeclarations() ?? []) {
      const written = writtenImport(decl);
      const file = decl.getSourceFile();
      const isHere = file === id.getSourceFile();
      if (isHere && !written) continue;
      const exported = written?.name ?? symbol.name;
      // A default export has no name but the one it is imported by.
      if (exported !== "default") name = exported;
      names.add(name);
      const declaredIn = isHere ? undefined : packageNameOfFile(file.fileName);
      for (const module of [written?.module, declaredIn]) {
        if (module === undefined) continue;
        const isTypesugars = isTypesugarModule(module);
        if (isTypesugars || hasMacro(module, name)) {
          return { name, isDerive: isTypesugars && isDeriveName(name), isTypesugars };
        }
      }
    }
    const isAlias: boolean = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
    symbol = isAlias ? checker.getImmediateAliasedSymbol(symbol) : undefined;
  }
  const moduleless = [...names].find((n) =>
    globalRegistry.getCandidates(n, "attribute").some((m) => m.module === undefined)
  );
  return moduleless === undefined
    ? undefined
    : { name: moduleless, isDerive: false, isTypesugars: false };
}

/** The module and name of `import { name as x } from "module"`, and of an `export` like it. */
function writtenImport(decl: ts.Declaration): { module: string; name: string } | undefined {
  let statement: ts.ImportDeclaration | ts.ExportDeclaration;
  let name = "default";
  if (ts.isImportClause(decl)) {
    statement = decl.parent as ts.ImportDeclaration;
  } else if (ts.isImportSpecifier(decl) || ts.isExportSpecifier(decl)) {
    statement = ts.isImportSpecifier(decl)
      ? (decl.parent.parent.parent as ts.ImportDeclaration)
      : decl.parent.parent;
    name = (decl.propertyName ?? decl.name).text;
  } else {
    return undefined;
  }
  const { moduleSpecifier } = statement;
  if (!moduleSpecifier || !ts.isStringLiteral(moduleSpecifier)) return undefined;
  return { module: moduleSpecifier.text, name };
}

/** Any export of typesugar's packages may be a macro, registered or not. */
function isTypesugarModule(module: string): boolean {
  const packageName = packageOfSpecifier(module);
  return packageName === "typesugar" || packageName.startsWith("@typesugar/");
}

/**
 * Does the package of `module` have a macro that it exports as `name`? Any
 * entry point counts: the package's root may pass on what a subpath declares.
 */
function hasMacro(module: string, name: string): boolean {
  const packageName = packageOfSpecifier(module);
  return globalRegistry
    .getCandidates(name, "attribute")
    .some(
      (m) =>
        (m.exportName ?? m.name) === name &&
        m.module !== undefined &&
        packageOfSpecifier(m.module) === packageName
    );
}

/** Is `decl` in a declaration file, or in or itself a `declare …`? */
function isAmbient(decl: ts.Declaration): boolean {
  if (decl.getSourceFile().isDeclarationFile) return true;
  const isDeclare = (m: ts.ModifierLike) => m.kind === ts.SyntaxKind.DeclareKeyword;
  return !!ts.findAncestor(
    decl,
    (n) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some(isDeclare)
  );
}
