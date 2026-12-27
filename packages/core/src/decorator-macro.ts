/**
 * What a decorator's name means in its file, and a name in a `@derive`: decided
 * by the file's imports, resolved through the checker, never by the name alone.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { packageNameOfFile, packageOfSpecifier } from "./package-identity.js";
import { globalRegistry } from "./registry.js";
import type { DeriveMacro, MacroDefinition, MacroKind } from "./types.js";

/** The macro that a decorator names. */
export interface DecoratorMacro {
  /**
   * The name its package exports it by: `derive` for `d`, after `import { derive as d } …`. For a
   * member of an exported object both names: `config.when`.
   */
  name: string;
  /** Is it typesugar's `@derive` (or `@deriving`), which is no registered macro? */
  isDerive: boolean;
  /** Does a typesugar package export it? Also where the checker can't tell. */
  isTypesugars: boolean;
}

/** What a call or a decorator may name a macro with: `derive` or `T.derive`. */
export type MacroCallee =
  | ts.Identifier
  | (ts.PropertyAccessExpression & { readonly expression: ts.Identifier });

export function isMacroCallee(node: ts.Expression): node is MacroCallee {
  return (
    ts.isIdentifier(node) ||
    (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression))
  );
}

/** The name in `callee`, without what it is a member of: `derive` for `T.derive`. */
export function macroCalleeName(callee: MacroCallee): string {
  return (ts.isIdentifier(callee) ? callee : callee.name).text;
}

/** What `decorator` names, called or not. Undefined for any other expression, such as `@a.b.c`. */
export function decoratorCallee({ expression }: ts.Decorator): MacroCallee | undefined {
  const callee = ts.isCallExpression(expression) ? expression.expression : expression;
  return isMacroCallee(callee) ? callee : undefined;
}

/**
 * The macro that the decorator `@callee` can mean. Undefined when it is known
 * to mean something else: the file's own declaration, or an import that leads
 * to no macro.
 *
 * By the name itself where the checker can't tell: a node that a macro
 * generated, a name without a declaration, and an ambient one (`declare
 * function derive(…)`), which is how a file types a macro that it doesn't
 * import.
 *
 * `callee` is a node of the checker's own program, or a synthetic one.
 */
export function decoratorMacro(
  checker: ts.TypeChecker,
  callee: MacroCallee
): DecoratorMacro | undefined {
  if (ts.isPropertyAccessExpression(callee)) return memberMacro(checker, callee);
  const id = callee;
  const symbol = isSyntheticNode(id) ? undefined : checker.getSymbolAtLocation(id);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    return macroAmong(importSteps(checker, id.getSourceFile(), id.text, symbol));
  }
  const isOwn = symbol?.getDeclarations()?.some((d) => !isAmbient(d));
  if (isOwn) return undefined;
  return { name: id.text, isDerive: isDeriveName(id.text), isTypesugars: true };
}

/**
 * The name that typesugar exports `decorator` by, for a macro that reads the
 * decorators of a declaration itself, such as `@since(2)` on a field. As
 * {@link decoratorMacro} decides it; undefined for any other decorator.
 */
export function typesugarDecoratorName(
  checker: ts.TypeChecker,
  decorator: ts.Decorator
): string | undefined {
  const callee = decoratorCallee(decorator);
  const macro = callee && decoratorMacro(checker, callee);
  return macro?.isTypesugars ? macro.name : undefined;
}

/**
 * The macro that `T.derive` names, with a namespace import `T`, or `config.when`, with an import of
 * the object `config`. The second is registered as `config.when`.
 */
function memberMacro(
  checker: ts.TypeChecker,
  { expression: object, name: { text: member } }: MacroCallee & ts.PropertyAccessExpression
): DecoratorMacro | undefined {
  const binding = isSyntheticNode(object) ? undefined : checker.getSymbolAtLocation(object);
  if (!binding || !(binding.flags & ts.SymbolFlags.Alias)) return undefined;
  const file = object.getSourceFile();
  const namespace = binding.getDeclarations()?.find(ts.isNamespaceImport);
  if (!namespace) {
    const steps = importSteps(checker, file, object.text, binding);
    return macroAmong(steps, (exported) => `${exported}.${member}`);
  }
  const specifier = namespace.parent.parent.moduleSpecifier as ts.StringLiteral;
  const exported = checker.tryGetMemberInModuleExports(member, checker.getAliasedSymbol(binding));
  return macroAmong([
    { name: member, modules: [specifier.text, ...starExporters(checker, specifier, member)] },
    ...(exported ? importSteps(checker, file, member, exported) : []),
  ]);
}

/** Is `name` that of the derive macro, or its older one? */
export function isDeriveName(name: string): boolean {
  return name === "derive" || name === "deriving";
}

/**
 * The macro that the first of `steps` to reach one leads to. `registeredAs` gives the name that a
 * macro is registered by, from the export's.
 */
function macroAmong(
  steps: Iterable<ImportStep>,
  registeredAs = (exported: string) => exported
): DecoratorMacro | undefined {
  for (const { name: exported, modules } of steps) {
    const name = registeredAs(exported);
    for (const module of modules) {
      const isTypesugars = isTypesugarModule(module);
      if (isTypesugars || macroOf(module, name, "attribute")) {
        return { name, isDerive: isTypesugars && isDeriveName(name), isTypesugars };
      }
    }
  }
  return undefined;
}

