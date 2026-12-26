/**
 * Keep the imports that macro-generated code references, in a JavaScript
 * emit through TypeScript (`typesugar build`, watch, ts-patch).
 *
 * TypeScript drops an import binding the ORIGINAL source uses only as a type
 * (import elision). It decides from the checker's view of the original
 * source, so a reference a macro generates does not count:
 *
 *     import { Point } from "geo-lib";   // Point: an interface + its derive companion
 *     const same = p1 === p2;            // → Point.Eq.equals(p1, p2)
 *
 * emitted `Point.Eq.equals(...)` without the import, a ReferenceError at run
 * time. The same went for an instance imported by name and used only through
 * `summon`/`implicit()` (`import { eqPoint } from "./instances"`), and for
 * the user's own call of a value a derive declares (`import { Point }` and
 * `Point(1, 2)`, the `@derive(Destructure)` constructor: the checker saw only
 * the interface, so it counted no value reference).
 *
 * This transformer runs after the macro transformer, in the JavaScript emit
 * only (never in a pass whose output is printed as TypeScript: it drops the
 * bindings TypeScript would drop). For an import declaration with a binding
 * that generated code references and TypeScript would elide, it rebuilds the
 * declaration with exactly the bindings TypeScript would keep plus those. A
 * rebuilt declaration is not elided again (TypeScript leaves declarations a
 * `before` transformer changed alone), so what it keeps is decided here, by
 * TypeScript's own emit resolver.
 *
 * The other way round too: a binding the source uses as a value that the
 * expansion no longer references at all (every use of an imported instance
 * was inlined) is dropped, and a declaration left with none is not emitted,
 * as TypeScript emits an import used only as a type.
 */

import * as ts from "typescript";
import { generatedValueNames, isDerivedValueSymbol } from "@typesugar/macros";

interface EmitResolverLike {
  isReferencedAliasDeclaration(node: ts.Node, checkChildren?: boolean): boolean;
  isValueAliasDeclaration(node: ts.Node): boolean;
  getJsxFactoryEntity?(location: ts.Node): ts.EntityName | undefined;
  getJsxFragmentFactoryEntity?(location: ts.Node): ts.EntityName | undefined;
}

/** The emit resolver of a `program.emit()` transformation context, if this is one. */
function emitResolverOf(context: ts.TransformationContext): EmitResolverLike | undefined {
  const get = (context as unknown as { getEmitResolver?: () => EmitResolverLike }).getEmitResolver;
  if (typeof get !== "function") return undefined;
  try {
    const resolver = get.call(context);
    return typeof resolver?.isReferencedAliasDeclaration === "function" ? resolver : undefined;
  } catch {
    // `ts.transform()` contexts have no resolver (and no elision to undo).
    return undefined;
  }
}

/**
 * Import-bound names the expanded code references as values: identifiers the
 * macros created (no parse-tree node of their own), and the user's own
 * identifiers that only became values through expansion (a call to the
 * constructor `Point(1, 2)` a `@derive(Destructure)` declares: the checker
 * saw only the interface, so it counted no value reference). Outside type
 * positions, and never a property name or a declaration's own name. A user
 * identifier counts only when it does not resolve to some other declaration
 * (a local that shadows the import).
 */
