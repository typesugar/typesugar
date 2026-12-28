/**
 * Import tracking, cleanup, and macro resolution from symbols.
 *
 * Functions for recording which imports resolve to macros,
 * cleaning up macro-only imports, resolving module specifiers,
 * and resolving symbols to macro definitions.
 */

import * as ts from "typescript";

import {
  MacroContextImpl,
  globalRegistry,
  type MacroDefinition,
  type MacroRegistry,
  isDeclaredHere,
  isLocalVariable,
  isSyntheticNode,
  type StandaloneExtensionInfo,
  receiverMatchesFirstParam,
  labelsOfMacro,
  packageNameOfFile,
  packageOfSpecifier,
  cloneNodeDeep,
  declaringFiles,
  filesOfImport,
  isDefaultLibFile,
  isProjectSource,
  eraseStatement,
} from "@typesugar/core";
import {
  chooseExtensionMatch,
  findImportedExtensionMatches,
  inactiveExtensionImportTags,
  type ExtensionImportEnv,
} from "@typesugar/macros";
import { safeGetNodeText } from "./transformer-utils.js";

// ---------------------------------------------------------------------------
// Import tracking
// ---------------------------------------------------------------------------

/**
 * Is `symbol` (a name resolved at a call site) bound there only as a TYPE? A
 * `type` import specifier, an `import type` declaration, or an alias chain
 * through a type-only re-export (`export type { Pt } from "./ord.js"`) still
 * resolves under value meaning (the checker reports TS1361 only under
 * `--strict` checking of the output), but emits no binding: a body that uses
 * `Pt` as a value there throws a ReferenceError (review 8). So does a name
 * whose target has no value side at all. Decided on the alias declarations
 * the checker resolves through (`isTypeOnlyImportOrExportDeclaration`), not
 * by name.
 */
export function isTypeOnlyBinding(checker: ts.TypeChecker, symbol: ts.Symbol): boolean {
  let current: ts.Symbol | undefined = symbol;
  const seen = new Set<ts.Symbol>();
  while (current && current.flags & ts.SymbolFlags.Alias && !seen.has(current)) {
    seen.add(current);
    if (current.declarations?.some((d) => ts.isTypeOnlyImportOrExportDeclaration(d))) return true;
    current = checker.getImmediateAliasedSymbol(current);
  }
  return !!current && !(current.flags & ts.SymbolFlags.Value);
}

/** Get-or-create a Set for the given import declaration and add a value. */
function trackMacroImport(
  macroImportSpecifiers: Map<
    ts.ImportDeclaration,
    Set<ts.ImportSpecifier | "namespace" | "default">
  >,
  importDecl: ts.ImportDeclaration,
  value: ts.ImportSpecifier | "namespace" | "default"
): void {
  let set = macroImportSpecifiers.get(importDecl);
  if (!set) {
    set = new Set();
    macroImportSpecifiers.set(importDecl, set);
  }
  set.add(value);
}

/**
 * Record that a symbol resolved to a macro, so its import specifier can be
 * removed after the visitor pass.
 */
