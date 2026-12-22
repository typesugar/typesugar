/**
 * Fixes for a missing or in-place-derived typeclass instance: `@derive` on a
 * type of the project or an import of an instance a package ships (TS9001,
 * TS9106, TS9107), and a declared `derived<...>()` const
 * in place of an instance `summon`/`implicit()` derived where it was used
 * (TS9009). A fix is offered only where the result is known to work; anything
 * else keeps the diagnostic's prose help.
 *
 * Imports nothing that imports `typeclass.ts` (no cycle). What a name means is
 * read from declarations through the checker; nothing here looks for something
 * a macro generated.
 */

import * as ts from "typescript";
import {
  addDeriveEdit,
  importEdit,
  indentAt,
  isSyntheticNode,
  newLineOf,
  printFixNode,
  replaceNodeEdit,
  resolveModuleFileName,
  sameTypeclassRef,
  startWithAttachedComments,
  topLevelNames,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
  type TypeclassRef,
} from "@typesugar/core";
import { suggestedInstanceName } from "./derived-in-place.js";
import { findShippedInstance } from "./instance-resolver.js";
import { resolveTypeclassNameAt } from "./typeclass-identity.js";

type DerivableDeclaration = ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration;

/** The declaration of `type`, when the project owns it and `@derive` can go on it. */
function ownedDeclaration(ctx: MacroContext, type: ts.Type): DerivableDeclaration | undefined {
  // The type's own declaration first; an alias only for an anonymous type.
  for (const sym of [type.symbol, type.aliasSymbol]) {
    const decls = (sym?.declarations ?? []).filter(
      (d): d is DerivableDeclaration =>
        ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d)
    );
    // A merged declaration has no one place for the tag.
    if (decls.length !== 1 || sym!.declarations!.length !== 1) continue;
    const decl = decls[0];
    const sf = decl.getSourceFile();
    if (
      decl.name &&
      !decl.typeParameters?.length &&
      ts.isSourceFile(decl.parent) &&
      !sf.isDeclarationFile &&
      !ctx.program.isSourceFileFromExternalLibrary(sf)
    ) {
      return decl;
    }
  }
  return undefined;
}

/** The import that brings `typeclass` into `sf` under its own name; null: already there. */
function typeclassImport(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  sf: ts.SourceFile,
  at: ts.Node
): FixEdit | null | undefined {
  const here = resolveTypeclassNameAt(ctx.typeChecker, typeclass.name, at, ctx.program);
  if (here) return sameTypeclassRef(here, typeclass) ? null : undefined;
  if (topLevelNames(sf).has(typeclass.name)) return undefined;
  // From the package this file imports it from.
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const el of named.elements) {
      if ((el.propertyName ?? el.name).text !== typeclass.name) continue;
      const ref = resolveTypeclassNameAt(ctx.typeChecker, el.name.text, stmt, ctx.program);
      if (!ref || !sameTypeclassRef(ref, typeclass)) continue;
      const module = stmt.moduleSpecifier.text;
      // A relative specifier means another module from another directory.
      if (module.startsWith(".") || !resolveModuleFileName(ctx.program, module, sf)) continue;
      return importEdit(sf, module, [{ name: typeclass.name, typeOnly: true }]);
    }
  }
  return undefined;
}

/**
 * Derives `typeclass` for a declared type: undefined when that works,
 * otherwise the types that still lack an instance (none known: empty).
 */
export type TryDerive = (
  type: ts.Type,
  declaration: DerivableDeclaration
) => readonly (ts.Type | undefined)[] | undefined;

/**
 * What to do about instances of `typeclass` missing for `types` (the field
 * types a derivation stopped at), as a help line and, where possible, a fix:
 *
 * - an instance an installed package exports for one of them: import it. The
 *   rest, if any, are reported again, with their own fix, once it is there.
 * - otherwise `@derive(TC)` on every type the project declares, and on the
 *   types of their fields in turn; only when each can then be derived, so the
 *   fix doesn't just move the error.
 */
export function missingInstancesFix(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  tryDerive: TryDerive
): { help?: string; fix?: DiagnosticFix } {
  const byModule = new Map<string, Set<string>>();
  const lines = new Set<string>();
  for (const type of types) {
    const shipped = type && findShippedInstance(ctx, typeclass, type);
    if (!shipped) continue;
    const names = byModule.get(shipped.module);
    if (names) names.add(shipped.name);
    else byModule.set(shipped.module, new Set([shipped.name]));
    lines.add(
      `${shipped.module} has a ${typeclass.name}<${ctx.typeChecker.typeToString(type)}> instance: ` +
        `import { ${shipped.name} } from "${shipped.module}"`
    );
  }
  if (byModule.size === 0) return { fix: addDeriveFix(ctx, typeclass, types, tryDerive) };

  const help = [...lines].join("\n    ");
  const taken = topLevelNames(ctx.sourceFile);
  const edits: FixEdit[] = [];
  for (const [module, names] of byModule) {
    if ([...names].some((n) => taken.has(n))) return { help };
    const edit = importEdit(
      ctx.sourceFile,
      module,
      [...names].map((name) => ({ name }))
    );
    if (!edit) return { help };
    edits.push(edit);
  }
  const what = [...byModule].map(([m, names]) => `${[...names].join(", ")} from "${m}"`);
  return {
    help,
    fix: {
      id: "import-instance",
      description: `Import ${what.join(" and ")}`,
      preferred: true,
      safe: true,
      edits,
    },
  };
}