function expandedValueReferences(
  sourceFile: ts.SourceFile,
  importNames: ReadonlySet<string>,
  checker: ts.TypeChecker | undefined
): Set<string> {
  const names = new Set<string>();
  const aliases: ts.ImportEqualsDeclaration[] = [];
  const visit = (node: ts.Node, parent: ts.Node | undefined): void => {
    if (isTypePosition(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isImportEqualsDeclaration(node)) {
      aliases.push(node);
      return;
    }
    if (ts.isIdentifier(node)) {
      if (!importNames.has(node.text) || names.has(node.text)) return;
      if (parent && isNameNotReference(node, parent)) return;
      if (ts.getParseTreeNode(node) !== node || resolvesToImport(node, checker)) {
        names.add(node.text);
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, node));
  };
  for (const stmt of sourceFile.statements) visit(stmt, sourceFile);
  // `import Item = Shop.Item` needs `Shop` if `Item` is needed.
  for (const { name, moduleReference: from } of aliases.reverse()) {
    if (!names.has(name.text) || ts.isExternalModuleReference(from)) continue;
    let first = from;
    while (ts.isQualifiedName(first)) first = first.left;
    if (importNames.has(first.text)) names.add(first.text);
  }
  return names;
}

/**
 * Type positions: type nodes, and the type-only uses an
 * ExpressionWithTypeArguments has (a class's `implements`, an interface's
 * `extends`). A class's `extends Base` is a value.
 */
export function isTypePosition(node: ts.Node): boolean {
  if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return true;
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return true;
  return ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword;
}

/**
 * Does the user's identifier refer to the file's import of that name (or to
 * nothing the checker knows)? No symbol has to count: a user call of a
 * derived constructor (`Point(1, 2)` where the import is the interface) has
 * none, because the checker never saw the generated value. Names that are
 * never references are excluded before this, by `isNameNotReference`.
 */
function resolvesToImport(id: ts.Identifier, checker: ts.TypeChecker | undefined): boolean {
  if (!checker) return false;
  let symbol: ts.Symbol | undefined;
  try {
    symbol = checker.getSymbolAtLocation(id);
  } catch {
    return false;
  }
  if (!symbol) return true;
  return (symbol.declarations ?? []).some(
    (d) =>
      ts.isImportSpecifier(d) ||
      ts.isImportClause(d) ||
      ts.isNamespaceImport(d) ||
      ts.isImportEqualsDeclaration(d)
  );
}

export function isNameNotReference(id: ts.Identifier, parent: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(parent)) return parent.name === id;
  if (ts.isQualifiedName(parent)) return parent.right === id;
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isEnumMember(parent) ||
    ts.isPropertySignature(parent)
  ) {
    return parent.name === id;
  }
  if (ts.isBindingElement(parent)) return parent.name === id || parent.propertyName === id;
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isParameter(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isFunctionExpression(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isClassExpression(parent) ||
    ts.isModuleDeclaration(parent) ||
    ts.isEnumDeclaration(parent) ||
    ts.isJsxAttribute(parent)
  ) {
    return parent.name === id;
  }
  // `new.target`, `import.meta`.
  if (ts.isMetaProperty(parent)) return true;
  // `<table>` is an element of the page, not a variable.
  if (
    ts.isJsxOpeningElement(parent) ||
    ts.isJsxClosingElement(parent) ||
    ts.isJsxSelfClosingElement(parent)
  ) {
    return parent.tagName === id && /^[a-z]/.test(id.text);
  }
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) {
    return parent.label === id;
  }
  // `<svg xlink:title=...>`: both halves of a JSX namespaced name are text.
  if (ts.isJsxNamespacedName(parent)) return true;
  return false;
}

/**
 * The import-bound names (`importNames`) the expanded file still references
 * as values, wherever the reference came from: an identifier outside type
 * positions that is not a property or declaration name, and the local name
 * of an `export { mkP }`. By name, so a local that shadows an import keeps
 * the import too (conservative: it only ever keeps an import TypeScript
 * would have kept).
 */
function remainingValueReferences(
  sourceFile: ts.SourceFile,
  importNames: ReadonlySet<string>,
  includeTypes = false
): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node, parent: ts.Node | undefined): void => {
    if (!includeTypes && isTypePosition(node)) return;
    if (ts.isImportDeclaration(node)) return;
    if (ts.isExportDeclaration(node)) {
      if (!node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const s of node.exportClause.elements) {
          const local = s.propertyName ?? s.name;
          if (ts.isIdentifier(local) && importNames.has(local.text)) names.add(local.text);
        }
      }
      return;
    }
    if (ts.isIdentifier(node)) {
      if (importNames.has(node.text) && !(parent && isNameNotReference(node, parent))) {
        names.add(node.text);
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, node));
  };
  for (const stmt of sourceFile.statements) visit(stmt, sourceFile);
  return names;
}

/**
 * The names JSX in `sourceFile` still needs once it is lowered to calls:
 * the root of the JSX factory and of the fragment factory (a pragma's, an
 * option's, or `React`). No identifier in the tree says so. Empty without JSX,
 * and under the automatic runtime, which brings its own import.
 */
