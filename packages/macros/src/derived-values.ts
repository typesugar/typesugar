/**
 * The values that a derive makes, asked of the source, which doesn't have them yet.
 *
 * `@derive(Eq)` on `Point` makes a companion, `namespace Point { export const Eq = ... }`, for
 * `Point.Eq.equals(a, b)`, and `@derive(Destructure)` a constructor, for `Point(1, 2)`. As written
 * there is neither, so the emit has to know that an import of `Point` is one of a value, the check
 * which code TypeScript can't judge, and the diagnostic rules which of its errors go away.
 *
 * All of it is derived from declarations (CLAUDE.md, "Resolving things a macro just generated"): the
 * symbols that the checker gives, and the `@derive` decorators or JSDoc tags on their declarations. A
 * derive says itself which names it declares (`generatedNames`).
 */

import * as ts from "typescript";
import {
  deriveMacroAt,
  deriveNamesOf,
  forEachDescendant,
  getOrCreateWeak,
  hasModifier,
  isInDeclaration,
  isInstantiatedModule,
  isWriteTarget,
  namespaceStatements,
  symbolReadBy,
  type TypeclassRef,
} from "@typesugar/core";
import { hasGenericDerivation } from "./auto-derive.js";
import { reportCheckerFailure } from "./checker-failure.js";
import { isDeriveExpanded } from "./derive-opt-out.js";
import {
  derivedTypeclassesOf,
  isTypeDeclaration,
  type TypeDeclaration,
} from "./instance-scanner.js";

/**
 * The typeclasses a declaration's `@derive(...)` derives, by identity
 * ({@link derivedTypeclassesOf}); a checker failure is reported under the
 * audit flag and that name left out.
 */
export function derivedTypeclassesAt(
  checker: ts.TypeChecker,
  decl: ts.Node,
  program: ts.Program | undefined
): Array<{ name: string; typeclass: TypeclassRef }> {
  return derivedTypeclassesOf(checker, decl, program, (_name, e) =>
    reportCheckerFailure("DeriveAnnotation", e)
  );
}

/**
 * Does the code in `node`, of `program`, name a value that a derive still has to make, or a class,
 * namespace or module that lacks one? TypeScript has no type for it or for what is made of it:
 * `Point.Eq`, `{ ...Shop }.Item`, `[1].map(Point)[0].x`. It can't judge that code before it is expanded.
 *
 * What only names a type (`p: Point`), or imports or exports one, isn't such code, nor is the use of a
 * class or namespace for what it has as written: `new Box()`, or `Shop.open()`. The import of a
 * constructor that a derive makes is, and so is a type whose derive makes a value where there is one,
 * `const Point = 1`.
 */
export function usesDerivedValue(program: ts.Program, node: ts.Node): boolean {
  const names = getOrCreateWeak(derivedNames, program, () => namesOfDerivedValues(program));
  const file = node.getSourceFile();
  if (names.size === 0 || (node === file && !mayName(file, names))) return false;
  const checker = program.getTypeChecker();
  let isFound = false;
  const known = new Map<ts.Symbol | undefined, boolean>([[undefined, false]]);
  const isLacking = (symbol: ts.Symbol | undefined): boolean => {
    let answer = known.get(symbol);
    if (answer === undefined) known.set(symbol, (answer = lacksDerivedValue(checker, symbol!)));
    return answer;
  };
  const isUse = (name: ts.Identifier, symbol: ts.Symbol | undefined): boolean =>
    isLacking(symbol) && !isUsedAsWritten(checker, name, symbol!);
  const isUseOfName = (n: ts.Identifier): boolean => {
    if (isTypeDeclaration(n.parent) && n.parent.name === n) {
      return isMadeBesideOther(checker, n.parent);
    }
    if (ts.isModuleDeclaration(n.parent)) return false;
    if (isOfType(n) || isWriteTarget(n)) {
      // Only the constructor of a variant, `Circle`, which isn't declared. Not by its symbol: to ask
      // for that of the `y` in `y = 1` would mark `y` as used.
      const { Type, Value, Namespace } = ts.SymbolFlags;
      const isDeclared = checker.resolveName(n.text, n, Type | Value | Namespace, false);
      return !isDeclared && isDerivedInScope(checker, n);
    }
    const symbol = symbolReadBy(checker, n);
    // What is only a type isn't the symbol of its name where that is read as a value.
    const { Type, Namespace } = ts.SymbolFlags;
    return (
      isUse(n, symbol) ||
      isUse(n, checker.resolveName(n.text, n, Type | Namespace, true)) ||
      (!symbol && isDerivedInScope(checker, n))
    );
  };
  forEachDescendant(node, (n) => {
    if (isFound) return false;
    switch (n.kind) {
      case ts.SyntaxKind.ImportDeclaration:
      case ts.SyntaxKind.ExportDeclaration:
        isFound = namesWhatIsMissing(checker, n as ImportOrExport, names);
        return false;
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        // `import("./shapes.js")`, and `typeof import("./shapes.js")`
        if (isOfType(n)) return;
        isFound = isLacking(checker.getSymbolAtLocation(n));
        return;
      case ts.SyntaxKind.ThisKeyword:
      case ts.SyntaxKind.MetaProperty:
        isFound = isClassThatLacks(checker, n);
        return;
      case ts.SyntaxKind.Identifier: {
        const name = n as ts.Identifier;
        // `typeof this.Eq` has an identifier.
        if (name.text === "this") isFound = isClassThatLacks(checker, n);
        else if (names.has(name.text)) isFound = isUseOfName(name);
      }
    }
  });
  return isFound;
}

