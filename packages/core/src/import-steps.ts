/** Where an import leads: each step of it, and the files that say which version of a package it is. */

import * as ts from "typescript";
import { declaringFiles } from "./checker-internals.js";
import { packageNameOfFile } from "./package-identity.js";
import { globalRegistry } from "./registry.js";

/** Where something comes from. */
interface Origins {
  /** The modules, as they are written or by their package. */
  readonly modules: string[];
  readonly files: string[];
  /** The specifiers that are followed. */
  readonly specifiers: ts.StringLiteral[];
}

/**
 * The names of files that say which version of a package `symbol` comes from, for
 * `MacroRegistry.copyFor`, nearest first: where it is declared and, for an import, the files that it
 * leads through. Then, for each `import` and `export` on the way, what the loader finds for it, which
 * decides where `paths` in a tsconfig leads TypeScript to files that nothing was loaded from.
 *
 * `from` is the file that uses `symbol`, and `member` what it reads from it: `which`, of the namespace
 * in `ns.which`.
 */
export function* filesOfImport(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  symbol: ts.Symbol,
  member?: string
): Generator<string> {
  // Without the files' syntax, and enough nearly always.
  yield* filesLeadingTo(checker, symbol);
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return;
  const steps = [...importSteps(checker, from, symbol, member)];
  for (const { files } of steps) yield* files;
  for (const specifier of steps.flatMap((step) => step.specifiers)) {
    yield* globalRegistry.filesFoundFor(specifier.text, specifier.getSourceFile().fileName);
  }
}

function* filesLeadingTo(checker: ts.TypeChecker, symbol: ts.Symbol): Generator<string> {
  const seen = new Set<ts.Symbol>();
  const next = (s: ts.Symbol): ts.Symbol | undefined =>
    s.flags & ts.SymbolFlags.Alias ? checker.getImmediateAliasedSymbol(s) : undefined;
  let at: ts.Symbol | undefined = next(symbol) ?? symbol;
  for (; at && !seen.has(at); at = next(at)) {
    seen.add(at);
    for (const { fileName } of declaringFiles(at)) yield fileName;
  }
}

/**
 * What an import binds, followed to its declaration: at each step the name that
 * it is exported by there, and the modules it is known to come from. Those that
 * pass it on with `export *` count too, for a namespace those of its `member`.
 */
export function* importSteps(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  binding: ts.Symbol,
  member?: string
): Generator<Origins & { readonly name: string }> {
  let { name } = binding;
  const seen = new Set<ts.Symbol>();
  for (let symbol: ts.Symbol | undefined = binding; symbol && !seen.has(symbol); ) {
    seen.add(symbol);
    for (const decl of symbol.getDeclarations() ?? []) {
      const written = writtenImport(decl);
      const file = decl.getSourceFile();
      const isHere = file === from;
      if (isHere && !written) continue;
      const exported = written?.name ?? symbol.name;
      // A default export has no name but the one it is imported by.
      if (exported !== "default") name = exported;
      const declaredIn = isHere ? undefined : packageNameOfFile(file.fileName);
      const taken = written?.name ?? member;
      const { modules, files, specifiers } =
        written && taken !== undefined
          ? originsOf(checker, written.specifier, taken)
          : { modules: [], files: [], specifiers: [] };
      if (declaredIn !== undefined) modules.push(declaredIn);
      if (!isHere) files.push(file.fileName);
      yield { name, modules, files, specifiers };
    }
    const isAlias: boolean = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
    symbol = isAlias ? checker.getImmediateAliasedSymbol(symbol) : undefined;
  }
}

/**
 * The module that `specifier` names, and those that it gets its export `name`
 * from by `export * from "…"`, for which TypeScript has no alias to follow. Any
 * of them may have a name that nothing declares: one may not resolve.
 */
function originsOf(
  checker: ts.TypeChecker,
  specifier: ts.StringLiteral,
  name: string,
  seen = new Set<ts.Symbol>()
): Origins {
  const module = checker.getSymbolAtLocation(specifier);
  const modules = [specifier.text];
  const specifiers = [specifier];
  if (!module || seen.has(module)) return { modules, files: [], specifiers };
  seen.add(module);
  const files = declaringFiles(module).map((f) => f.fileName);
  if (module.exports?.has(ts.escapeLeadingUnderscores(name))) return { modules, files, specifiers };
  const exported = checker.tryGetMemberInModuleExports(name, module);
  const stars = module.exports?.get(ts.InternalSymbolName.ExportStar)?.getDeclarations() ?? [];
  for (const star of stars) {
    const from = ts.isExportDeclaration(star) ? star.moduleSpecifier : undefined;
    if (!from || !ts.isStringLiteral(from)) continue;
    const next = checker.getSymbolAtLocation(from);
    if ((next && checker.tryGetMemberInModuleExports(name, next)) !== exported) continue;
    const names = (next ? declaringFiles(next) : []).map((f) => packageNameOfFile(f.fileName));
    const origins = originsOf(checker, from, name, seen);
    modules.push(...names.filter((p) => p !== undefined), ...origins.modules);
    files.push(...origins.files);
    specifiers.push(...origins.specifiers);
  }
  return { modules, files, specifiers };
}

/**
 * The module and name of `import { name as x } from "module"`, and of an `export` like it. A
 * namespace, `* as x` or `import x = require("module")`, has no name.
 */
function writtenImport(
  decl: ts.Declaration
): { specifier: ts.StringLiteral; name?: string } | undefined {
  if (ts.isImportEqualsDeclaration(decl)) {
    const { moduleReference: from } = decl;
    const isModule = ts.isExternalModuleReference(from) && ts.isStringLiteral(from.expression);
    return isModule ? { specifier: from.expression } : undefined;
  }
  let statement: ts.ImportDeclaration | ts.ExportDeclaration;
  let name: string | undefined;
  if (ts.isImportClause(decl)) {
    statement = decl.parent as ts.ImportDeclaration;
    name = "default";
  } else if (ts.isNamespaceImport(decl)) {
    statement = decl.parent.parent as ts.ImportDeclaration;
  } else if (ts.isNamespaceExport(decl)) {
    statement = decl.parent;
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
  return { specifier: moduleSpecifier, name };
}