function jsxFactoryRoots(
  sourceFile: ts.SourceFile,
  written: ts.SourceFile,
  resolver: EmitResolverLike,
  options: ts.CompilerOptions
): string[] {
  const hasJsx = (node: ts.Node): boolean =>
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node) ||
    (ts.forEachChild(node, hasJsx) ?? false);
  if (!hasJsx(sourceFile)) return [];
  // Internal to TypeScript; it reads the file's pragmas as well as the options.
  const automatic = (
    ts as unknown as {
      getJSXImplicitImportBase?(o: ts.CompilerOptions, f: ts.SourceFile): string | undefined;
    }
  ).getJSXImplicitImportBase?.(options, written);
  if (automatic) return [];
  const root = (name: ts.EntityName): string =>
    ts.isIdentifier(name) ? name.text : root(name.left);
  const factory = resolver.getJsxFactoryEntity?.(written);
  const fragment = resolver.getJsxFragmentFactoryEntity?.(written);
  return [
    factory ? root(factory) : (options.reactNamespace ?? "React"),
    ...(fragment ? [root(fragment)] : []),
  ];
}

/**
 * An import declaration the macros rebuilt (`import { match, type D } from
 * "m"` with the macro `match` removed) is printed verbatim: TypeScript elides
 * only in its own parse-tree declarations, so the emitted JavaScript read
 * `import { type D } from "m"`, a syntax error, and kept a plain specifier
 * the code uses only as a type (`import { Show }` of an interface: no such
 * export at run time). In the JavaScript emit, do the elision TypeScript
 * would have done: drop a type-only declaration and type-only specifiers,
 * and — unless `verbatimModuleSyntax` keeps them — the bindings the emitted
 * code doesn't reference as values (any reference under
 * `emitDecoratorMetadata`). A declaration
 * left with no binding is dropped (its comments stay), or under
 * `verbatimModuleSyntax` kept as a side-effect import, as TypeScript emits
 * `import {} from "m"`. The macros keep the type-only parts in their output
 * because a pass printed as TypeScript (`typesugar expand`, the strict check
 * of the expansion, declaration emit) still needs those bindings.
 */
function withoutRebuiltTypeOnlySyntax(
  sourceFile: ts.SourceFile,
  factory: ts.NodeFactory,
  resolver: EmitResolverLike,
  options: ts.CompilerOptions
): ts.SourceFile {
  const rebuilt = sourceFile.statements.filter(
    (s): s is ts.ImportDeclaration =>
      ts.isImportDeclaration(s) && ts.getParseTreeNode(s) !== s && s.importClause !== undefined
  );
  if (rebuilt.length === 0) return sourceFile;
  const verbatim = !!options.verbatimModuleSyntax;
  const bound = new Set<string>();
  for (const stmt of rebuilt) {
    const clause = stmt.importClause!;
    if (clause.name) bound.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) bound.add(bindings.name.text);
    else if (bindings) for (const el of bindings.elements) bound.add(el.name.text);
  }
  // Under emitDecoratorMetadata a type annotation can be a run-time
  // reference, so any reference keeps a binding (TypeScript still drops an
  // unreferenced one).
  const values = verbatim
    ? undefined
    : remainingValueReferences(sourceFile, bound, !!options.emitDecoratorMetadata);
  if (values) {
    const written = ts.getParseTreeNode(sourceFile, ts.isSourceFile) ?? sourceFile;
    for (const name of jsxFactoryRoots(sourceFile, written, resolver, options)) values.add(name);
  }
  const used = (name: ts.Identifier) => !values || values.has(name.text);

  let changed = false;
  const statements = sourceFile.statements.map((stmt): ts.Statement => {
    if (!rebuilt.includes(stmt as ts.ImportDeclaration)) return stmt;
    const decl = stmt as ts.ImportDeclaration;
    const clause = decl.importClause!;
    if (clause.isTypeOnly) {
      changed = true;
      return factory.createNotEmittedStatement(decl);
    }
    const name = clause.name && used(clause.name) ? clause.name : undefined;
    const bindings = clause.namedBindings;
    let newBindings: ts.NamedImportBindings | undefined;
    if (bindings && ts.isNamespaceImport(bindings)) {
      newBindings = used(bindings.name) ? bindings : undefined;
    } else if (bindings) {
      const kept = bindings.elements.filter((el) => !el.isTypeOnly && used(el.name));
      newBindings =
        kept.length === bindings.elements.length
          ? bindings
          : kept.length > 0
            ? factory.updateNamedImports(bindings, kept)
            : undefined;
    }
    if (name === clause.name && newBindings === bindings) return decl;
    changed = true;
    if (!name && !newBindings) {
      return verbatim
        ? factory.createImportDeclaration(
            decl.modifiers,
            undefined,
            decl.moduleSpecifier,
            decl.attributes
          )
        : factory.createNotEmittedStatement(decl);
    }
    return factory.updateImportDeclaration(
      decl,
      decl.modifiers,
      factory.updateImportClause(clause, false, name, newBindings),
      decl.moduleSpecifier,
      decl.attributes
    );
  });
  return changed ? factory.updateSourceFile(sourceFile, statements) : sourceFile;
}