type ImportOrExport = ts.ImportDeclaration | ts.ExportDeclaration;

/** Does `statement` import, or export again, one of `names` that nothing declares: a constructor? */
function namesWhatIsMissing(
  checker: ts.TypeChecker,
  statement: ImportOrExport,
  names: ReadonlySet<string>
): boolean {
  const clause = ts.isImportDeclaration(statement)
    ? statement.importClause?.namedBindings
    : statement.exportClause;
  if (!clause || ts.isNamespaceImport(clause) || ts.isNamespaceExport(clause)) return false;
  return clause.elements.some(({ name, propertyName = name }: ts.ImportOrExportSpecifier) => {
    if (!names.has(propertyName.text)) return false;
    const symbol = checker.getSymbolAtLocation(name);
    return !symbol || !targetOf(checker, symbol).declarations;
  });
}

/**
 * Can code in `file` name one of `names`, or a module: `import("./shapes.js")`? A type that derives
 * has its own name there, so `this` in a class that does needs no more.
 */
function mayName(file: ts.SourceFile, names: ReadonlySet<string>): boolean {
  // What the parser and the program collected
  const { identifiers, imports } = file as {
    identifiers?: ReadonlyMap<string, string>;
    imports?: readonly ts.StringLiteralLike[];
  };
  if (!identifiers || !imports) return true;
  const isOfStatement = ({ parent }: ts.Node): boolean =>
    ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent);
  if (!imports.every(isOfStatement)) return true;
  for (const name of names) if (identifiers.has(name)) return true;
  return false;
}

/**
 * Is `node` a class whose derives make a member, without its name, and not there for what it has as
 * written: the `this` of a static member, or a `new.target`?
 */
function isClassThatLacks(checker: ts.TypeChecker, node: ts.Node): boolean {
  const cls = classItselfAt(node);
  if (!cls || !ts.isClassDeclaration(cls) || isReadForWhatItHas(checker, node)) return false;
  return companionMembersOf(checker, cls).length > 0;
}

/** The class that `node`, a `this` or a `new.target`, is: not the `this` of what isn't static. */
function classItselfAt(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  const isTarget = ts.isMetaProperty(node);
  if (isTarget && node.keywordToken !== ts.SyntaxKind.NewKeyword) return undefined;
  const member = ts.findAncestor(node, ts.isClassElement);
  if (!member || !ts.isClassLike(member.parent)) return undefined;
  const isStatic =
    ts.isClassStaticBlockDeclaration(member) || hasModifier(member, ts.SyntaxKind.StaticKeyword);
  return isTarget || isStatic ? member.parent : undefined;
}

/**
 * Is there another value where a derive on `decl` puts its companion: `const Point = 1`, or an
 * import, beside `interface Point`, or the `static Eq` of a class that derives `Eq`? (One beside a
 * constructor, `const destructurePoint = 1`, is an error of the derive itself, which makes nothing.)
 */