export function recordMacroImport(
  macroImportSpecifiers: Map<
    ts.ImportDeclaration,
    Set<ts.ImportSpecifier | "namespace" | "default">
  >,
  originalSymbol: ts.Symbol
): void {
  const declarations = originalSymbol.getDeclarations();
  if (!declarations) return;

  for (const decl of declarations) {
    if (ts.isImportSpecifier(decl)) {
      const importDecl = decl.parent.parent.parent;
      if (ts.isImportDeclaration(importDecl)) {
        trackMacroImport(macroImportSpecifiers, importDecl, decl);
      }
      return;
    }

    if (ts.isNamespaceImport(decl)) {
      const importDecl = decl.parent.parent;
      if (ts.isImportDeclaration(importDecl)) {
        trackMacroImport(macroImportSpecifiers, importDecl, "namespace");
      }
      return;
    }

    if (ts.isImportClause(decl) && decl.name) {
      const importDecl = decl.parent;
      if (ts.isImportDeclaration(importDecl)) {
        trackMacroImport(macroImportSpecifiers, importDecl, "default");
      }
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Import cleanup
// ---------------------------------------------------------------------------

/**
 * Is `node` the name `parent` declares or selects (`const x`, `a.x`), not a
 * reference? The name of `{ x }` and `export { x }` refers to `x` as well.
 */
export function isNameOf(node: ts.Identifier, parent: ts.Node | undefined): boolean {
  if (!parent || (parent as { name?: ts.Node }).name !== node) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  return !(ts.isExportSpecifier(parent) && !parent.propertyName);
}

/** `Option` in `import O = Option.Some`, which refers to an import; not `import x = require("m")`. */
function importEqualsRoot(stmt: ts.ImportEqualsDeclaration): string | undefined {
  if (ts.isExternalModuleReference(stmt.moduleReference)) return undefined;
  let root = stmt.moduleReference;
  while (ts.isQualifiedName(root)) root = root.left;
  return root.text;
}

/**
 * Collect the identifier texts still used as VALUE references in the
 * transformed (non-import) statements: skips type positions, property-access
 * names, and declaration names, but counts shorthand properties and
 * `export { x }` specifiers.
 */
export function collectValueReferences(statements: readonly ts.Statement[]): Set<string> {
  const refs = new Set<string>();
  // Iterative (an explicit stack of node/parent pairs): a transformed
  // expression can be thousands of levels deep (a long generated chain).
  const stack: Array<[ts.Node, ts.Node | undefined]> = [];
  for (const stmt of statements) {
    if (ts.isImportDeclaration(stmt)) continue;
    if (ts.isImportEqualsDeclaration(stmt)) {
      const root = stmt.isTypeOnly ? undefined : importEqualsRoot(stmt);
      if (root !== undefined) refs.add(root);
      continue;
    }
    stack.push([stmt, undefined]);
  }
  while (stack.length > 0) {
    const [node, parent] = stack.pop()!;
    if (ts.isIdentifier(node)) {
      if (!isNameOf(node, parent)) refs.add(node.text);
      continue;
    }
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) continue;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) continue;
    if (ts.isPropertyAccessExpression(node)) {
      stack.push([node.expression, node]);
      continue;
    }
    if (ts.isQualifiedName(node)) continue;
    ts.forEachChild(node, (child) => {
      stack.push([child, node]);
    });
  }
  return refs;
}

/**
 * Collect every identifier text used in `statements` (imports excluded), in
 * value AND type positions. Deliberately over-inclusive -- only names that can
 * never refer to an import are skipped: the name side of `a.b` and `A.B`, and
 * a declaration's own name (a derive declares `const Clone` in the type's
 * namespace) -- because it decides when an import is KEPT: a false hit keeps
 * an import, which is the pre-existing behaviour.
 */
function collectAllReferences(statements: readonly ts.Statement[]): Set<string> {
  const refs = new Set<string>();
  // Iterative, as collectValueReferences.
  const stack: Array<[ts.Node, ts.Node | undefined]> = [];
  for (const stmt of statements) {
    if (ts.isImportDeclaration(stmt)) continue;
    if (ts.isImportEqualsDeclaration(stmt)) {
      const root = importEqualsRoot(stmt);
      if (root !== undefined) refs.add(root);
      continue;
    }
    stack.push([stmt, undefined]);
  }
  while (stack.length > 0) {
    const [node, parent] = stack.pop()!;
    if (ts.isIdentifier(node)) {
      if (isNameOf(node, parent)) continue;
      if (parent && ts.isQualifiedName(parent) && parent.right === node) continue;
      refs.add(node.text);
      continue;
    }
    ts.forEachChild(node, (child) => {
      stack.push([child, node]);
    });
  }
  return refs;
}

/** The original SourceFile an (original, parented) node belongs to, if any. */
function originalSourceFile(node: ts.Node): ts.SourceFile | undefined {
  let n: ts.Node | undefined = node;
  while (n && !ts.isSourceFile(n)) n = n.parent;
  return n;
}

/**
 * A statement that prints nothing but `stmt`'s leading comments (copied as
 * synthetic comments; the printer drops an original node's comments with the
 * node). Comment text is copied verbatim, not generated.
 */
export function commentPlaceholderFor(factory: ts.NodeFactory, stmt: ts.Statement): ts.Statement {
  const placeholder = factory.createNotEmittedStatement(factory.createEmptyStatement());
  const sf = stmt.getSourceFile();
  if (!sf || stmt.pos < 0) return placeholder;
  const text = sf.text;
  for (const range of ts.getLeadingCommentRanges(text, stmt.pos) ?? []) {
    const body =
      range.kind === ts.SyntaxKind.SingleLineCommentTrivia
        ? text.slice(range.pos + 2, range.end)
        : text.slice(range.pos + 2, range.end - 2);
    ts.addSyntheticLeadingComment(placeholder, range.kind, body, range.hasTrailingNewLine);
  }
  return placeholder;
}

/**
 * Remove the named imports of labels (PEP-066 §6) from a file the transform
 * changed: `import { seq as doSeq } from "@typesugar/std/syntax/do"` imports
 * a label, which the transform consumed, not a value the output uses. A
 * specifier the output still references as a value is kept. When every
 * specifier of a declaration goes, it becomes a side-effect import of the
 * same module (which `removeErasableSyntaxImports` may then remove), so
 * whatever else the syntax module does at load time still happens.
 *
 * `labels` are the local names of the file's named label imports
 * (`FileResolutionScope` label bindings with `via: "named"`); matched by
 * name because the statements may come from a preprocessed copy of the file.
 */
export function removeLabelImports(
  factory: ts.NodeFactory,
  statements: ts.Statement[],
  labels: ReadonlySet<string>
): ts.Statement[] {
  if (labels.size === 0) return statements;
  let stillReferenced: Set<string> | undefined;
  let changed = false;
  const out = statements.map((stmt) => {
    const clause = ts.isImportDeclaration(stmt) ? stmt.importClause : undefined;
    const named = clause?.namedBindings;
    if (!clause || clause.isTypeOnly || !named || !ts.isNamedImports(named)) return stmt;
    if (!named.elements.some((e) => labels.has(e.name.text))) return stmt;
    stillReferenced ??= collectValueReferences(statements);
    const refs = stillReferenced;
    const remaining = named.elements.filter(
      (e) => e.isTypeOnly || !labels.has(e.name.text) || refs.has(e.name.text)
    );
    if (remaining.length === named.elements.length) return stmt;
    changed = true;
    const decl = stmt as ts.ImportDeclaration;
    if (remaining.length === 0 && !clause.name) {
      return factory.updateImportDeclaration(
        decl,
        decl.modifiers,
        undefined,
        decl.moduleSpecifier,
        decl.attributes
      );
    }
    return factory.updateImportDeclaration(
      decl,
      decl.modifiers,
      factory.updateImportClause(
        clause,
        clause.isTypeOnly,
        clause.name,
        remaining.length > 0 ? factory.updateNamedImports(named, remaining) : undefined
      ),
      decl.moduleSpecifier,
      decl.attributes
    );
  });
  return changed ? out : statements;
}

/**
 * Remove side-effect imports of label-activation modules that have nothing to
 * run (`LabeledBlockMacro.erasableSyntaxModule`, e.g.
 * `import "@typesugar/std/syntax/match";`). The import only switched the
 * label syntax on for the transformer; left in the output it would be a
 * runtime import of a package a library may only have as a devDependency.
 */
export function removeErasableSyntaxImports(
  factory: ts.NodeFactory,
  statements: ts.Statement[]
): ts.Statement[] {
  const erasable = new Set<string>();
  for (const macro of globalRegistry.getAll()) {
    if (macro.kind === "labeled-block" && macro.erasableSyntaxModule && macro.syntaxModule) {
      erasable.add(macro.syntaxModule);
    }
  }
  if (erasable.size === 0) return statements;
  let changed = false;
  const out = statements.map((stmt) => {
    if (
      ts.isImportDeclaration(stmt) &&
      !stmt.importClause &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      erasable.has(stmt.moduleSpecifier.text)
    ) {
      changed = true;
      return commentPlaceholderFor(factory, stmt);
    }
    return stmt;
  });
  return changed ? out : statements;
}

/** What an import declaration brings in that was used as a macro. */
type MacroImportBindings = ReadonlySet<ts.ImportSpecifier | "namespace" | "default">;

/**
 * Does `decl`, which no value is imported by any more, still have to run the
 * file it names? A project file that re-exports a package's macros (`export {
 * comptime } from "typesugar"`) is part of the program, so its other statements
 * run. One that exports a macro of the project's own is the compiler's, and is
 * dropped: it may import TypeScript.
 */
export function runsReexportingFile(
  typeChecker: ts.TypeChecker,
  program: ts.Program,
  decl: ts.ImportDeclaration,
  macros: MacroImportBindings
): boolean {
  if (!isNodeInProgram(program, decl.moduleSpecifier)) return false;
  const own = resolveModuleSpecifier(decl.getSourceFile().fileName);
  const inProject = (file: ts.SourceFile): boolean => {
    if (!isProjectSource(program, file)) return false;
    const pkg = resolveModuleSpecifier(file.fileName);
    return !pkg || pkg === own || !isMacroModuleSpecifier(pkg);
  };
  const module = typeChecker.getSymbolAtLocation(decl.moduleSpecifier);
  if (!module?.getDeclarations()?.some((d) => ts.isSourceFile(d) && inProject(d))) return false;

  const declaredInProject = (symbol: ts.Symbol | undefined): boolean => {
    const target =
      symbol && symbol.flags & ts.SymbolFlags.Alias ? typeChecker.getAliasedSymbol(symbol) : symbol;
    return !!target?.getDeclarations()?.some((d) => inProject(d.getSourceFile()));
  };
  for (const used of macros) {
    const name = used === "default" ? decl.importClause?.name : used === "namespace" || used.name;
    if (typeof name === "object" && declaredInProject(typeChecker.getSymbolAtLocation(name))) {
      return false;
    }
  }
  const ownMacros = new Set<string>();
  for (const m of globalRegistry.getAll()) {
    if (m.module === own) ownMacros.add(m.exportName ?? m.name);
    if (m.kind !== "labeled-block" && m.kind !== "attribute") continue;
    // Its labels are exported from its syntax module.
    if (!m.syntaxModule || packageOfSpecifier(m.syntaxModule) !== own) continue;
    for (const label of labelsOfMacro(m)) ownMacros.add(label);
  }
  return !typeChecker
    .getExportsOfModule(module)
    .some((s) => ownMacros.has(s.name) && declaredInProject(s));
}

/**
 * Remove or trim import declarations whose specifiers resolved to macros.
 *
 * A specifier is only removed when no value reference to its local name
 * survives in the transformed statements: an opted-out call (`"use no
 * typesugar"`, `// @ts-no-typesugar`), a value use (`const f = pipe`,
 * `export { pipe }`) or a call left unexpanded still needs the runtime
 * binding (deep-review core #11). Name-based, so a same-named shadowing local
 * also keeps the import -- a harmless false positive.
 *
 * In the same declaration, a NON-macro specifier is removed when the original
 * file used its name but the transformed statements no longer do, in any
 * position: every use was inside a macro call that expanded away (`Clone` in
 * `import { summon, Clone } from "typesugar"; summon<Clone<P>>()`). tsc and
 * esbuild would elide it anyway, except under `verbatimModuleSyntax`, where it
 * stayed in the emitted JS as a runtime import of the macro package. A
 * specifier the original file never used is left alone.
 *
 * `appliedTagNames` are the names JSDoc macro tags spelled (`@tailrec`,
 * `@derive(Clone)`). A tag is a comment, so its names are in no reference
 * walk, before or after: a specifier imported from a macro module goes when a
 * tag used its name and nothing in the transformed statements does. A
 * type-only one is left, since no JavaScript emit keeps it; so is one from the
 * user's own module, whose import may be there for its side effects.
 *
 * `added` are the declarations that the transform adds to the file, and that aren't among
 * `statements` yet. They use an import as a type: where nothing else does, `Eq` becomes `type Eq`.
 *
 * When `stillRuns` says that the file of a trimmed import still runs, `import
 * "./file"` stays, also beside an import of types, which TypeScript drops.
 *
 * `keepsCalls`: the type check reads calls that the JavaScript doesn't have (`pipe(…)`), so it
 * reads each import as written.
 */
export function cleanupMacroImports(
  factory: ts.NodeFactory,
  macroImportSpecifiers: Map<
    ts.ImportDeclaration,
    Set<ts.ImportSpecifier | "namespace" | "default">
  >,
  statements: ts.Statement[],
  verbose: boolean,
  appliedTagNames: ReadonlySet<string> = new Set(),
  stillRuns: (decl: ts.ImportDeclaration, macros: MacroImportBindings) => boolean = () => false,
  keepsCalls = false,
  added: readonly ts.Statement[] = []
): ts.Statement[] {
  const leave = (written: ts.ImportDeclaration, left: ts.Statement): ts.Statement =>
    keepsCalls && left !== written ? eraseStatement(written, left) : left;
  if (macroImportSpecifiers.size === 0 && appliedTagNames.size === 0) return statements;

  const stillReferenced = collectValueReferences(statements);
  let usedAfter: Set<string> | undefined;
  const unusedAfter = (name: string): boolean =>
    !(usedAfter ??= collectAllReferences(statements)).has(name);
  const usedBefore = new Map<ts.SourceFile, Set<string>>();
  /** True when the original file used `name` and the transformed code does not. */
  const consumedByExpansion = (decl: ts.ImportDeclaration, name: string): boolean => {
    const sf = originalSourceFile(decl);
    if (!sf) return false;
    let before = usedBefore.get(sf);
    if (!before) {
      before = collectAllReferences(sf.statements);
      usedBefore.set(sf, before);
    }
    return before.has(name) && unusedAfter(name);
  };
  const consumedByTag = (name: string): boolean => appliedTagNames.has(name) && unusedAfter(name);
  let usedByAdded: Set<string> | undefined;
  const isNowType = (name: string): boolean =>
    added.length > 0 && (usedByAdded ??= collectAllReferences(added)).has(name);
  const noMacroSpecifiers: ReadonlySet<ts.ImportSpecifier | "namespace" | "default"> = new Set();
  const result: ts.Statement[] = [];

  for (const stmt of statements) {
    if (!ts.isImportDeclaration(stmt)) {
      result.push(stmt);
      continue;
    }

    const importClause = stmt.importClause;
    if (!importClause) {
      result.push(stmt);
      continue;
    }

    const macroSpecifiers = macroImportSpecifiers.get(stmt);
    const mayHoldTagNames =
      appliedTagNames.size > 0 && !importClause.isTypeOnly && isMacroModuleImport(stmt);
    if (!macroSpecifiers && !mayHoldTagNames) {
      result.push(stmt);
      continue;
    }
    const tracked = macroSpecifiers ?? noMacroSpecifiers;

    const hasDefaultImport = importClause.name !== undefined;
    const defaultIsMacro =
      tracked.has("default") && !stillReferenced.has(importClause.name?.text ?? "");
    const keepDefault = hasDefaultImport && !defaultIsMacro;

    const namedBindings = importClause.namedBindings;
    let newNamedBindings: ts.NamedImportBindings | undefined;
    let onlyTypesLeft = false;

    if (namedBindings) {
      if (ts.isNamespaceImport(namedBindings)) {
        const name = namedBindings.name.text;
        if (
          (tracked.has("namespace") && !stillReferenced.has(name)) ||
          (mayHoldTagNames && consumedByTag(name))
        ) {
          newNamedBindings = undefined;
        } else {
          newNamedBindings = namedBindings;
        }
      } else if (ts.isNamedImports(namedBindings)) {
        const isKept = (spec: ts.ImportSpecifier): boolean =>
          tracked.has(spec)
            ? stillReferenced.has(spec.name.text)
            : !(macroSpecifiers && consumedByExpansion(stmt, spec.name.text)) &&
              !(mayHoldTagNames && !spec.isTypeOnly && consumedByTag(spec.name.text));
        const remainingSpecifiers = namedBindings.elements.flatMap((spec) =>
          isKept(spec)
            ? spec
            : isNowType(spec.name.text)
              ? factory.updateImportSpecifier(spec, true, spec.propertyName, spec.name)
              : []
        );

        const trimmed =
          remainingSpecifiers.some((spec, i) => spec !== namedBindings.elements[i]) ||
          remainingSpecifiers.length < namedBindings.elements.length;
        // `import { type A }` still runs the module under `verbatimModuleSyntax`,
        // which only the removed names asked for. `import type { A }` does not.
        onlyTypesLeft =
          !keepDefault &&
          (trimmed || hasDefaultImport) &&
          remainingSpecifiers.every((spec) => spec.isTypeOnly);
        if (!trimmed && !onlyTypesLeft) {
          newNamedBindings = namedBindings;
        } else if (remainingSpecifiers.length > 0) {
          newNamedBindings = factory.updateNamedImports(
            namedBindings,
            onlyTypesLeft
              ? remainingSpecifiers.map((spec) =>
                  factory.updateImportSpecifier(spec, false, spec.propertyName, spec.name)
                )
              : remainingSpecifiers
          );
        } else {
          newNamedBindings = undefined;
        }
      }
    }

    const removed = keepDefault !== hasDefaultImport || newNamedBindings !== namedBindings;
    const kept = [
      ...(keepDefault ? [importClause.name!.text] : []),
      ...(!newNamedBindings
        ? []
        : ts.isNamespaceImport(newNamedBindings)
          ? [newNamedBindings.name.text]
          : newNamedBindings.elements.map((e) => e.name.text)),
    ];
    if (removed && !kept.some((n) => stillReferenced.has(n)) && stillRuns(stmt, tracked)) {
      if (kept.length === 0) {
        const { modifiers, moduleSpecifier, attributes } = stmt;
        result.push(
          leave(
            stmt,
            factory.updateImportDeclaration(stmt, modifiers, undefined, moduleSpecifier, attributes)
          )
        );
        continue;
      }
      const specifier = (stmt.moduleSpecifier as ts.StringLiteral).text;
      result.push(
        factory.createImportDeclaration(
          undefined,
          undefined,
          factory.createStringLiteral(specifier),
          stmt.attributes && cloneNodeDeep(stmt.attributes)
        )
      );
    }

    if (!keepDefault && !newNamedBindings) {
      if (verbose) {
        const moduleSpec = ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : "<unknown>";
        console.log(`[typesugar] Removing macro-only import: import ... from "${moduleSpec}"`);
      }
      // Keep the removed import's leading comments (a file header, `//!`
      // banners, JSDoc) attached to a placeholder that prints nothing else;
      // dropping the statement would lose them or reattach them inside the
      // next (injected) import's braces.
      result.push(leave(stmt, commentPlaceholderFor(factory, stmt)));
      continue;
    }

    const newImportClause = factory.updateImportClause(
      importClause,
      importClause.isTypeOnly || onlyTypesLeft,
      keepDefault ? importClause.name : undefined,
      newNamedBindings
    );

    const newImport = factory.updateImportDeclaration(
      stmt,
      stmt.modifiers,
      newImportClause,
      stmt.moduleSpecifier,
      stmt.attributes
    );

    if (verbose) {
      const moduleSpec = ts.isStringLiteral(stmt.moduleSpecifier)
        ? stmt.moduleSpecifier.text
        : "<unknown>";
      console.log(`[typesugar] Trimmed macro specifiers from import: "${moduleSpec}"`);
    }

    result.push(leave(stmt, newImport));
  }

  return result;
}

// ---------------------------------------------------------------------------
// Module specifier resolution
// ---------------------------------------------------------------------------

/**
 * The module a declaration file belongs to: its package's name (see
 * `packageNameOfFile` in `@typesugar/core`), e.g. "typesugar",
 * "@typesugar/units" or "remeda".
 */
export function resolveModuleSpecifier(fileName: string): string | undefined {
  return packageNameOfFile(fileName);
}

/**
 * Scan the source file's named imports for the local binding `name`: the
 * module it is imported from and the name it has there (`import { assert as
 * check }` gives `importedName: "assert"` for `check`).
 */
export function findImportForName(
  sourceFile: ts.SourceFile,
  name: string
): { module: string; importedName: string } | undefined {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;

    const moduleSpecifier = stmt.moduleSpecifier;
    if (!ts.isStringLiteral(moduleSpecifier)) continue;

    const importClause = stmt.importClause;
    if (!importClause) continue;

    if (importClause.namedBindings && ts.isNamedImports(importClause.namedBindings)) {
      for (const element of importClause.namedBindings.elements) {
        if (element.name.text === name) {
          return {
            module: moduleSpecifier.text,
            importedName: (element.propertyName ?? element.name).text,
          };
        }
      }
    }
  }

  return undefined;
}