/** The names a file's non-type-only import declarations bind. */
function valueImportNames(sourceFile: ts.SourceFile): Set<string> {
  const importNames = new Set<string>();
  for (const stmt of sourceFile.statements) {
    if (ts.isImportEqualsDeclaration(stmt) && !stmt.isTypeOnly) importNames.add(stmt.name.text);
    const clause = ts.isImportDeclaration(stmt) ? stmt.importClause : undefined;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) importNames.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) importNames.add(bindings.name.text);
    else if (bindings) for (const el of bindings.elements) importNames.add(el.name.text);
  }
  return importNames;
}

/**
 * The import bindings of a macro-transformed file that its expansion
 * references as values where the source did not (see
 * `expandedValueReferences`): `chunk` in `chunk(users, 25)`, rewritten from
 * `users.chunk(25)`. TypeScript's unused-import diagnostics are decided on the
 * source as written, so these are the ones that are wrong
 * (unused-import-diagnostics.ts).
 */
export function macroReferencedImports(
  transformed: ts.SourceFile,
  checker: ts.TypeChecker | undefined
): Set<string> {
  const importNames = valueImportNames(transformed);
  return importNames.size === 0
    ? importNames
    : expandedValueReferences(transformed, importNames, checker);
}

/**
 * `namespace Shop { export interface Item { … } }`, whose `Item` a derive gave a
 * companion. TypeScript emits no namespace that holds only types in the source,
 * so one that got a value is made anew, which it does emit.
 */
function withDerivedNamespaces(sourceFile: ts.SourceFile, factory: ts.NodeFactory): ts.SourceFile {
  const visit = <S extends ts.Node>(stmt: S): S | ts.ModuleDeclaration => {
    const written = ts.isModuleDeclaration(stmt)
      ? ts.getParseTreeNode(stmt, ts.isModuleDeclaration)
      : undefined;
    // Unchanged, or made by a macro.
    if (!ts.isModuleDeclaration(stmt) || !written || written === stmt) return stmt;
    const { modifiers, name } = stmt;
    const body = visitBody(stmt.body);
    const isKept = !holdsOnlyTypes(written) || (body === stmt.body && !gotValue(body));
    if (isKept) return factory.updateModuleDeclaration(stmt, modifiers, name, body);
    const { Namespace, NestedNamespace } = ts.NodeFlags;
    const flags = stmt.flags & (Namespace | NestedNamespace);
    const made = factory.createModuleDeclaration(modifiers, name, body, flags);
    return ts.setCommentRange(ts.setSourceMapRange(made, stmt), stmt);
  };
  const visitBody = (body: ts.ModuleDeclaration["body"]): ts.ModuleDeclaration["body"] => {
    if (body && ts.isModuleBlock(body)) {
      return factory.updateModuleBlock(body, ts.visitNodes(body.statements, visit, ts.isStatement));
    }
    return body && ts.isModuleDeclaration(body) ? (visit(body) as ts.NamespaceDeclaration) : body;
  };
  const statements = ts.visitNodes(sourceFile.statements, visit, ts.isStatement);
  return factory.updateSourceFile(sourceFile, statements);
}

/** Such a namespace isn't in the output, and can have the name of a value beside it. */
export function holdsOnlyTypes(namespace: ts.ModuleDeclaration): boolean {
  // Asked of the source's node, as the emit does: it sets the parents in a rebuilt one.
  const node = ts.getParseTreeNode(namespace, ts.isModuleDeclaration);
  const { getModuleInstanceState } = ts as unknown as {
    getModuleInstanceState(node: ts.ModuleDeclaration): number;
  };
  return node !== undefined && getModuleInstanceState(node) === 0;
}