function isMadeBesideOther(checker: ts.TypeChecker, decl: TypeDeclaration): boolean {
  if (!decl.name) return false;
  const members = companionMembersOf(checker, decl);
  if (members.length === 0) return false;
  const own = checker.getSymbolAtLocation(decl.name)?.exports;
  if (members.some((m) => own?.has(ts.escapeLeadingUnderscores(m)))) return true;
  const other = checker.resolveName(decl.name.text, decl, ts.SymbolFlags.Value, true);
  if (!other) return false;
  const exportOf = (d: ts.Declaration): ts.ModifierFlags =>
    ts.getCombinedModifierFlags(d) & ts.ModifierFlags.ExportDefault;
  // `namespace Point` can't be merged with the companion of an `export interface Point`.
  const canBeAddedTo = (d: ts.Declaration): boolean =>
    d === decl ||
    ts.isInterfaceDeclaration(d) ||
    (ts.isModuleDeclaration(d) && exportOf(d) === exportOf(decl));
  return !other.declarations?.every(canBeAddedTo);
}

/**
 * Is `symbol` a class or namespace that `name` only uses for what it has as written: `new Box()`,
 * `box instanceof Box`, `Box.zero`?
 *
 * For cost only: the check with the derived code is right for such code too, and takes up to a
 * quarter longer. So a use that is wrongly taken for one of these is an error that isn't reported.
 */
function isUsedAsWritten(checker: ts.TypeChecker, name: ts.Identifier, symbol: ts.Symbol): boolean {
  if (!isValue(targetOf(checker, symbol))) return false;
  const isMember = ts.isPropertyAccessExpression(name.parent) && name.parent.name === name;
  return isReadForWhatItHas(checker, isMember ? name.parent : name);
}

/** Is `value`, a class or namespace, there to be made, tested for, or read a member of that it has? */
function isReadForWhatItHas(checker: ts.TypeChecker, value: ts.Node): boolean {
  const { parent } = value;
  if (ts.isNewExpression(parent)) return parent.expression === value;
  if (ts.isBinaryExpression(parent)) {
    return parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && parent.right === value;
  }
  // What lacks one itself, as the `Item` of `Shop.Item`, is looked at for its own name.
  if (!ts.isPropertyAccessExpression(parent)) return false;
  return (
    checker.getSymbolAtLocation(parent.name) !== undefined && !isInheritedInstead(checker, parent)
  );
}

/** Is `access` the `Dog.Clone` that `Dog` inherits as written, where it derives one of its own? */
function isInheritedInstead(
  checker: ts.TypeChecker,
  { expression, name: { text } }: ts.PropertyAccessExpression
): boolean {
  const cls = checker.getTypeAtLocation(expression).symbol as ts.Symbol | undefined;
  if (!cls || !(cls.flags & ts.SymbolFlags.Class)) return false;
  if (cls.exports?.has(ts.escapeLeadingUnderscores(text))) return false;
  return !!cls.declarations?.some(
    (d) => ts.isClassDeclaration(d) && companionMembersOf(checker, d).includes(text)
  );
}

/** Is `name` read in a type, and not as a value: `p: Shop.Item`, but not `typeof Shop`? */
function isOfType(name: ts.Node): boolean {
  while (ts.isQualifiedName(name.parent)) name = name.parent;
  const { parent } = name;
  if (ts.isLiteralTypeNode(parent))
    return !ts.isImportTypeNode(parent.parent) || !parent.parent.isTypeOf;
  return ts.isPartOfTypeNode(name);
}

const derivedNames = new WeakMap<ts.Program, ReadonlySet<string>>();

/**
 * The names of what {@link usesDerivedValue} looks for in the code of `program`: of the types that
 * derive, of what is made beside them, of the namespaces around them, and of the imports and exports
 * of any of these. Empty if nothing derives.
 */
function namesOfDerivedValues(program: ts.Program): ReadonlySet<string> {
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((file) => !file.isDeclarationFile);
  const names = new Set<string>();
  for (const file of files) {
    // `@derive`, or the older `@deriving`
    if (!file.text.includes("deriv")) continue;
    forEachDescendant(file, (node) => {
      if (!isTypeDeclaration(node) || deriveNamesOf(checker, node).length === 0) return;
      if (node.name) names.add(node.name.text);
      for (const name of namesGeneratedBy(checker, node)) names.add(name);
      for (let around = node.parent; around; around = around.parent) {
        if (ts.isModuleDeclaration(around)) names.add(around.name.text);
      }
    });
  }
  if (names.size === 0) return names;

  names.add(ts.InternalSymbolName.Default);
  const known = new Map<ts.Symbol, boolean>();
  const isLacking = (symbol: ts.Symbol): boolean => {
    const target = targetOf(checker, symbol);
    let answer = known.get(target);
    if (answer === undefined) known.set(target, (answer = lacksDerivedValue(checker, target)));
    return answer;
  };
  for (const name of files.flatMap(aliasNamesIn)) {
    if (names.has(name.text)) continue;
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol && isLacking(symbol)) names.add(name.text);
  }
  return names;
}