/**
 * The derive macro that `name` means in a `@derive(name)` on `declaration`, as
 * a decorator or a tag: the one that the file's import of `name` leads to.
 * Undefined when `name` is known to mean something else, such as a typeclass
 * of another package with the name of a derive macro.
 *
 * `byName` decides where the checker can't tell: for a name that the file
 * doesn't bind, as in a declaration file, whose emit drops an import that only
 * a tag uses, or that it binds to an ambient declaration.
 *
 * With `suffix`, the macro is registered as the name with that added.
 *
 * `declaration` is a node of the checker's own program, or a synthetic one.
 */
export function deriveMacroAt(
  checker: ts.TypeChecker,
  name: string,
  declaration: ts.Node,
  options: { suffix?: string; byName?: (name: string) => MacroDefinition | undefined } = {}
): DeriveMacro | undefined {
  const { suffix = "", byName = (n: string) => globalRegistry.getDerive(n) } = options;
  const find = (module: string, exported: string): MacroDefinition | undefined =>
    macroOf(module, exported + suffix, "derive");
  const meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias;
  const symbol = isSyntheticNode(declaration)
    ? undefined
    : // From outside the declaration: its type parameters aren't in scope at its tags.
      checker.resolveName(name, declaration.parent, meaning, /* excludeGlobals */ true);
  const file = declaration.getSourceFile();
  let macro: MacroDefinition | undefined;
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    for (const step of importSteps(checker, file, name, symbol)) {
      for (const module of step.modules) macro ??= find(module, step.name);
    }
  } else if (symbol?.getDeclarations()?.some((d) => !isAmbient(d))) {
    // A file of the macro's own package may declare what the macro is named for.
    const packageName = packageNameOfFile(file.fileName);
    macro = packageName === undefined ? undefined : find(packageName, name);
  } else {
    macro = byName(name + suffix);
  }
  return macro as DeriveMacro | undefined;
}

interface ImportStep {
  name: string;
  modules: string[];
}

/**
 * What an import binds, followed to its declaration: at each step the name that
 * it is exported by there, and the modules it is known to come from. Those that
 * pass it on with `export *` count too.
 */
function* importSteps(
  checker: ts.TypeChecker,
  from: ts.SourceFile,
  local: string,
  binding: ts.Symbol
): Generator<ImportStep> {
  let name = local;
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
      const passedOn = written ? starExporters(checker, written.specifier, exported) : [];
      const modules = [written?.specifier.text, ...passedOn, declaredIn];
      yield { name, modules: modules.filter((m) => m !== undefined) };
    }
    const isAlias: boolean = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
    symbol = isAlias ? checker.getImmediateAliasedSymbol(symbol) : undefined;
  }
}

/**
 * The modules that the one `specifier` names gets its export `name` from by
 * `export * from "…"`, for which TypeScript has no alias to follow. Any of
 * them may have a name that nothing declares: one may not resolve.
 */
function starExporters(
  checker: ts.TypeChecker,
  specifier: ts.StringLiteral,
  name: string,
  seen = new Set<ts.Symbol>()
): string[] {
  const module = checker.getSymbolAtLocation(specifier);
  if (!module || seen.has(module)) return [];
  seen.add(module);
  if (module.exports?.has(ts.escapeLeadingUnderscores(name))) return [];
  const exported = checker.tryGetMemberInModuleExports(name, module);
  const stars = module.exports?.get(ts.InternalSymbolName.ExportStar)?.getDeclarations() ?? [];
  return stars.flatMap((star) => {
    const from = ts.isExportDeclaration(star) ? star.moduleSpecifier : undefined;
    if (!from || !ts.isStringLiteral(from)) return [];
    const next = checker.getSymbolAtLocation(from);
    if ((next && checker.tryGetMemberInModuleExports(name, next)) !== exported) return [];
    const files = (next?.getDeclarations() ?? []).filter(ts.isSourceFile);
    const packages = files.map((f) => packageNameOfFile(f.fileName)).filter((p) => p !== undefined);
    return [from.text, ...packages, ...starExporters(checker, from, name, seen)];
  });
}

/** The module and name of `import { name as x } from "module"`, and of an `export` like it. */
function writtenImport(
  decl: ts.Declaration
): { specifier: ts.StringLiteral; name: string } | undefined {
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
  return { specifier: moduleSpecifier, name };
}

/** Any export of typesugar's packages may be a macro, registered or not. */
function isTypesugarModule(module: string): boolean {
  const packageName = packageOfSpecifier(module);
  return packageName === "typesugar" || packageName.startsWith("@typesugar/");
}

/**
 * The macro that the package of `module` exports as `name`. Any entry point
 * counts: the package's root may pass on what a subpath declares. `typesugar`
 * passes on what `@typesugar/*` packages declare, and they register some of
 * their macros as its.
 */
function macroOf(module: string, name: string, kind: MacroKind): MacroDefinition | undefined {
  const packageName = packageOfSpecifier(module);
  const isPassedOn = (own: string) =>
    (own === "typesugar" || packageName === "typesugar") &&
    isTypesugarModule(own) &&
    isTypesugarModule(packageName);
  const macros = globalRegistry.getCandidates(name, kind).filter((m) => {
    if (m.module === undefined) return false;
    const own = packageOfSpecifier(m.module);
    return own === packageName || isPassedOn(own);
  });
  return (
    macros.find((m) => (m.exportName ?? m.name) === name) ??
    // `Shape` in `@derive(Shape)` may be the package's typeclass, whose macro is exported as
    // `ShapeDerive`.
    (kind === "derive" ? macros.find((m) => m.name === name) : undefined)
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