/** Does `body` have a statement that a macro made and that is emitted? */
function gotValue(body: ts.ModuleDeclaration["body"]): boolean {
  if (!body) return false;
  if (!ts.isModuleBlock(body)) return !ts.getParseTreeNode(body);
  return body.statements.some(
    (s) => !ts.getParseTreeNode(s) && !ts.isInterfaceDeclaration(s) && !ts.isTypeAliasDeclaration(s)
  );
}

export function keepMacroReferencedImports(
  program?: ts.Program
): ts.TransformerFactory<ts.SourceFile> {
  return (context) => (sourceFile) => {
    const resolver = emitResolverOf(context);
    if (!resolver) return sourceFile;
    sourceFile = withoutRebuiltTypeOnlySyntax(
      sourceFile,
      context.factory,
      resolver,
      context.getCompilerOptions()
    );
    sourceFile = withDerivedNamespaces(sourceFile, context.factory);
    // The file as written, when the macros changed it: only then can a
    // reference the source has be gone from the expansion.
    const written = ts.getParseTreeNode(sourceFile);
    const original =
      written !== sourceFile && written && ts.isSourceFile(written) ? written : undefined;

    // A file the macros left unchanged is still looked at: `Point(1, 2)` calls a constructor its
    // import's module declares only once expanded.
    const isVerbatim = context.getCompilerOptions().verbatimModuleSyntax ?? false;
    const checker = program?.getTypeChecker();
    const reExports = checker
      ? keepDerivedReExports(sourceFile.statements, context.factory, resolver, checker, isVerbatim)
      : undefined;
    if (reExports) sourceFile = context.factory.updateSourceFile(sourceFile, reExports.statements);
    // Nothing is elided under verbatimModuleSyntax.
    if (isVerbatim) return sourceFile;
    const importNames = valueImportNames(sourceFile);
    if (importNames.size === 0) return sourceFile;
    const generated = expandedValueReferences(sourceFile, importNames, checker);
    // `import { Vec } from "./vec"; export { Vec };`: the kept export clause
    // needs its import too.
    for (const name of reExports?.localNames ?? []) {
      if (importNames.has(name)) generated.add(name);
    }
    // The bindings the expansion no longer references. A binding TypeScript
    // keeps that the source references by name and the expansion doesn't, at
    // all, is dropped, as TypeScript drops one the source uses only as a
    // type: every use of an imported instance was inlined (`mkP.make(1)` →
    // `({ x: 1 })`, review 8), and keeping the import would load its module
    // for nothing. JSX that remains still needs its factory, which no
    // identifier names; under emitDecoratorMetadata a type annotation is a
    // run-time reference too, so nothing is dropped.
    // TypeScript's own decision stays the deciding one for the rest: it
    // keeps what it keeps, by its emit resolver.
    let gone: Set<string> | undefined;
    if (original && !context.getCompilerOptions().emitDecoratorMetadata) {
      const remaining = remainingValueReferences(sourceFile, importNames);
      const options = context.getCompilerOptions();
      for (const name of jsxFactoryRoots(sourceFile, original, resolver, options)) {
        remaining.add(name);
      }
      gone = new Set(
        [...remainingValueReferences(original, importNames)].filter((n) => !remaining.has(n))
      );
      if (gone.size === 0) gone = undefined;
    }
    if (generated.size === 0 && !gone) return sourceFile;

    const kept = (node: ts.Node): boolean => resolver.isReferencedAliasDeclaration(node);
    const factory = context.factory;
    let changed = false;
    const statements: ts.Statement[] = [];
    for (const stmt of sourceFile.statements) {
      const rebuilt = rebuildImport(stmt);
      if (rebuilt !== stmt) changed = true;
      if (rebuilt) statements.push(rebuilt);
    }
    return changed ? factory.updateSourceFile(sourceFile, statements) : sourceFile;

    function asExpression(name: ts.EntityName): ts.Expression {
      return ts.isIdentifier(name)
        ? name
        : factory.createPropertyAccessExpression(asExpression(name.left), name.right);
    }

    /** `stmt` as emitted: itself (TypeScript decides), rebuilt, or undefined (no binding left). */
    function rebuildImport(stmt: ts.Statement): ts.Statement | undefined {
      // Only declarations TypeScript will still elide: its own, unchanged ones.
      // A side-effect import (no clause) is never touched.
      if (ts.getParseTreeNode(stmt) !== stmt) return stmt;
      if (ts.isImportEqualsDeclaration(stmt)) {
        const { modifiers, name, moduleReference: from } = stmt;
        if (stmt.isTypeOnly || !generated.has(name.text) || kept(stmt)) return stmt;
        // `var Item = Shop.Item;`, as TypeScript writes it: it does so only for one that it keeps.
        const alias = ts.isExternalModuleReference(from)
          ? factory.createImportEqualsDeclaration(modifiers, false, name, from)
          : factory.createVariableStatement(modifiers, [
              factory.createVariableDeclaration(name, undefined, undefined, asExpression(from)),
            ]);
        return ts.setCommentRange(ts.setSourceMapRange(alias, stmt), stmt);
      }
      if (!ts.isImportDeclaration(stmt)) return stmt;
      const clause = stmt.importClause;
      if (!clause || clause.isTypeOnly) return stmt;
      const bindings = clause.namedBindings;

      const rescued = (name: ts.Identifier, node: ts.Node) =>
        generated.has(name.text) && !kept(node);
      const dead = (name: ts.Identifier, node: ts.Node) =>
        gone !== undefined && gone.has(name.text) && kept(node);
      const differs = (name: ts.Identifier, node: ts.Node) =>
        rescued(name, node) || dead(name, node);
      const needsRebuild =
        (clause.name !== undefined && differs(clause.name, clause)) ||
        (bindings !== undefined &&
          (ts.isNamespaceImport(bindings)
            ? differs(bindings.name, bindings)
            : bindings.elements.some((s) => !s.isTypeOnly && differs(s.name, s))));
      if (!needsRebuild) return stmt;

      const keep = (name: ts.Identifier, node: ts.Node) =>
        (kept(node) || generated.has(name.text)) && !dead(name, node);
      const defaultName = clause.name && keep(clause.name, clause) ? clause.name : undefined;
      let named: ts.NamedImportBindings | undefined;
      if (bindings && ts.isNamespaceImport(bindings)) {
        named = keep(bindings.name, bindings) ? bindings : undefined;
      } else if (bindings) {
        const elements = bindings.elements.filter((s) => !s.isTypeOnly && keep(s.name, s));
        named = elements.length > 0 ? factory.createNamedImports(elements) : undefined;
      }
      // Nothing left: emitted as TypeScript emits an import used only as a
      // type, not at all (a rebuilt declaration is never elided again).
      if (!defaultName && !named) return undefined;
      return factory.updateImportDeclaration(
        stmt,
        stmt.modifiers,
        factory.createImportClause(false, defaultName, named),
        stmt.moduleSpecifier,
        stmt.attributes
      );
    }
  };
}