/** The names that `file` gives to what it imports or exports again. (`import V = Shop.Vec` is a use.) */
function aliasNamesIn(file: ts.SourceFile): ts.Identifier[] {
  const names: Array<ts.ModuleExportName | undefined> = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      const { name, namedBindings } = statement.importClause ?? {};
      names.push(name);
      if (namedBindings && ts.isNamespaceImport(namedBindings)) names.push(namedBindings.name);
      else names.push(...(namedBindings?.elements ?? []).map((element) => element.name));
    } else if (ts.isExportDeclaration(statement)) {
      const { exportClause } = statement;
      if (exportClause && ts.isNamespaceExport(exportClause)) names.push(exportClause.name);
      else names.push(...(exportClause?.elements ?? []).map((element) => element.name));
    }
  }
  return names.filter((name): name is ts.Identifier => !!name && ts.isIdentifier(name));
}

/**
 * Does a derive still have to make a value of `symbol`, in it or in what it exports: the constructor
 * of a type, the `Eq` of a type or a class, or `Circle` and `Item` in a namespace or module?
 */
function lacksDerivedValue(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  seen = new Set<ts.Symbol>()
): boolean {
  symbol = targetOf(checker, symbol);
  if (seen.has(symbol)) return false;
  seen.add(symbol);
  const isLacking = symbol.declarations?.some((d) => {
    if (isTypeDeclaration(d)) return isNameOfDerivedValue(checker, d);
    // A namespace of types is no value, unless a derive makes one in it.
    return generatesValue(checker, [d], undefined, isValue(symbol));
  });
  if (isLacking) return true;
  if (!(symbol.flags & ts.SymbolFlags.Module)) return false;
  return [...checker.getExportsOfModule(symbol), ...allExportedBy(checker, symbol)].some((s) =>
    lacksDerivedValue(checker, s, seen)
  );
}

