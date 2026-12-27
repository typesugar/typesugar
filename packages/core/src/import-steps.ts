/** Where an import leads: each step of it, and the files that say which version of a package it is. */

import * as ts from "typescript";
import { declaringFiles } from "./checker-internals.js";
import { packageFolderOfFile, packageNameOfFile } from "./package-identity.js";
import { collectedFrom } from "./program-internals.js";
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
 * `from` is the file that uses `symbol`. `namespaces` are what it is read from, the nearest first,
 * each with the name that is read: `ns` with `which`, in `ns.which`.
 */
export function* filesOfImport(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  symbol: ts.Symbol,
  namespaces: Iterable<{ readonly symbol: ts.Symbol; readonly member: string }> = []
): Generator<string> {
  // Without the files' syntax, and enough nearly always.
  yield* filesLeadingTo(checker, symbol);
  const read: { symbol: ts.Symbol; member?: string }[] = [{ symbol }];
  for (const namespace of namespaces) {
    yield* filesLeadingTo(checker, namespace.symbol);
    read.unshift(namespace);
  }
  yield* filesOfSteps(
    checker,
    read.flatMap((one) => [...stepsTo(checker, from, one.symbol, one.member)])
  );
}

/** {@link filesOfImport}, for the `exported` symbol of the module that `import "module"` names. */
export function* filesOfSideEffectImport(
  checker: ts.TypeChecker,
  specifier: ts.StringLiteral,
  exported: ts.Symbol
): Generator<string> {
  yield* filesLeadingTo(checker, exported);
  yield* filesOfSteps(checker, [
    originsOf(checker, specifier, exported.name),
    ...importSteps(checker, specifier.getSourceFile(), exported),
  ]);
}

/** The files of `steps`, which are in the order that the import leads through them. */
function* filesOfSteps(checker: ts.TypeChecker, steps: readonly Origins[]): Generator<string> {
  for (const { files } of steps) yield* files;
  /** The folder of a package that TypeScript reads → the file that the loader found instead. */
  const installed = new Map<string, string>();
  for (const specifier of steps.flatMap((step) => step.specifiers)) {
    const writtenIn = specifier.getSourceFile().fileName;
    const found = [...globalRegistry.filesFoundFor(specifier.text, writtenIn)];
    // A checkout may see versions of its own, that nothing loads. The installed package, for which
    // TypeScript reads the checkout, sees those that are loaded.
    const here = packageFolderOfFile(writtenIn);
    const instead = here && installed.get(here);
    if (instead && !ts.isExternalModuleNameRelative(specifier.text)) {
      found.push(...globalRegistry.filesFoundFor(specifier.text, instead));
    }
    const module = checker.getSymbolAtLocation(specifier);
    for (const { fileName } of module && found.length > 0 ? declaringFiles(module) : []) {
      const folder = packageFolderOfFile(fileName);
      if (folder && folder !== here) installed.set(folder, found[found.length - 1]);
    }
    yield* found;
  }
}

/** `symbol`, and what each alias stands for. */
function* aliasesOf(checker: ts.TypeChecker, symbol: ts.Symbol): Generator<ts.Symbol> {
  const seen = new Set<ts.Symbol>();
  for (let at: ts.Symbol | undefined = symbol; at && !seen.has(at); ) {
    seen.add(at);
    yield at;
    const isAlias: boolean = (at.flags & ts.SymbolFlags.Alias) !== 0;
    at = isAlias ? checker.getImmediateAliasedSymbol(at) : undefined;
  }
}

function* filesLeadingTo(checker: ts.TypeChecker, symbol: ts.Symbol): Generator<string> {
  for (const at of aliasesOf(checker, symbol)) {
    // An import is declared in the file that uses it, which says nothing.
    if (at === symbol && at.flags & ts.SymbolFlags.Alias) continue;
    for (const { fileName } of declaringFiles(at)) yield fileName;
  }
}

/**
 * {@link importSteps}, and before them those of the namespaces that `symbol` is taken from where it is
 * no import: `import w = ns.which`, and a value that is a namespace, as in `const n = ns`.
 */
function* stepsTo(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  symbol: ts.Symbol,
  member: string | undefined
): Generator<Origins> {
  for (const at of aliasesOf(checker, symbol)) {
    for (const decl of at.getDeclarations() ?? []) {
      if (ts.isImportEqualsDeclaration(decl)) {
        yield* stepsToQualifiedName(checker, from, decl.moduleReference);
      }
    }
    const isValue = (at.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property)) !== 0;
    if (isValue && member !== undefined) yield* stepsToValue(checker, at, member);
  }
  if (symbol.flags & ts.SymbolFlags.Alias) yield* importSteps(checker, from, symbol, member);
}

function* stepsToQualifiedName(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  name: ts.ModuleReference
): Generator<Origins> {
  if (!ts.isQualifiedName(name)) return;
  yield* stepsToQualifiedName(checker, from, name.left);
  const namespace = checker.getSymbolAtLocation(name.left);
  if (namespace) yield* stepsTo(checker, from, namespace, name.right.text);
}

/** For a value whose type is a module: the imports of that module in the file that declares the value. */
function* stepsToValue(
  checker: ts.TypeChecker,
  value: ts.Symbol,
  member: string
): Generator<Origins> {
  const decl = value.valueDeclaration;
  const module = decl && checker.getTypeOfSymbolAtLocation(value, decl).symbol;
  if (!module || !(module.flags & ts.SymbolFlags.ValueModule)) return;
  for (const specifier of collectedFrom(decl.getSourceFile()).imports ?? []) {
    if (ts.isStringLiteral(specifier) && checker.getSymbolAtLocation(specifier) === module) {
      yield originsOf(checker, specifier, member);
    }
  }
}

/**
 * What an import binds, followed to its declaration: at each step the name that
 * it is exported by there, and the modules it is known to come from. Those that
 * pass it on with `export *` count too, for a namespace those of its `member`.
 *
 * `passed` are the modules that led to `binding`.
 */
export function* importSteps(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  binding: ts.Symbol,
  member?: string,
  passed?: ReadonlySet<ts.Symbol>
): Generator<Origins & { readonly name: string }> {
  let { name } = binding;
  for (const symbol of aliasesOf(checker, binding)) {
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
          ? originsOf(checker, written.specifier, taken, new Set(passed))
          : { modules: [], files: [], specifiers: [] };
      if (declaredIn !== undefined) modules.push(declaredIn);
      if (!isHere) files.push(file.fileName);
      yield { name, modules, files, specifiers };
    }
  }
}

/**
 * The module that `specifier` names, and those that it gets its export `name`
 * from by `export = x`, or by `export * from "…"`, for which TypeScript has no alias to follow. Any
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
  const assigned = module.exports?.get(ts.InternalSymbolName.ExportEquals);
  if (assigned) {
    for (const step of importSteps(checker, specifier.getSourceFile(), assigned, name, seen)) {
      modules.push(...step.modules);
      files.push(...step.files);
      specifiers.push(...step.specifiers);
    }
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