function addDeriveFix(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  tryDerive: TryDerive
): DiagnosticFix | undefined {
  const declarations = new Set<DerivableDeclaration>();
  const pending = [...types];
  while (pending.length > 0) {
    const type = pending.pop();
    const decl = type && ownedDeclaration(ctx, type);
    if (!decl) return undefined;
    if (declarations.has(decl)) continue;
    declarations.add(decl);
    const missing = tryDerive(type, decl);
    if (missing?.length === 0) return undefined;
    pending.push(...(missing ?? []));
  }
  if (declarations.size === 0) return undefined;
  const edits: FixEdit[] = [];
  const add = (edit: FixEdit): void => {
    if (!edits.some((e) => e.file === edit.file && e.start === edit.start)) edits.push(edit);
  };
  for (const decl of declarations) {
    const sf = decl.getSourceFile();
    const tag = addDeriveEdit(sf, decl, typeclass.name);
    const imported = typeclassImport(ctx, typeclass, sf, decl);
    if (!tag || imported === undefined) return undefined;
    if (imported) add(imported);
    add(tag);
  }
  const names = [...declarations].map((d) => d.name!.text).join(", ");
  return {
    id: "add-derive",
    description: `Add @derive(${typeclass.name}) to ${names}`,
    preferred: true,
    safe: true,
    edits,
  };
}

/** The import specifier the identifier `id` is bound by. */
function importSpecifierOf(ctx: MacroContext, id: ts.Identifier): ts.ImportSpecifier | undefined {
  return ctx.typeChecker.getSymbolAtLocation(id)?.declarations?.find(ts.isImportSpecifier);
}

/** Is the import `specifier` used anywhere but at `except`? */
function isUsedElsewhere(
  ctx: MacroContext,
  specifier: ts.ImportSpecifier,
  except: ts.Node
): boolean {
  const symbol = ctx.typeChecker.getSymbolAtLocation(specifier.name);
  let used = false;
  const visit = (n: ts.Node): void => {
    if (used || n === specifier || n === except) return;
    if (
      ts.isIdentifier(n) &&
      n.text === specifier.name.text &&
      ctx.typeChecker.getSymbolAtLocation(n) === symbol
    ) {
      used = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(ctx.sourceFile);
  return used;
}

/**
 * How to call `derived` in this file: its local name and the import it needs,
 * if any. With `replace`, that import specifier becomes `derived` instead.
 */
function derivedCallee(
  ctx: MacroContext,
  replace?: ts.ImportSpecifier
): { name: string; edit?: FixEdit } | undefined {
  const sf = ctx.sourceFile;
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || stmt.importClause?.isTypeOnly) continue;
    const el = named.elements.find((e) => (e.propertyName ?? e.name).text === "derived");
    const summoned = named.elements.some((e) => (e.propertyName ?? e.name).text === "summon");
    const module = stmt.moduleSpecifier.text;
    if (el && (summoned || module === "typesugar" || module === "@typesugar/macros")) {
      return { name: el.name.text };
    }
  }
  if (topLevelNames(sf).has("derived")) return undefined;
  if (replace) {
    const edit = replaceNodeEdit(replace, "derived", sf);
    return edit && { name: "derived", edit };
  }
  if (!resolveModuleFileName(ctx.program, "typesugar", sf)) return undefined;
  const edit = importEdit(sf, "typesugar", [{ name: "derived" }]);
  return edit && { name: "derived", edit };
}

/** `export const eqPoint = summon<Eq<Point>>()` → `... = derived<Eq<Point>>()`. */
export function summonToDerivedFix(
  ctx: MacroContext,
  call: ts.CallExpression
): DiagnosticFix | undefined {
  if (isSyntheticNode(call) || !ts.isIdentifier(call.expression)) return undefined;
  const specifier = importSpecifierOf(ctx, call.expression);
  if (!specifier) return undefined;
  const callee = derivedCallee(
    ctx,
    isUsedElsewhere(ctx, specifier, call.expression) ? undefined : specifier
  );
  const edit = callee && replaceNodeEdit(call.expression, callee.name, ctx.sourceFile);
  if (!callee || !edit) return undefined;
  return {
    id: "summon-to-derived",
    description: "Declare the instance with derived<...>()",
    preferred: true,
    safe: true,
    edits: callee.edit ? [callee.edit, edit] : [edit],
  };
}