/** What `symbol` is, or what it stands for if it is an import or `export { Vec }`. */
function targetOf(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The modules that `module` has an `export * from "…"` of, also an `export type *` if asked. */
function allExportedBy(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  withTypeOnly = true
): ts.Symbol[] {
  const all = module.exports?.get(ts.InternalSymbolName.ExportStar)?.declarations ?? [];
  return all.filter(ts.isExportDeclaration).flatMap(({ moduleSpecifier, isTypeOnly }) => {
    if (!moduleSpecifier || (isTypeOnly && !withTypeOnly)) return [];
    return checker.getSymbolAtLocation(moduleSpecifier) ?? [];
  });
}

/** Does a derive make a value `name` that `module` exports, also through an `export *`? */
export function exportsGeneratedValue(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  name: string,
  seen = new Set<ts.Symbol>()
): boolean {
  if (seen.has(module)) return false;
  seen.add(module);
  return (
    generatesValue(checker, module.declarations ?? [], name) ||
    allExportedBy(checker, module).some((m) => exportsGeneratedValue(checker, m, name, seen))
  );
}

/** Does a derive on a type in scope at `id` declare a value of its name? */
function isDerivedInScope(checker: ts.TypeChecker, id: ts.Identifier): boolean {
  for (let scope: ts.Node = id; scope; scope = scope.parent) {
    if (generatesValue(checker, [scope], id.text, false)) return true;
    if (!ts.isModuleDeclaration(scope)) continue;
    // What the other blocks of the namespace export is in scope too.
    const blocks = checker.getSymbolAtLocation(scope.name)?.declarations ?? [];
    if (generatesValue(checker, blocks, id.text)) return true;
  }
  return false;
}

/** The value names the derives on `decl` declare (each derive's `generatedNames`). */
function namesGeneratedBy(checker: ts.TypeChecker, decl: TypeDeclaration): string[] {
  if (!isDeriveExpanded(decl)) return [];
  const names: string[] = [];
  for (const derive of deriveNamesOf(checker, decl)) {
    const macro = deriveMacroAt(checker, derive, decl);
    if (macro?.generatedNames) names.push(...macro.generatedNames(checker, decl));
  }
  return names;
}

/**
 * The members of the companion that the derives on `decl` make: the `Eq` of `namespace Vec { export
 * const Eq = ... }`, for each typeclass with a GenericDerivation and no derive macro of the same name
 * (the order expandDeriveDecorator tries them in, as the instance scanner decides). Which typeclasses
 * is read from the annotation (syntax), as everywhere before expansion.
 */
function companionMembersOf(checker: ts.TypeChecker, decl: TypeDeclaration): string[] {
  if (!isDeriveExpanded(decl)) return [];
  return derivedTypeclassesAt(checker, decl, undefined)
    .filter((d) => hasGenericDerivation(d.typeclass) && !deriveMacroAt(checker, d.name, decl))
    .map((d) => d.name);
}

/**
 * Does a derive on `decl` make the type's own name a value? Either it has a companion, or a derive
 * macro declares a value of that name (`@derive(Destructure)`'s constructor `Point`).
 */
function ownNameIsDerivedValue(checker: ts.TypeChecker, decl: TypeDeclaration): boolean {
  if (companionMembersOf(checker, decl).length > 0) return true;
  return !!decl.name && namesGeneratedBy(checker, decl).includes(decl.name.text);
}

/**
 * Does a derive make the name of `decl` a value: one of its own, or the one of a union beside it?
 * `@derive(Destructure)` on `type Shape = Circle | Dot` makes the constructor of `interface Circle`.
 */
function isNameOfDerivedValue(checker: ts.TypeChecker, decl: TypeDeclaration): boolean {
  if (ownNameIsDerivedValue(checker, decl)) return true;
  const scope = ts.isModuleBlock(decl.parent) ? decl.parent.parent : decl.parent;
  return !!decl.name && generatesValue(checker, [scope], decl.name.text, false);
}

/**
 * Is `symbol` (an import or export alias is followed to its target) a type
 * that only its derives make a value, so that importing or re-exporting it as
 * a value is right? Decided by identity: the declarations of the symbol the
 * checker resolves, never a name. A symbol that is a value already (a class, or
 * a type of a `.d.ts`, which declares the companion) needs nothing. Nor is it one
 * through an `import type` or `export type`. A namespace that holds only types is
 * one if a derive makes a value in it. `inOrder`: as the JavaScript has it, where an
 * alias that is above what it reads isn't one ({@link isAboveTarget}).
 */
export function isDerivedValueSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  inOrder = true,
  seen = new Set<ts.Symbol>()
): boolean {
  const target = valueTargetOf(checker, symbol, inOrder);
  if (!target || isValue(target) || seen.has(target)) return false;
  seen.add(target);
  const { declarations = [] } = target;
  return (
    declarations.some((d) => isTypeDeclaration(d) && isNameOfDerivedValue(checker, d)) ||
    generatesValue(checker, declarations) ||
    (declarations.some(ts.isModuleDeclaration) &&
      checker
        .getExportsOfModule(target)
        .some((exported) => isDerivedValueSymbol(checker, exported, inOrder, seen)))
  );
}

/** Do the derives in one of `scopes`, a namespace or file, declare a value for the others (of that name)? */
function generatesValue(
  checker: ts.TypeChecker,
  scopes: readonly ts.Node[],
  name?: string,
  exportedOnly = true
): boolean {
  return scopes.some((scope) => {
    if (!ts.isSourceFile(scope) && !ts.isModuleDeclaration(scope)) return false;
    const names = generatedValueNames(checker, scope, exportedOnly);
    return name === undefined ? names.size > 0 : names.has(name);
  });
}

/** Is `symbol` a value in the JavaScript as TypeScript writes it? Not a namespace with only `const enum`s. */
function isValue({ flags, declarations = [] }: ts.Symbol): boolean {
  const { Value, ValueModule } = ts.SymbolFlags;
  if (flags & Value & ~ValueModule) return true;
  return (
    !!(flags & ValueModule) &&
    declarations.some((d) => !ts.isModuleDeclaration(d) || isInstantiatedModule(d, false))
  );
}

/** What `symbol` is an alias for, if a value could come through every import and export between. */
function valueTargetOf(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  /** Not through an alias that reads it too early ({@link isAboveTarget}), as the JavaScript has it. */
  inOrder: boolean
): ts.Symbol | undefined {
  const seen = new Set<ts.Symbol>();
  let target: ts.Symbol | undefined = symbol;
  while (target && target.flags & ts.SymbolFlags.Alias) {
    if (seen.has(target) || isTypeOnlyAlias(checker, target)) return undefined;
    seen.add(target);
    const alias = target.declarations?.find(ts.isImportEqualsDeclaration);
    target = checker.getImmediateAliasedSymbol(target);
    if (inOrder && alias && target && isAboveTarget(alias, target)) return undefined;
  }
  return target;
}