/**
 * `export { Circle, Point } from "./shapes"`, `export { Vec }`: TypeScript
 * keeps a re-exported name only if it is a value in the source, and the
 * values a derive declares are not, until expansion: `@derive(Destructure)`'s
 * constructors and instances, and the companion `namespace Vec { export const
 * Eq = ... }` that makes an interface with `@derive(Eq)` a value. Keep:
 *
 * - a name the target module's derives declare (`generatedNames`: `Circle`
 *   exists nowhere in the source, so this is the derive's own list of names);
 * - a name that resolves, through any chain of re-exports and imports, to a
 *   type a derive makes a value: by identity, the symbol the checker resolves
 *   the specifier to ({@link isDerivedValueSymbol}).
 *
 * `localNames` are the local bindings a kept `export { Vec }` (no module
 * specifier) refers to, so their imports are kept too.
 */
/**
 * A re-export's check failed, so it is emitted as TypeScript decides alone:
 * a re-export of a value only `@derive` creates may be dropped. Said once,
 * visibly (CLAUDE.md: a degraded expansion leaves a trace).
 */
function warnReExport(
  stmt: ts.ExportDeclaration | ts.ExportAssignment,
  what: string,
  e: unknown
): void {
  console.warn(
    `[typesugar] emit: could not check ${what} in the re-export ` +
      `'${stmt.getText()}' (${stmt.getSourceFile().fileName}): ` +
      `${e instanceof Error ? e.message : String(e)}. It is emitted as TypeScript elides it, ` +
      `which may drop a value a derive creates.`
  );
}