/**
 * Scan the source file's imports to find the module specifier for a name.
 */
export function findImportModuleForName(
  sourceFile: ts.SourceFile,
  name: string
): string | undefined {
  return findImportForName(sourceFile, name)?.module;
}

/**
 * Check if an imported module matches the macro's required module.
 */
export function moduleMatchesMacro(importedModule: string, macroModule: string): boolean {
  if (importedModule === macroModule) return true;

  const legacyAliases = ["typemacro", "ttfx", "macrots"];

  const aliases: Record<string, string[]> = {
    typesugar: legacyAliases,
    typemacro: ["typesugar", "ttfx", "macrots"],
  };

  const importAliases = aliases[importedModule];
  if (importAliases?.includes(macroModule)) return true;

  if (importedModule === "typesugar" && macroModule.startsWith("@typesugar/")) {
    return true;
  }

  if (macroModule === "typesugar" && importedModule.startsWith("@typesugar/")) {
    return true;
  }

  if (importedModule.startsWith("@typesugar/")) {
    const pkgName = importedModule.slice("@typesugar/".length);
    if (macroModule === pkgName || macroModule === `@typesugar/${pkgName}`) {
      return true;
    }
    if (legacyAliases.includes(macroModule)) {
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// Name-based macro lookup
// ---------------------------------------------------------------------------
//
// Macro identity is (kind, module, exportName ?? name) (PEP-060 item 8; see
// MacroRegistryImpl in @typesugar/core). Several modules may register the
// same name, so a name alone can map to several macros: every lookup below
// that starts from a name picks among `candidatesFor(name, kind)` using the
// file's imports, never registration order.
//
// Where two versions of a macro's package are installed, a name gives the one that the loader
// finds from the file (`filesFoundFor`), and a symbol the one that its import leads to.
//
// The registry and the imports these read are populated before the visitor
// pass (macro packages register at load time; a file's import declarations
// are never synthesized mid-pass), so there is no same-pass-visibility concern
// (CLAUDE.md "Resolving things a macro just generated").

/**
 * Every registered macro of `kind` under `name`, in registration order.
 *
 * Falls back to the single bare-name result when `globalRegistry` is an
 * instance created by an older @typesugar/core copy sharing the `globalThis`
 * slot (one macro per name there, and no `getCandidates`).
 */
function candidatesFor(name: string, kind: MacroDefinition["kind"]): readonly MacroDefinition[] {
  const registry = globalRegistry as Partial<Pick<MacroRegistry, "getCandidates">> & MacroRegistry;
  if (typeof registry.getCandidates === "function") return registry.getCandidates(name, kind);
  const one = bareNameLookup(name, kind);
  return one ? [one] : [];
}

/** Is any macro of `kind` registered under `name`, by any module? */
export function isMacroNameRegistered(name: string, kind: MacroDefinition["kind"]): boolean {
  return candidatesFor(name, kind).length > 0;
}

function bareNameLookup(name: string, kind: MacroDefinition["kind"]): MacroDefinition | undefined {
  switch (kind) {
    case "expression":
      return globalRegistry.getExpression(name);
    case "attribute":
      return globalRegistry.getAttribute(name);
    case "derive":
      return globalRegistry.getDerive(name);
    case "tagged-template":
      return globalRegistry.getTaggedTemplate(name);
    case "type":
      return globalRegistry.getType(name);
    case "labeled-block":
      // A label is never looked up by name: each file's imports decide what
      // it means (PEP-066 §6, `globalResolutionScope.getLabelBinding`).
      return undefined;
  }
}

/**
 * The version of `macro` that `sourceFile` sees, by what the loader finds for its imports: for a name
 * that no import binds.
 */
function copySeenBy(
  sourceFile: ts.SourceFile | undefined,
  macro: MacroDefinition | undefined
): MacroDefinition | undefined {
  return macro && globalRegistry.copyFor(macro, sourceFile ? filesFoundForImports(sourceFile) : []);
}

/**
 * What {@link filesFoundForImports} gave, as every tag asks for it. It holds for one transform of the
 * file ({@link forgetFoundFor}), and until another macro is loaded.
 */
const foundForImports = new WeakMap<
  ts.SourceFile,
  { readonly version: number | undefined; readonly files: readonly string[] }
>();

/** Another package may be installed since the last transform of `sourceFile`. */
export function forgetFoundFor(sourceFile: ts.SourceFile): void {
  foundForImports.delete(sourceFile);
}

function filesFoundForImports(sourceFile: ts.SourceFile): readonly string[] {
  const { version } = globalRegistry as { version?: number };
  const known = foundForImports.get(sourceFile);
  if (known && known.version === version) return known.files;
  const files = sourceFile.statements.flatMap((stmt) => {
    if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) return [];
    const { moduleSpecifier } = stmt;
    if (!moduleSpecifier || !ts.isStringLiteral(moduleSpecifier)) return [];
    return globalRegistry.filesFoundFor(moduleSpecifier.text, sourceFile.fileName);
  });
  foundForImports.set(sourceFile, { version, files });
  return files;
}

/**
 * The files that say which version of a macro `symbol` is. `on` is what it is written on, as in
 * `ns.which`: the imports are those of `ns`.
 */
function filesSaying(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbol: ts.Symbol,
  on?: ts.Expression
): Iterable<string> {
  return filesOfImport(typeChecker, sourceFile, symbol, namespacesIn(typeChecker, symbol, on));
}

/** What `symbol` is read from in `on`, the nearest first, each with the name that is read from it. */
function* namespacesIn(
  typeChecker: ts.TypeChecker,
  symbol: ts.Symbol,
  on: ts.Expression | undefined
): Generator<{ symbol: ts.Symbol; member: string }> {
  let member = symbol.name;
  for (let at = on; at; ) {
    const namespace = typeChecker.getSymbolAtLocation(at);
    if (namespace) yield { symbol: namespace, member };
    if (!ts.isPropertyAccessExpression(at)) return;
    member = at.name.text;
    at = at.expression;
  }
}

const warnedAmbiguous = new Set<string>();

/** One visible line per (file, name, kind) when a name cannot be resolved to one module's macro. */
function warnAmbiguous(
  sourceFile: ts.SourceFile | undefined,
  name: string,
  kind: MacroDefinition["kind"],
  macros: readonly MacroDefinition[],
  why: string
): void {
  const key = `${sourceFile?.fileName ?? ""}\u0000${kind}\u0000${name}`;
  if (warnedAmbiguous.has(key)) return;
  warnedAmbiguous.add(key);
  const modules = macros.map((m) => `'${m.module}'`).join(", ");
  console.warn(
    `[typesugar] '${name}'${sourceFile ? ` in ${sourceFile.fileName}` : ""} matches the ${kind} ` +
      `macros of ${modules}, and ${why}; it is left unexpanded. Import it from the package ` +
      `whose macro you mean (for example \`import { ${name} } from "${macros[0].module}"\`).`
  );
}

/**
 * Name-based lookup verified against the file's imports — the path for nodes
 * the checker cannot be asked about (synthetic, or a detached SourceFile
 * copy), and the fallback when the checker's declaration does not name a
 * registered macro.
 *
 * For the import that binds `name` locally (undefined without one), in order:
 *   1. the macro whose identity is exactly (import module, imported name);
 *   2. a module-qualified macro of that name whose `module` IS the import's
 *      module;
 *   3. one matched through the `typesugar` family wildcard
 *      ({@link moduleMatchesMacro}) — if several match (validate's and
 *      testing's `assert` both match an import from `typesugar`), the one
 *      whose module is among `declaringModules` (where the checker says the
 *      import is declared) wins, else none (with a warning).
 */
export function fallbackNameLookupWithImports(
  sourceFile: ts.SourceFile,
  name: string,
  kind: MacroDefinition["kind"],
  declaringModules: readonly string[] = []
): MacroDefinition | undefined {
  const imp = findImportForName(sourceFile, name);
  if (!imp) return undefined;
  const { importedName } = imp;
  // Only the name it is imported by: `import { flow as pipe }` is `flow`. A
  // default export has no name but the one the file gives it.
  const candidates = [
    ...candidatesFor(importedName, kind),
    ...(importedName === "default" ? candidatesFor(name, kind) : []),
  ];
  const from = { module: imp.module, name: importedName };
  const macro = macroImportedFrom(sourceFile, name, kind, from, candidates, declaringModules);
  if (!macro) return undefined;
  const files = globalRegistry.filesFoundFor(imp.module, sourceFile.fileName);
  return globalRegistry.copyFor(macro, files);
}

/**
 * The macro that `export` (a name some module exports) means: steps 1 to 3 of
 * {@link fallbackNameLookupWithImports}. `null` when several modules' macros
 * fit and nothing says which (with a warning), undefined when none does.
 */
function macroImportedFrom(
  sourceFile: ts.SourceFile,
  name: string,
  kind: MacroDefinition["kind"],
  from: ModuleExport,
  candidates: readonly MacroDefinition[],
  declaringModules: readonly string[]
): MacroDefinition | null | undefined {
  const exact = globalRegistry.getByModuleExport(from.module, from.name, kind);
  if (exact && exact.kind === kind) return exact;
  const scoped = candidates.filter((m) => m.module !== undefined);
  const sameModule = scoped.find((m) => m.module === from.module);
  if (sameModule) return sameModule;
  const family = scoped.filter((m) => moduleMatchesMacro(from.module, m.module!));
  if (family.length <= 1) return family[0];
  const declared = family.filter((m) => declaringModules.includes(m.module!));
  if (declared.length === 1) return declared[0];
  const why = `the import from "${from.module}" does not say which`;
  warnAmbiguous(sourceFile, name, kind, family, why);
  return null;
}

/** Is `symbol` the binding of `import { x as y }`, whose name `y` says nothing about what it is? */
function isRenamedImport(symbol: ts.Symbol): boolean {
  return !!symbol
    .getDeclarations()
    ?.some(
      (d) =>
        ts.isImportSpecifier(d) &&
        d.propertyName &&
        d.propertyName.text !== "default" &&
        d.propertyName.text !== d.name.text
    );
}

/** A name as a module exports it. */
interface ModuleExport {
  module: string;
  name: string;
}

/**
 * What `symbol`, used in `sourceFile`, is exported as by the packages it comes
 * through, nearest first: `T.summon` with `import * as T from "typesugar"` is
 * `typesugar`'s `summon`, and so is a `summon` imported from a project file
 * that says `export { summon } from "typesugar"`. Follows the checker's
 * aliases one at a time.
 *
 * Exports only: a method is not one, whatever its name and wherever it is
 * declared. And only other packages': a package's own function that shares a
 * macro's name, reached by a relative import, is that function.
 *
 * Of those that `isWanted`. A declaration is only read to see if it is one (PEP-072).
 */
function packageExportsOf(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbol: ts.Symbol,
  isWanted: (from: ModuleExport) => boolean
): ModuleExport[] {
  const own = resolveModuleSpecifier(sourceFile.fileName);
  return exportsOf(typeChecker, symbol, (from) => from.module !== own && isWanted(from));
}

/** What `symbol` is exported as by each module it comes through, nearest first: those that `isWanted`. */
function exportsOf(
  typeChecker: ts.TypeChecker,
  symbol: ts.Symbol,
  isWanted: (from: ModuleExport) => boolean
): ModuleExport[] {
  const out: ModuleExport[] = [];
  const seen = new Set<ts.Symbol>();
  for (let s: ts.Symbol | undefined = symbol; s && !seen.has(s); ) {
    seen.add(s);
    const { name } = s;
    const wantedFrom = (file: ts.SourceFile): ModuleExport | undefined => {
      if (!ts.isExternalModule(file)) return undefined;
      const module = resolveModuleSpecifier(file.fileName);
      const from = module ? { module, name } : undefined;
      return from && isWanted(from) ? from : undefined;
    };
    const { Alias, Function, Variable } = ts.SymbolFlags;
    const isExport = (s.flags & (Alias | Function | Variable)) !== 0;
    if (isExport && declaringFiles(s).some(wantedFrom)) {
      for (const decl of s.getDeclarations() ?? []) {
        const from = isModuleExport(decl) && wantedFrom(decl.getSourceFile());
        if (from) out.push(from);
      }
    }
    s = s.flags & ts.SymbolFlags.Alias ? typeChecker.getImmediateAliasedSymbol(s) : undefined;
  }
  return out;
}

/**
 * `export { x }`, `export { x } from "…"`, or a declaration at the top level of
 * a file or of a `declare module "…"`: no member, parameter or function of a
 * namespace.
 */
function isModuleExport(decl: ts.Declaration): boolean {
  if (ts.isExportSpecifier(decl)) return true;
  const variable = ts.isBindingElement(decl) ? ts.walkUpBindingElementsAndPatterns(decl) : decl;
  const statement = ts.isVariableDeclaration(variable) ? variable.parent.parent : variable;
  const isKindExported =
    ts.isFunctionDeclaration(statement) ||
    ts.isVariableStatement(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement);
  if (!isKindExported) return false;
  const { parent } = statement;
  return (
    ts.isSourceFile(parent) || (ts.isModuleBlock(parent) && ts.isStringLiteral(parent.parent.name))
  );
}

/**
 * The macro that a module offers as a member of an object it exports, and
 * registers by both names: `config.when` of `@typesugar/core`. It is found by
 * the object's name, or, for a value that has another (`const c = config`), by
 * the object that `member` is written in. A member of a named type says nothing
 * of the object: other values of that type have it too.
 */
function macroOfExportedObject(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  access: ts.PropertyAccessExpression,
  member: ts.Symbol,
  kind: MacroDefinition["kind"]
): MacroDefinition | undefined {
  const { text } = access.name;
  if (!macroIndex().objectMembers.has(text)) return undefined;
  const macroOf = ({ module, name }: ModuleExport) =>
    globalRegistry.getByModuleExport(module, `${name}.${text}`, kind);
  const named = typeChecker.getSymbolAtLocation(access.expression);
  for (const object of [named, objectWritingMember(typeChecker, member)]) {
    if (!object) continue;
    const [found] = exportsOf(typeChecker, object, (from) => !!macroOf(from));
    if (found) {
      const files = filesSaying(typeChecker, sourceFile, object, access.expression);
      return globalRegistry.copyFor(macroOf(found)!, files);
    }
  }
  return undefined;
}

/**
 * The variable that `member` is written at: in its value, or in its type in a
 * `.d.ts`. None when it is also written elsewhere, as for `flag ? config : own`.
 */
function objectWritingMember(
  typeChecker: ts.TypeChecker,
  member: ts.Symbol
): ts.Symbol | undefined {
  const [variable, ...others] = new Set((member.getDeclarations() ?? []).map(variableWriting));
  return variable && others.length === 0
    ? typeChecker.getSymbolAtLocation(variable.name)
    : undefined;
}

function variableWriting({ parent: owner }: ts.Declaration): ts.VariableDeclaration | undefined {
  if (!ts.isObjectLiteralExpression(owner) && !ts.isTypeLiteralNode(owner)) return undefined;
  let { parent } = owner;
  while (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) parent = parent.parent;
  return ts.isVariableDeclaration(parent) ? parent : undefined;
}

/** Does `sourceFile` import `mod` (or a subpath of it)? `wildcard` also accepts {@link moduleMatchesMacro}. */
function fileImports(sourceFile: ts.SourceFile, mod: string, wildcard: boolean): boolean {
  return sourceFile.statements.some((stmt) => {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return false;
    const spec = stmt.moduleSpecifier.text;
    if (spec === mod || spec.startsWith(mod + "/")) return true;
    return wildcard && moduleMatchesMacro(spec, mod);
  });
}

/**
 * Bare-name lookup for call sites that have a name but no import binding to
 * resolve: `@derive(...)` argument names, JSDoc macro tags, decorator and
 * expand-order fallbacks.
 *
 * One macro of that name: it (exactly the pre-PEP-060 behaviour). Several
 * (different modules): the one whose module `sourceFile` imports — exactly,
 * then through the `typesugar` family wildcard; if that leaves a tie, none,
 * with a warning.
 */
export function lookupMacroByName(
  sourceFile: ts.SourceFile | undefined,
  name: string,
  kind: MacroDefinition["kind"]
): MacroDefinition | undefined {
  const candidates = candidatesFor(name, kind);
  if (candidates.length <= 1) return copySeenBy(sourceFile, candidates[0]);
  const scoped = candidates.filter((m) => m.module !== undefined);
  if (sourceFile) {
    for (const wildcard of [false, true]) {
      const imported = scoped.filter((m) => fileImports(sourceFile, m.module!, wildcard));
      if (imported.length === 1) return copySeenBy(sourceFile, imported[0]);
      if (imported.length > 1) {
        warnAmbiguous(sourceFile, name, kind, imported, "this file imports more than one of them");
        return undefined;
      }
    }
  }
  warnAmbiguous(sourceFile, name, kind, scoped, "this file imports none of them");
  return undefined;
}

// ---------------------------------------------------------------------------
// Symbol-to-macro resolution
// ---------------------------------------------------------------------------

interface MacroIndex {
  /** The modules that offer macros. */
  readonly modules: ReadonlySet<string>;
  /** The names of macros that are members of an exported object: `when`, of `config.when`. */
  readonly objectMembers: ReadonlySet<string>;
}

/**
 * {@link macroIndex}'s answer, and what it was built from: the registry's
 * `version` (bumped by every register/clear), or -- for a `globalRegistry`
 * from an older @typesugar/core copy sharing the `globalThis` slot, which has
 * no `version` -- the registry's length and its last macro, so a `clear()`
 * followed by re-registering the same NUMBER of different macros is still seen.
 */
let macroIndexCache:
  | { version: number | undefined; size: number; last: unknown; index: MacroIndex }
  | undefined;

/** Of the registered macros. Memoised, so the hot path does not copy the registry per call. */
function macroIndex(): MacroIndex {
  const version = (globalRegistry as { version?: unknown }).version;
  if (typeof version === "number") {
    if (macroIndexCache?.version !== version) {
      const index = indexOf(globalRegistry.getAll());
      macroIndexCache = { version, size: -1, last: undefined, index };
    }
    return macroIndexCache.index;
  }
  const all = globalRegistry.getAll();
  const last = all[all.length - 1];
  if (
    !macroIndexCache ||
    macroIndexCache.version !== undefined ||
    macroIndexCache.size !== all.length ||
    macroIndexCache.last !== last
  ) {
    macroIndexCache = { version: undefined, size: all.length, last, index: indexOf(all) };
  }
  return macroIndexCache.index;
}

function indexOf(all: readonly MacroDefinition[]): MacroIndex {
  const modules = new Set<string>();
  const objectMembers = new Set<string>();
  for (const { module, name } of all) {
    if (module) modules.add(module);
    const dot = name.lastIndexOf(".");
    if (dot >= 0) objectMembers.add(name.slice(dot + 1));
  }
  return { modules, objectMembers };
}

/**
 * Whether a module specifier (as returned by `resolveModuleSpecifier`) is a
 * macro-providing module: `typesugar`, any `@typesugar/*` package, or a
 * module some registered macro declares as its `module` (third-party macro
 * packages). An arbitrary `node_modules` package (rxjs, lodash, ...) is not,
 * so a declaration living there must not enable the name-based fallback
 * (deep-review core #2: `obs.pipe(...)` on an rxjs Observable was expanded as
 * the `pipe` macro whenever the file imported `pipe`).
 */
export function isMacroModuleSpecifier(spec: string): boolean {
  return spec === "typesugar" || spec.startsWith("@typesugar/") || macroIndex().modules.has(spec);
}

/** Does this declaration import typesugar, or a module that provides macros? */
export function isMacroModuleImport(decl: ts.ImportDeclaration): boolean {
  if (!ts.isStringLiteral(decl.moduleSpecifier)) return false;
  const spec = decl.moduleSpecifier.text;
  return spec.startsWith("typesugar/") || isMacroModuleSpecifier(spec);
}

/**
 * Core symbol resolution: follow aliases to find the original declaration,
 * then check if it comes from a known macro module, and which version of it.
 * `on` is what the name is written on, as in `ns.which`.
 */
export function resolveSymbolToMacro(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbol: ts.Symbol,
  macroName: string,
  kind: MacroDefinition["kind"],
  on?: ts.Expression
): MacroDefinition | undefined {
  const macro = macroOfSymbol(typeChecker, sourceFile, symbol, macroName, kind);
  return macro && globalRegistry.copyFor(macro, filesSaying(typeChecker, sourceFile, symbol, on));
}

/** {@link resolveSymbolToMacro}, whichever version of the macro. */
function macroOfSymbol(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbol: ts.Symbol,
  macroName: string,
  kind: MacroDefinition["kind"]
): MacroDefinition | undefined {
  // Whether the REFERENCE ITSELF was brought into scope via an explicit
  // import (an alias symbol) -- computed before following the alias, since
  // that's the one signal that reliably means "the user wrote an import
  // statement for this name," regardless of which file(s) the aliased
  // target's own declarations happen to live in (a plain relative-path
  // import from an in-repo module is exactly as import-worthy as one from
  // a recognized @typesugar/* package).
  const wasImported = (symbol.flags & ts.SymbolFlags.Alias) !== 0;

  let resolved = symbol;
  if (resolved.flags & ts.SymbolFlags.Alias) {
    try {
      resolved = typeChecker.getAliasedSymbol(resolved);
    } catch {
      // TypeChecker.getAliasedSymbol can throw for unresolvable import aliases
    }
  }

  // A method or a property is nothing that a module exports, whatever its name.
  const { Function, Variable, Class, Interface, TypeAlias } = ts.SymbolFlags;
  const isExportable =
    (resolved.flags & (Function | Variable | Class | Interface | TypeAlias)) !== 0;
  const files = declaringFiles(resolved);
  // Nor is a global of TypeScript's library, such as `Array`, to which a package may add members.
  if (!wasImported && (!isExportable || files.some(isDefaultLibFile))) return undefined;
  // Asked only where a macro is found: it reads the declarations (PEP-072).
  const isExported = () => wasImported || !!resolved.getDeclarations()?.some(isModuleExport);

  if (files.length === 0) {
    // Under `moduleResolution: node10` typesugar's own re-exports lead nowhere.
    return (
      fallbackNameLookupWithImports(sourceFile, macroName, kind) ??
      macroReexportedAs(typeChecker, sourceFile, symbol, macroName, kind, [])
    );
  }

  // Track whether we found any declaration resolving to a recognized
  // @typesugar/* package path.
  let foundModuleDecl = false;
  // The modules the checker says the reference is declared in: the macro
  // identity (module, export name) is looked up there first, and they break
  // a tie between several modules' same-named macros in the fallback.
  const declaringModules: string[] = [];

  for (const { fileName } of files) {
    const moduleSpecifier = resolveModuleSpecifier(fileName);
    if (moduleSpecifier) {
      declaringModules.push(moduleSpecifier);
      if (isMacroModuleSpecifier(moduleSpecifier)) {
        foundModuleDecl = true;
      }
      const exportName = resolved.name;
      const macro = globalRegistry.getByModuleExport(moduleSpecifier, exportName, kind);
      if (macro && macro.kind === kind && isExported()) {
        return macro;
      }
      if (exportName !== macroName && !isRenamedImport(symbol)) {
        const macroByName = globalRegistry.getByModuleExport(moduleSpecifier, macroName, kind);
        if (macroByName && macroByName.kind === kind && isExported()) {
          return macroByName;
        }
      }
    }
  }

  // Fall back to name-based lookup only when either (a) some declaration
  // resolves to a recognized package path, or (b) the reference itself was
  // an explicit import -- even one from a plain relative-path module that
  // isn't a recognized @typesugar/* package (e.g. a project's own in-repo
  // macro helper file). A symbol that is NEITHER aliased NOR from a
  // recognized module is a true local/ambient/merged declaration that
  // happens to share a name with a macro - do NOT fall back to import
  // lookup. This prevents `Show.summon(...)` from matching the global
  // `summon` macro when `Show` is a local companion object, and also
  // covers declarations merged/split across multiple files with no import
  // connecting them to the reference site at all.
  if ((!foundModuleDecl && !wasImported) || !isExported()) {
    return undefined;
  }

  const byLocalName = fallbackNameLookupWithImports(sourceFile, macroName, kind, declaringModules);
  if (byLocalName) return byLocalName;

  const originalName = resolved.name;
  if (originalName !== macroName) {
    const byOriginalName = fallbackNameLookupWithImports(
      sourceFile,
      originalName,
      kind,
      declaringModules
    );
    if (byOriginalName) return byOriginalName;
  }

  return macroReexportedAs(typeChecker, sourceFile, symbol, macroName, kind, declaringModules);
}

/**
 * The macro of a name no import of this file binds to a package: it is reached
 * through a namespace (`T.summon`) or a project file that re-exports it, and
 * means what importing it from the package that exports it means.
 *
 * `declaringModules` is where the checker says it is declared. A package that
 * declares neither the macro nor typesugar's stubs has a function of its own
 * under that name (`@typesugar/fp`'s `pipe`), which stays a call.
 */
function macroReexportedAs(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbol: ts.Symbol,
  macroName: string,
  kind: MacroDefinition["kind"],
  declaringModules: readonly string[]
): MacroDefinition | undefined {
  const declaredFor = (m: MacroDefinition): boolean =>
    declaringModules.length === 0 ||
    declaringModules.some((d) => d === m.module || STUB_PACKAGES.has(d));
  const candidatesOf = (from: ModuleExport) => candidatesFor(from.name, kind).filter(declaredFor);
  const mayBeMacro = (from: ModuleExport) =>
    candidatesOf(from).length > 0 ||
    globalRegistry.getByModuleExport(from.module, from.name, kind) !== undefined;
  for (const from of packageExportsOf(typeChecker, sourceFile, symbol, mayBeMacro)) {
    const candidates = candidatesOf(from);
    const found = macroImportedFrom(
      sourceFile,
      macroName,
      kind,
      from,
      candidates,
      declaringModules
    );
    if (found !== undefined) return found ?? undefined;
  }
  return undefined;
}

/**
 * The packages that declare the functions typesugar's own macros are called by
 * (`@typesugar/testing` declares its own `staticAssert` and `typeInfo`).
 */
const STUB_PACKAGES: ReadonlySet<string> = new Set([
  "typesugar",
  "@typesugar/macros",
  "@typesugar/testing",
]);

/**
 * Per program, per SourceFile: is the file the program's own copy? Keyed by
 * program too: a SourceFile object is reused across programs (watch mode and
 * the language service hand an unchanged file to the next program), and its
 * verdict for one program says nothing about the next.
 */
const boundInProgram = new WeakMap<ts.Program, WeakMap<ts.SourceFile, boolean>>();

/**
 * Is `node` part of a SourceFile the program's checker has bound (the
 * program's own copy)? A detached `ts.createSourceFile` copy with the same
 * name is not, and the checker must not be called on its nodes.
 */
export function isNodeInProgram(program: ts.Program, node: ts.Node): boolean {
  const sf = node.getSourceFile();
  if (!sf) return false;
  let byFile = boundInProgram.get(program);
  if (!byFile) boundInProgram.set(program, (byFile = new WeakMap()));
  let bound = byFile.get(sf);
  if (bound === undefined) {
    bound = program.getSourceFile(sf.fileName) === sf;
    byFile.set(sf, bound);
  }
  return bound;
}

const symbolCacheIds = new WeakMap<ts.Symbol, number>();
let nextSymbolCacheId = 1;

/**
 * Does `e` start a chain that a macro takes, as `match(x)` does before `.case(p)`? It is no
 * value then that an extension can be called on. What another macro makes is one:
 * `comptime(() => "a").shown()`.
 */
export function startsMacroChain(
  { program, typeChecker }: { readonly program: ts.Program; readonly typeChecker: ts.TypeChecker },
  e: ts.Expression,
  resolve: (callee: ts.Expression, name: string) => MacroDefinition | undefined
): boolean {
  if (!ts.isCallExpression(e)) return false;
  const { expression: callee } = e;
  let name: string | undefined;
  if (ts.isIdentifier(callee)) name = callee.text;
  // `std.match(x)`, and not a method of a value.
  else if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    !isSyntheticNode(callee.expression) &&
    isNodeInProgram(program, callee.expression)
  ) {
    let on = typeChecker.getSymbolAtLocation(callee.expression);
    if (on && on.flags & ts.SymbolFlags.Alias) on = typeChecker.getAliasedSymbol(on);
    if (on && on.flags & ts.SymbolFlags.Module) name = callee.name.text;
  }
  const macro = name === undefined ? undefined : resolve(callee, name);
  return macro?.kind === "expression" && !!macro.chainable;
}

/** A stable, unique-per-symbol-object id for cache keys. */
function symbolCacheId(symbol: ts.Symbol): number {
  let id = symbolCacheIds.get(symbol);
  if (id === undefined) {
    id = nextSymbolCacheId++;
    symbolCacheIds.set(symbol, id);
  }
  return id;
}

export function resolveMacroFromSymbol(
  typeChecker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  symbolMacroCache: Map<string, MacroDefinition | null>,
  node: ts.Node,
  macroName: string,
  kind: MacroDefinition["kind"],
  onMacroImport?: (symbol: ts.Symbol) => void,
  program?: ts.Program
): MacroDefinition | undefined {
  // An import brings in a name, never a member: `x.assert` is not the `assert` a file imports.
  // (`extend(x).assert()` asks with the `x.assert` it becomes, which the checker doesn't know.)
  const byImport = () =>
    ts.isPropertyAccessExpression(node)
      ? undefined
      : fallbackNameLookupWithImports(sourceFile, macroName, kind);
  // A macro-generated node is outside the checker's contract (CLAUDE.md):
  // resolve it by name + the file's imports without asking the checker.
  // So is a node of a SourceFile that is not the program's own (bound) copy
  // -- e.g. the detached copy packages/transformer's pipeline makes when the
  // preprocessed text differs: the checker throws on it ("reading 'members'").
  if (isSyntheticNode(node) || (program && !isNodeInProgram(program, node))) {
    return byImport();
  }
  if (!globalRegistry.hasKind(kind)) return undefined;
  // What the file declares itself can only be the macro that this file defines, by its own name.
  if (isDeclaredHere(node) && (isLocalVariable(node) || !isMacroNameRegistered(macroName, kind))) {
    return undefined;
  }
  let symbol: ts.Symbol | undefined;
  try {
    symbol = typeChecker.getSymbolAtLocation(node);
  } catch (e) {
    // Degrade to name-based lookup, but leave a visible trace.
    console.warn(
      `[typesugar] symbol lookup for '${macroName}' in ${sourceFile.fileName} failed ` +
        `(${e instanceof Error ? e.message : String(e)}); resolving by name and imports instead`
    );
    return byImport();
  }
  if (!symbol) {
    return byImport();
  }

  if (ts.isPropertyAccessExpression(node)) {
    const macro = macroOfExportedObject(typeChecker, sourceFile, node, symbol, kind);
    if (macro) {
      if (onMacroImport) recordNamespaceQualifier(typeChecker, node, onMacroImport);
      return macro;
    }
  }

  // Key by symbol AND kind: callers probe the same symbol under several kinds
  // (a tagged template is tried as "tagged-template", then as "expression"), and a
  // miss cached for one kind must not hide a hit for another.
  //
  // Also key by macroName and by OUR OWN per-symbol id: the checker's internal
  // `symbol.id` is 0 until something asks for it, and every unresolved name
  // shares the checker's single `unknownSymbol` — so `Nullable<string>` and
  // `Readonly<{a:1}>` used to share one cache slot, and the second was
  // expanded by the first's macro (docs review W#23).
  //
  // And by what the name is written on, if a module exports it: two namespaces may lead to two
  // versions of one macro.
  const { Property, Method, Accessor } = ts.SymbolFlags;
  const isMember = (symbol.flags & (Property | Method | Accessor)) !== 0;
  const on = ts.isPropertyAccessExpression(node) && !isMember ? node.expression : undefined;
  const written = on ? safeGetNodeText(on, sourceFile) : "";
  const cacheKey = `${symbolCacheId(symbol)}:${kind}:${macroName}:${written}`;
  if (symbolMacroCache.has(cacheKey)) {
    const cached = symbolMacroCache.get(cacheKey) ?? undefined;
    if (cached && onMacroImport) recordNamespaceQualifier(typeChecker, node, onMacroImport);
    return cached;
  }

  const result = resolveSymbolToMacro(typeChecker, sourceFile, symbol, macroName, kind, on);

  symbolMacroCache.set(cacheKey, result ?? null);

  if (result && onMacroImport) {
    onMacroImport(symbol);
    recordNamespaceQualifier(typeChecker, node, onMacroImport);
  }

  return result;
}

/**
 * For a macro reached through a namespace import (`std.match`), record the
 * namespace binding too: the callee's own symbol is the module's export,
 * which no import of this file declares, so cleanupMacroImports kept
 * `import * as std` after every use expanded. Called on cache hits as well:
 * the export's symbol (the cache key) is shared by every file that imports
 * it. recordMacroImport only acts on import declarations, and the cleanup
 * keeps the import while the namespace is still referenced.
 */
function recordNamespaceQualifier(
  typeChecker: ts.TypeChecker,
  node: ts.Node,
  onMacroImport: (symbol: ts.Symbol) => void
): void {
  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return;
  let qualifier: ts.Symbol | undefined;
  try {
    qualifier = typeChecker.getSymbolAtLocation(node.expression);
  } catch (e) {
    console.warn(
      `[typesugar] symbol lookup for '${node.expression.text}' failed ` +
        `(${e instanceof Error ? e.message : String(e)}); its import is kept`
    );
    return;
  }
  if (qualifier) onMacroImport(qualifier);
}

// ---------------------------------------------------------------------------
// Extension-related helpers
// ---------------------------------------------------------------------------
//
// The provider decision lives in @typesugar/macros (extension-imports.ts),
// shared with the ExtensionMethodCall diagnostic suppression rule so the
// rule hides TS2339 exactly when this rewrite happens.

export { checkImportedSymbolForExtension, isGlobalAugmentationStub } from "@typesugar/macros";

/** The shared decision's environment for this transform: its checker, program and warnings. */
export function extensionImportEnv(ctx: MacroContextImpl): ExtensionImportEnv {
  return {
    checker: ctx.typeChecker,
    program: ctx.program,
    sourceFile: ctx.sourceFile,
    warn: (node, message) => ctx.reportWarning(node, message),
  };
}

// receiverMatchesFirstParam lives in @typesugar/core (shared with the
// ExtensionMethodCall suppression rule); re-exported for this package's users.
export { receiverMatchesFirstParam };

/**
 * Scan imports for a matching extension method (findImportedExtensionMatches,
 * the decision the ExtensionMethodCall rule shares), and report an ambiguity.
 */
export function scanImportsForExtension(
  ctx: MacroContextImpl,
  sourceFile: ts.SourceFile,
  methodName: string,
  receiverType: ts.Type,
  node?: ts.Node,
  argumentCount?: number
): StandaloneExtensionInfo | undefined {
  if (!sourceFile || !sourceFile.statements) {
    return undefined;
  }

  const matches = findImportedExtensionMatches(
    { ...extensionImportEnv(ctx), sourceFile },
    methodName,
    receiverType,
    argumentCount
  );

  // The same export reached two ways (`import { head }` and `import * as std`
  // from one module) is one extension, not an ambiguity: the bare name wins
  // (chooseExtensionMatch, shared with the ExtensionImport rule).
  const { match, ambiguous } = chooseExtensionMatch(matches);
  if (!match) return undefined;
  if (!ambiguous) return match.ext;

  const typeName = ctx.typeChecker.typeToString(receiverType);
  const names = matches.map(({ ext }) =>
    ext.qualifier ? `${ext.qualifier}.${methodName}` : methodName
  );
  const sources = matches
    .map(({ importSource }, i) => `  - ${names[i]} (from "${importSource}")`)
    .join("\n");

  const errorMessage =
    `Ambiguous extension method '${methodName}' for type '${typeName}'. ` +
    `Multiple extensions match:\n${sources}\n` +
    `Call the one you mean by name (${names[0]}(...)), or import only one of them.`;

  if (node) {
    ctx.reportError(node, errorMessage);
  }

  return match.ext;
}

/**
 * Warn on each JSDoc `@extension` tag on an import of `ctx.sourceFile` that
 * did nothing (PEP-064): no extension call the rewrite emitted in this file
 * went through a member of that import. `usedQualifiers` is what the rewrite
 * recorded as it went (live same-pass state), so this runs after the whole
 * file has been visited.
 */
export function reportInactiveExtensionImportTags(
  ctx: MacroContextImpl,
  usedQualifiers: ReadonlySet<string>
): void {
  for (const tag of inactiveExtensionImportTags(ctx.sourceFile, usedQualifiers)) {
    ctx.reportWarning(
      tag,
      "This @extension tag has no effect: no method call in this file uses a member of " +
        "this import as an extension. The tag lets an imported object or namespace supply " +
        "extension methods; a function named after the method needs no tag."
    );
  }
}