/**
 * Is `alias`, `import Item = Shop.Item` in a namespace, above all that declares `Shop.Item`? There
 * is no value yet where it reads it, so an `export import Item = Shop.Item` that is there for the type
 * isn't written: it would throw. TypeScript says nothing of that, so `check` doesn't either. One of the
 * file itself is moved below it (companion-exports.ts).
 */
function isAboveTarget(
  alias: ts.ImportEqualsDeclaration,
  { declarations = [] }: ts.Symbol
): boolean {
  if (ts.isSourceFile(alias.parent)) return false;
  const file = alias.getSourceFile();
  return declarations.every((d) => d.getSourceFile() === file && d.pos > alias.pos);
}

/** `import type`, `export type { … }`, or what is read from one or comes through an `export type *`. */
function isTypeOnlyAlias(checker: ts.TypeChecker, alias: ts.Symbol): boolean {
  return !!alias.declarations?.some((d) => {
    if (ts.isTypeOnlyImportOrExportDeclaration(d)) return true;
    if (ts.isImportEqualsDeclaration(d)) {
      let from = d.moduleReference;
      while (ts.isQualifiedName(from)) {
        from = from.left;
        const symbol = checker.getSymbolAtLocation(from);
        if (symbol && !valueTargetOf(checker, symbol, false)) return true;
      }
      return false;
    }
    if (!ts.isImportSpecifier(d) && !ts.isExportSpecifier(d)) return false;
    const { moduleSpecifier } = ts.isImportSpecifier(d) ? d.parent.parent.parent : d.parent.parent;
    const module = moduleSpecifier && checker.getSymbolAtLocation(moduleSpecifier);
    return !!module && isOnlyTypeOf(checker, module, (d.propertyName ?? d.name).text);
  });
}

/** Does `module` export `name` through nothing but an `export type * from "…"`? */
function isOnlyTypeOf(checker: ts.TypeChecker, module: ts.Symbol, name: string): boolean {
  const exports = (m: ts.Symbol) => checker.getExportsOfModule(m).some((s) => s.name === name);
  const seen = new Set<ts.Symbol>();
  const isExportedValue = (from: ts.Symbol): boolean => {
    if (seen.has(from) || !exports(from)) return false;
    seen.add(from);
    if (from.exports?.has(ts.escapeLeadingUnderscores(name))) return true;
    return allExportedBy(checker, from, false).some(isExportedValue);
  };
  return exports(module) && !isExportedValue(module);
}

/** {@link isDerivedValueSymbol} for what a name means: `Point`, or `Shop.Item`. */
export function isDerivedValueName(
  checker: ts.TypeChecker,
  name: ts.Node,
  inOrder = true
): boolean {
  const symbol = checker.getSymbolAtLocation(name);
  return !!symbol && isDerivedValueSymbol(checker, symbol, inOrder);
}

/** {@link isDerivedValueSymbol} for what `export { Point }` exports, also from another module. */
export function isDerivedValueExport(
  checker: ts.TypeChecker,
  specifier: ts.ExportSpecifier,
  inOrder = true
): boolean {
  // The target of `export { Point } from "./x.js"` doesn't say that `x.ts` has an `export type *`.
  const exported = checker.getSymbolAtLocation(specifier.name);
  if (exported && isTypeOnlyAlias(checker, exported)) return false;
  const symbol = checker.getExportSpecifierLocalTargetSymbol(specifier);
  return symbol !== undefined && isDerivedValueSymbol(checker, symbol, inOrder);
}

/**
 * Every value name the derives in a file or a namespace declare for it (only
 * exported ones if asked), from each derive's `generatedNames`, plus the name
 * of each type a derive gives a companion. For checks and emit steps that see
 * the source before those values exist.
 */
function generatedValueNames(
  checker: ts.TypeChecker,
  scope: ts.SourceFile | ts.ModuleDeclaration,
  exportedOnly: boolean
): Set<string> {
  const names = new Set<string>();
  if (isInDeclaration(scope)) return names;
  for (const stmt of ts.isSourceFile(scope) ? scope.statements : namespaceStatements(scope)) {
    if (!isTypeDeclaration(stmt)) continue;
    if (exportedOnly && !hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) continue;
    for (const name of namesGeneratedBy(checker, stmt)) names.add(name);
    // `export default interface Point` exports it as the default only.
    if (exportedOnly && hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)) continue;
    if (stmt.name && ownNameIsDerivedValue(checker, stmt)) names.add(stmt.name.text);
  }
  return names;
}