/**
 * `export default Point`, and `export = Point`, for a type that a derive makes a value: the
 * statement to emit in its place, and the name in it that the file has to bind.
 */
function keepDerivedExport(
  stmt: ts.ExportAssignment,
  factory: ts.NodeFactory,
  checker: ts.TypeChecker
): { readonly statement: ts.Statement; readonly local: string } | undefined {
  const { expression: value } = stmt;
  // `Point`, or `Shop` of `Shop.Item`: only a name can mean a type here.
  let first = value;
  while (ts.isPropertyAccessExpression(first)) first = first.expression;
  if (!ts.isIdentifier(first)) return undefined;
  try {
    const symbol = checker.getSymbolAtLocation(value);
    if (!symbol || !isDerivedValueSymbol(checker, symbol)) return undefined;
  } catch (e) {
    warnReExport(stmt, `'${value.getText()}'`, e);
    return undefined;
  }
  // The companion can be further down in the file, where `export default Point` would read it too
  // early. An export specifier doesn't read it.
  const isLive = !stmt.isExportEquals && ts.isIdentifier(value);
  const kept = isLive
    ? factory.createExportDeclaration(
        undefined,
        false,
        factory.createNamedExports([factory.createExportSpecifier(false, first.text, "default")])
      )
    : factory.createExportAssignment(undefined, stmt.isExportEquals, value);
  return {
    statement: ts.setCommentRange(ts.setSourceMapRange(kept, stmt), stmt),
    local: first.text,
  };
}

function keepDerivedReExports(
  statements: readonly ts.Statement[],
  factory: ts.NodeFactory,
  resolver: EmitResolverLike,
  checker: ts.TypeChecker,
  isVerbatim: boolean
): { statements: ts.Statement[]; localNames: Set<string> } | undefined {
  let changed = false;
  const localNames = new Set<string>();
  const out = statements.map((stmt) => {
    if (ts.getParseTreeNode(stmt) !== stmt) return stmt;
    if (ts.isExportAssignment(stmt)) {
      const exported = keepDerivedExport(stmt, factory, checker);
      if (!exported) return stmt;
      changed = true;
      localNames.add(exported.local);
      return exported.statement;
    }
    if (isVerbatim) return stmt;
    if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly) return stmt;
    const clause = stmt.exportClause;
    if (!clause || !ts.isNamedExports(clause)) return stmt;
    let generatedNames: ReadonlySet<string> = new Set();
    if (stmt.moduleSpecifier) {
      try {
        const target = checker
          .getSymbolAtLocation(stmt.moduleSpecifier)
          ?.declarations?.find((d): d is ts.SourceFile => ts.isSourceFile(d));
        if (target && !target.isDeclarationFile) {
          generatedNames = generatedValueNames(checker, target, true);
        }
      } catch (e) {
        warnReExport(stmt, "its module's derived values", e);
        return stmt;
      }
    }
    const isDerived = (s: ts.ExportSpecifier): boolean => {
      const name = s.propertyName ?? s.name;
      if (ts.isIdentifier(name) && generatedNames.has(name.text)) return true;
      try {
        const symbol = checker.getExportSpecifierLocalTargetSymbol(s);
        return symbol !== undefined && isDerivedValueSymbol(checker, symbol);
      } catch (e) {
        warnReExport(stmt, `'${name.text}'`, e);
        return false;
      }
    };
    const kept = (s: ts.ExportSpecifier) => resolver.isValueAliasDeclaration(s);
    const rescued = clause.elements.filter((s) => !s.isTypeOnly && !kept(s) && isDerived(s));
    if (rescued.length === 0) return stmt;
    if (!stmt.moduleSpecifier) {
      for (const s of rescued) {
        const local = s.propertyName ?? s.name;
        if (ts.isIdentifier(local)) localNames.add(local.text);
      }
    }
    changed = true;
    return factory.updateExportDeclaration(
      stmt,
      stmt.modifiers,
      false,
      factory.createNamedExports(
        clause.elements.filter((s) => !s.isTypeOnly && (kept(s) || rescued.includes(s)))
      ),
      stmt.moduleSpecifier,
      stmt.attributes
    );
  });
  return changed ? { statements: out, localNames } : undefined;
}
