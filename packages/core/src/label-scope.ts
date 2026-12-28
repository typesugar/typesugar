/**
 * What each label means in a file (PEP-066 §6).
 *
 * A label macro's labels are exports of its syntax module (`let`, `seq`,
 * `requires`, ...), and a file brings a label into scope by importing it:
 *
 * - by name, renameable: `import { seq as doSeq } from "@typesugar/std/syntax/do"`
 *   makes `doSeq:` the label in this file;
 * - all at once, under their own names, with a side-effect import of the
 *   syntax module: `import "@typesugar/std/syntax/do"`. This is the one place
 *   a file gets names it didn't list (CLAUDE.md, "What a name means in a
 *   file"): label syntax is used as a set (`seq:` with `yield:`), and some
 *   labels are reserved words that cannot be imported under their own name
 *   (`import { let }` is a syntax error in a module).
 *
 * A named import beats a side-effect import of the same label. Two
 * side-effect imports offering the same label from different macros are an
 * error in that file, and the label is left unbound. A continuation label
 * (`yield:`) belongs to its main label's macro; one that another bound macro
 * uses as its own label is an error. Nothing is checked across files.
 *
 * Resolution goes through the checker: an import is followed along its alias
 * chain (re-exports included, so `@typesugar/effect/syntax/do` re-exporting
 * std's labels is the same macro) to an export, declared in a syntax module,
 * whose (package, name) is a registered label (`MacroRegistry.getLabelMacro`). Where the checker cannot
 * resolve the import (in-memory hosts, a module that is not in the program),
 * the exact specifier is matched against each macro's `syntaxModule`.
 *
 * Shape (CLAUDE.md, "Resolving things a macro just generated"): derived from
 * the file's import declarations, which no macro synthesizes, and from the
 * registry, which is filled before the pass; recomputed per scan, with the
 * per-module export lists cached by module SourceFile, registry version and
 * what the loader finds for the import.
 */

import * as ts from "typescript";
import { declaringFiles, fileOfModule } from "./checker-internals.js";
import { filesOfImport, filesOfSideEffectImport } from "./import-steps.js";
import { globalRegistry } from "./registry.js";
import { labelsOfMacro, type LabelMacro, type MacroRegistry } from "./types.js";
import { packageNameOfSourceFile } from "./typeclass-ref.js";

/**
 * Where an import is in its file: the start (after trivia) and end of the
 * declaration or specifier. Label tables live in the process-wide resolution
 * scope, so they hold positions, never AST nodes: a node reaches its
 * program's symbols and checker state, and one held per file name would
 * keep every program a file was ever scanned in alive.
 */
export interface ImportSpan {
  start: number;
  end: number;
}

/** The span of `node` in `sourceFile`. */
export function importSpanOf(node: ts.Node, sourceFile: ts.SourceFile): ImportSpan {
  return { start: node.getStart(sourceFile), end: node.end };
}

/** One label in scope in a file. */
export interface LabelBinding {
  /** The label as written in this file (`doSeq` for `import { seq as doSeq }`). */
  label: string;
  /** The macro the label belongs to. */
  macro: LabelMacro;
  /** The label's own name, as its syntax module exports it (`let`). */
  exportName: string;
  /** How the file brought it into scope. */
  via: "named" | "side-effect";
  /** The import declaration that brought it in. */
  declarationSpan: ImportSpan;
  /** The import specifier, for a named import. */
  specifierSpan?: ImportSpan;
}

/** A problem with a file's label imports, reported as an error in that file. */
export interface LabelScopeProblem {
  /** The import declaration (or specifier) the problem is reported at. */
  span: ImportSpan;
  message: string;
}

/** Every label in scope in a file, and any problems with its label imports. */
export interface FileLabelScope {
  bindings: ReadonlyMap<string, LabelBinding>;
  problems: readonly LabelScopeProblem[];
}

export const EMPTY_LABEL_SCOPE: FileLabelScope = { bindings: new Map(), problems: [] };

/** A label found for an import: the macro and the label's own name. */
interface FoundLabel {
  macro: LabelMacro;
  exportName: string;
}

/**
 * Follow `start` along its alias chain (import → re-export → export) to the
 * first export whose (package, exported name) is a registered label. Import
 * declarations are skipped: the name a file imports under is its own choice
 * and identifies nothing.
 *
 * `from` is what imports it: the file that names the label, or the specifier of a side-effect import.
 */