/**
 * Declare the instance once in this file, above the statement that uses it:
 * `export const eqPoint = derived<Eq<Point>>();`. `node` is the call the
 * instance was derived at, `instance` the type to derive (`Eq<Point>`), and
 * `expression` the derivation, read for what it refers to.
 */
export function declareInstanceFix(
  ctx: MacroContext,
  node: ts.Node,
  instance: ts.TypeNode,
  typeclassName: string,
  typeName: string,
  expression: ts.Expression
): DiagnosticFix | undefined {
  if (isSyntheticNode(node)) return undefined;
  const sf = ctx.sourceFile;
  let statement: ts.Node = node;
  while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
  if (!statement.parent) return undefined;
  const index = sf.statements.indexOf(statement as ts.Statement);
  if (index < 0 || !namesModuleTypes(ctx, instance)) return undefined;

  const name = suggestedInstanceName(typeclassName, typeName);
  if (mentions(sf, name)) return undefined;
  // The const is initialised where it is written, so an instance it builds on
  // must be declared above it.
  const later = new Set<string>();
  for (const stmt of sf.statements.slice(index)) {
    if (ts.isImportDeclaration(stmt) || ts.isFunctionDeclaration(stmt)) continue;
    for (const n of topLevelNames({ statements: [stmt] } as unknown as ts.SourceFile)) later.add(n);
  }
  if (refersTo(expression, later)) return undefined;

  const callee = derivedCallee(ctx);
  if (!callee) return undefined;
  const f = ts.factory;
  const annotated = ctx.program.getCompilerOptions().isolatedDeclarations === true;
  const declaration = f.createVariableStatement(
    [f.createModifier(ts.SyntaxKind.ExportKeyword)],
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          name,
          undefined,
          annotated ? instance : undefined,
          f.createCallExpression(
            f.createIdentifier(callee.name),
            annotated ? undefined : [instance],
            []
          )
        ),
      ],
      ts.NodeFlags.Const
    )
  );
  const at = startWithAttachedComments(sf, statement as ts.Statement);
  const nl = newLineOf(sf);
  const insert: FixEdit = {
    file: sf.fileName,
    start: at,
    end: at,
    newText: printFixNode(declaration, sf) + nl + nl + indentAt(sf, at),
  };
  return {
    id: "declare-derived-instance",
    description: `Declare ${name} with derived<...>()`,
    preferred: true,
    safe: true,
    edits: callee.edit ? [callee.edit, insert] : [insert],
  };
}

/** Does the file use `name` as an identifier anywhere? */
function mentions(root: ts.Node, name: string): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && n.text === name) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(root);
  return found;
}

/** Does a value position of the generated `expression` name one of `names`? */
function refersTo(expression: ts.Expression, names: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found || ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n) && names.has(n.text)) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(expression);
  return found;
}

/** Does every name in the type mean the same thing at the top level of the file? */
function namesModuleTypes(ctx: MacroContext, type: ts.TypeNode): boolean {
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isTypeReferenceNode(n) && !isSyntheticNode(n)) {
      let root: ts.EntityName = n.typeName;
      while (ts.isQualifiedName(root)) root = root.left;
      const decl = ctx.typeChecker.getSymbolAtLocation(root)?.declarations?.[0];
      let scope: ts.Node | undefined = decl?.parent;
      while (scope && !ts.isSourceFile(scope) && !isScope(scope)) scope = scope.parent;
      if (!scope || !ts.isSourceFile(scope)) ok = false;
    }
    ts.forEachChild(n, visit);
  };
  visit(type);
  return ok;
}

function isScope(node: ts.Node): boolean {
  return ts.isBlock(node) || ts.isModuleBlock(node) || ts.isFunctionLike(node);
}

/**
 * The type node `TC<T>` for an `= implicit()` parameter, whose call names
 * neither: only when both plain names mean the right thing at the call.
 */
export function instanceTypeNodeAt(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type
): ts.TypeNode | undefined {
  if (isSyntheticNode(at)) return undefined;
  const here = resolveTypeclassNameAt(ctx.typeChecker, typeclass.name, at, ctx.program);
  if (!here || !sameTypeclassRef(here, typeclass)) return undefined;
  const symbol = type.aliasSymbol ?? type.symbol;
  if (!symbol || type.aliasTypeArguments?.length) return undefined;
  if (ctx.typeChecker.isArrayType(type) || ctx.typeChecker.isTupleType(type)) return undefined;
  if (symbol.declarations?.some((d) => "typeParameters" in d && !!d.typeParameters))
    return undefined;
  const checker = ctx.typeChecker;
  let named = checker.resolveName(symbol.name, ctx.sourceFile, ts.SymbolFlags.Type, false);
  if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
  if (named !== symbol) return undefined;
  const f = ts.factory;
  return f.createTypeReferenceNode(typeclass.name, [f.createTypeReferenceNode(symbol.name)]);
}
