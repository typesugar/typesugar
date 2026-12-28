/**
 * What a decorator's name means in its file, and a name in a `@derive`: decided
 * by the file's imports, resolved through the checker, never by the name alone.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "./ast-utils.js";
import { filesOfImport, importSteps } from "./import-steps.js";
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
    return macroAmong(importSteps(checker, id.getSourceFile(), symbol));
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
 * The macro that `T.derive` names, with a namespace `T`, or `config.when`, with an import of the object
 * `config`. The second is registered as `config.when`.
 */
function memberMacro(
  checker: ts.TypeChecker,
  { expression: object, name: { text: member } }: MacroCallee & ts.PropertyAccessExpression
): DecoratorMacro | undefined {
  const binding = isSyntheticNode(object) ? undefined : checker.getSymbolAtLocation(object);
  if (!binding) return undefined;
  const file = object.getSourceFile();
  const namespace = namespaceOf(checker, binding, object);
  if (binding.flags & ts.SymbolFlags.Alias) {
    // The module of an `import * as T` may not resolve.
    const isNamespace = namespace || binding.getDeclarations()?.some(ts.isNamespaceImport);
    const macro = isNamespace
      ? macroAmong(importSteps(checker, file, binding, member), () => member)
      : macroAmong(importSteps(checker, file, binding), (exported) => `${exported}.${member}`);
    if (macro) return macro;
  }
  const exported = namespace && checker.tryGetMemberInModuleExports(member, namespace);
  return exported && macroAmong(importSteps(checker, file, exported));
}

/** The module that `symbol`, used at `at`, is a namespace of: an import, or a value (`const N = T`). */
function namespaceOf(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  at: ts.Node
): ts.Symbol | undefined {
  const isAlias = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  const meant = isAlias ? checker.getAliasedSymbol(symbol) : symbol;
  const isVariable = (meant.flags & ts.SymbolFlags.Variable) !== 0;
  const module = isVariable ? checker.getTypeOfSymbolAtLocation(meant, at).symbol : meant;
  return module && module.flags & ts.SymbolFlags.ValueModule ? module : undefined;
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
  steps: Iterable<{ readonly name: string; readonly modules: readonly string[] }>,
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

/** Does the package `module` have a derive macro `name`? */
export function hasDeriveMacro(module: string, name: string): boolean {
  return macroOf(module, name, "derive") !== undefined;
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
  const find = (module: string, exported: string): DeriveMacro | undefined =>
    macroOf(module, exported + suffix, "derive") as DeriveMacro | undefined;
  const meaning = ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias;
  const symbol = isSyntheticNode(declaration)
    ? undefined
    : // From outside the declaration: its type parameters aren't in scope at its tags.
      checker.resolveName(name, declaration.parent, meaning, /* excludeGlobals */ true);
  const file = declaration.getSourceFile();
  let macro: DeriveMacro | undefined;
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    for (const step of importSteps(checker, file, symbol)) {
      for (const module of step.modules) macro ??= find(module, step.name);
    }
    macro &&= globalRegistry.copyFor(macro, filesOfImport(checker, file, symbol));
  } else if (symbol?.getDeclarations()?.some((d) => !isAmbient(d))) {
    // A file of the macro's own package may declare what the macro is named for.
    const packageName = packageNameOfFile(file.fileName);
    macro = packageName === undefined ? undefined : find(packageName, name);
    macro &&= globalRegistry.copyFor(macro, [file.fileName]);
  } else {
    macro = byName(name + suffix) as DeriveMacro | undefined;
  }
  return macro;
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