function labelAlongAliasChain(
  checker: ts.TypeChecker,
  start: ts.Symbol,
  registry: MacroRegistry,
  from: ts.SourceFile | ts.StringLiteral
): FoundLabel | undefined {
  const files = () =>
    ts.isSourceFile(from)
      ? filesOfImport(checker, from, start)
      : filesOfSideEffectImport(checker, from, start);
  const seen = new Set<ts.Symbol>();
  let symbol: ts.Symbol | undefined = start;
  while (symbol && !seen.has(symbol)) {
    seen.add(symbol);
    // A label is exported by a syntax module. Without this check any export
    // of the package under a label's name would match: `match` from
    // `@typesugar/std` (the expression macro) is not the `match:` label
    // `@typesugar/std/syntax/match` exports.
    const isFromSyntaxModule = declaringFiles(symbol).some(isSyntaxModule);
    for (const decl of (isFromSyntaxModule && symbol.declarations) || []) {
      if (
        ts.isImportSpecifier(decl) ||
        ts.isImportClause(decl) ||
        ts.isNamespaceImport(decl) ||
        ts.isImportEqualsDeclaration(decl)
      ) {
        continue;
      }
      const declFile = decl.getSourceFile();
      if (!isSyntaxModule(declFile)) continue;
      const pkg = packageNameOfSourceFile(declFile);
      if (!pkg) continue;
      const macro = registry.getLabelMacro(pkg, symbol.name, files());
      if (macro) return { macro, exportName: symbol.name };
    }
    if (!(symbol.flags & ts.SymbolFlags.Alias)) break;
    try {
      symbol = checker.getImmediateAliasedSymbol(symbol);
    } catch {
      // getImmediateAliasedSymbol can throw on an unresolvable alias.
      break;
    }
  }
  return undefined;
}

const syntaxModuleCache = new WeakMap<ts.SourceFile, boolean>();

/** Does the module carry a `@syntax-labels` marker (is it a syntax module)? Cached per file. */
function isSyntaxModule(moduleFile: ts.SourceFile): boolean {
  let result = syntaxModuleCache.get(moduleFile);
  if (result === undefined) {
    result =
      moduleFile.text.includes("@syntax-labels") &&
      moduleFile.statements.some((stmt) =>
        ts.getJSDocTags(stmt).some((tag) => tag.tagName.text === "syntax-labels")
      );
    syntaxModuleCache.set(moduleFile, result);
  }
  return result;
}

interface ModuleLabels {
  readonly registry: MacroRegistry;
  readonly version: number | undefined;
  /** What the loader finds for the import, which can decide the version of a label's macro. */
  readonly found: string | undefined;
  readonly labels: FoundLabel[] | undefined;
}

/**
 * Labels a syntax module exports, cached per checker, module file, registry version and what the
 * loader finds. Per checker, since they can come from other modules, by `export * from`.
 */
const syntaxModuleLabelCache = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, ModuleLabels>>();

/**
 * The labels a side-effect import of `moduleSpecifier` brings in through the
 * checker: every export of a syntax module that resolves to a label. Empty
 * when the module resolves but is not a syntax module. Undefined, so that the
 * exact specifier decides, when it does not resolve or is a syntax module that
 * exports no label (built before syntax modules exported their labels).
 */
function syntaxModuleLabels(
  checker: ts.TypeChecker,
  moduleSpecifier: ts.StringLiteral,
  registry: MacroRegistry
): FoundLabel[] | undefined {
  const moduleSymbol = checker.getSymbolAtLocation(moduleSpecifier);
  const moduleFile = fileOfModule(moduleSymbol);
  if (!moduleSymbol || !moduleFile) return undefined;
  if (!isSyntaxModule(moduleFile)) return [];

  const version = (registry as { version?: number }).version;
  let ofChecker = syntaxModuleLabelCache.get(checker);
  if (!ofChecker) syntaxModuleLabelCache.set(checker, (ofChecker = new WeakMap()));
  const cached = ofChecker.get(moduleFile);
  const { fileName } = moduleSpecifier.getSourceFile();
  const [found] = registry.filesFoundFor(moduleSpecifier.text, fileName);
  const isCurrent = cached?.registry === registry && cached.version === version;
  if (isCurrent && cached.found === found) return cached.labels;

  let labels: FoundLabel[] | undefined = [];
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const label = labelAlongAliasChain(checker, exported, registry, moduleSpecifier);
    if (label) labels.push(label);
  }
  if (labels.length === 0) labels = undefined;
  ofChecker.set(moduleFile, { registry, version, found, labels });
  return labels;
}

/** Does the module at `moduleSpecifier` export `macro`'s label `label` under that name? */
export function moduleExportsLabel(
  checker: ts.TypeChecker,
  moduleSpecifier: ts.Expression,
  macro: LabelMacro,
  label: string,
  registry: MacroRegistry = globalRegistry
): boolean {
  const module = checker.getSymbolAtLocation(moduleSpecifier);
  // Unresolved: its labels were read by the exact specifier, which has all of the macro's.
  if (!module || !ts.isStringLiteral(moduleSpecifier)) return true;
  const exported = checker.tryGetMemberInModuleExports(label, module);
  const found = exported && labelAlongAliasChain(checker, exported, registry, moduleSpecifier);
  return found?.macro === macro && found.exportName === label;
}

/**
 * The labels whose syntax module is exactly `specifier` (the resolution-free path). Nothing says
 * which version of the package is meant, so a label is the first one's.
 */
function labelsBySpecifier(specifier: string, registry: MacroRegistry): FoundLabel[] {
  const out: FoundLabel[] = [];
  for (const macro of registry.getLabelMacrosForSyntaxModule(specifier)) {
    for (const exportName of labelsOfMacro(macro)) {
      if (!out.some((label) => label.exportName === exportName)) out.push({ macro, exportName });
    }
  }
  return out;
}

/** "'@typesugar/std/syntax/do'" for a macro, else its name. */
function describeLabelMacro(macro: LabelMacro): string {
  return macro.syntaxModule ? `'${macro.syntaxModule}'` : `the macro '${macro.name}'`;
}

/**
 * Build a file's label table from its imports. `checker` must belong to the
 * program `sourceFile` is part of; without one, only the exact-specifier
 * path applies.
 */
export function computeFileLabelScope(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker | undefined,
  registry: MacroRegistry = globalRegistry
): FileLabelScope {
  const named = new Map<string, LabelBinding>();
  const sideEffect = new Map<string, LabelBinding[]>();

  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const specifier = stmt.moduleSpecifier.text;
    const clause = stmt.importClause;

    if (!clause) {
      // `import "<syntax module>"`: every label it exports, under its own name.
      // Where the module resolves, its own exports decide (as for the
      // operator and method markers); the specifier is only a fallback.
      const found =
        (checker && syntaxModuleLabels(checker, stmt.moduleSpecifier, registry)) ??
        labelsBySpecifier(specifier, registry);
      for (const { macro, exportName } of found) {
        const list = sideEffect.get(exportName) ?? [];
        if (list.some((b) => b.macro === macro)) continue;
        list.push({
          label: exportName,
          macro,
          exportName,
          via: "side-effect",
          declarationSpan: importSpanOf(stmt, sourceFile),
        });
        sideEffect.set(exportName, list);
      }
      continue;
    }

    if (clause.isTypeOnly) continue;
    const namedBindings = clause.namedBindings;
    if (!namedBindings || !ts.isNamedImports(namedBindings)) continue;
    for (const element of namedBindings.elements) {
      if (element.isTypeOnly) continue;
      const importedName = (element.propertyName ?? element.name).text;
      let found: FoundLabel | undefined;
      if (checker) {
        const symbol = checker.getSymbolAtLocation(element.name);
        if (symbol) found = labelAlongAliasChain(checker, symbol, registry, sourceFile);
      }
      if (!found && !(checker && syntaxModuleLabels(checker, stmt.moduleSpecifier, registry))) {
        found = labelsBySpecifier(specifier, registry).find((l) => l.exportName === importedName);
      }
      if (!found) continue;
      named.set(element.name.text, {
        label: element.name.text,
        macro: found.macro,
        exportName: found.exportName,
        via: "named",
        declarationSpan: importSpanOf(stmt, sourceFile),
        specifierSpan: importSpanOf(element, sourceFile),
      });
    }
  }

  const bindings = new Map<string, LabelBinding>(named);
  const problems: LabelScopeProblem[] = [];

  for (const [label, offers] of sideEffect) {
    if (named.has(label)) continue; // a named import beats a side-effect one
    if (offers.length === 1) {
      bindings.set(label, offers[0]);
      continue;
    }
    problems.push({
      span: offers[1].declarationSpan,
      message:
        `The label '${label}:' is offered by ${offers.map((b) => describeLabelMacro(b.macro)).join(" and ")}, ` +
        `which this file both imports, so it is left unexpanded. Import it by name from the ` +
        `one you mean, and rename the other if you need both ` +
        `(\`import { ${label} as other${label[0].toUpperCase()}${label.slice(1)} } from ...\`).`,
    });
  }

  for (const binding of bindings.values()) {
    if (binding.macro.kind !== "labeled-block") continue;
    for (const continuation of binding.macro.continuationLabels ?? []) {
      const other = bindings.get(continuation);
      if (!other || other.macro === binding.macro) continue;
      problems.push({
        span: other.specifierSpan ?? other.declarationSpan,
        message:
          `'${continuation}:' is both a continuation of '${binding.label}:' ` +
          `(${describeLabelMacro(binding.macro)}) and a label this file imports from ` +
          `${describeLabelMacro(other.macro)}. Rename the import ` +
          `(\`import { ${other.exportName} as ... }\`) so each label means one thing.`,
      });
    }
  }

  return { bindings, problems };
}
