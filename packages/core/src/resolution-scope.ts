/**
 * Resolution Scope Tracking
 *
 * Tracks which typeclasses and extensions are "in scope" for a given file:
 * the typeclasses it defines, and the operator / method / label syntax its
 * `@syntax-*` marker imports activate (PEP-052).
 *
 * Each file's scope still records the configured `resolution.mode`, but
 * nothing reads it: there are no "automatic" or "explicit" modes and no prelude.
 */

import { sharedAcrossBuilds } from "./shared-state.js";
import * as ts from "typescript";
import { config, ResolutionMode } from "./config.js";
import { getSyntaxMarkerFallback } from "./syntax-marker-fallback.js";
import { isSyntheticNode } from "./ast-utils.js";
import {
  TypeclassRefSet,
  isDeclaredOnlyInDefaultLib,
  typeclassRefOfSymbol,
  type TypeclassRef,
} from "./typeclass-ref.js";
import type { MacroDefinitionBase } from "./types.js";
import {
  computeFileLabelScope,
  EMPTY_LABEL_SCOPE,
  type FileLabelScope,
  type LabelBinding,
  type LabelScopeProblem,
} from "./label-scope.js";

/**
 * The features a `"use no typesugar <feature>"` directive or a
 * `// @ts-no-typesugar <feature>` comment can turn off. Each one is checked by
 * the dispatch that implements it; docs/guides/opt-out.md has the table.
 *
 * - `macros`: expression, attribute, tagged-template, type and labeled-block macros;
 * - `derive`: `@derive(...)`, as a decorator or a JSDoc tag;
 * - `extensions`: extension methods and typeclass method sugar (`a.equals(b)`);
 * - `typeclasses`: the macros that declare `optOutFeature: "typeclasses"`
 *   (`@typeclass`, `@impl`/`@instance`, `summon`, `summonAll`);
 * - `operators`: typeclass operator rewriting (`a === b` → `eq.equals(a, b)`).
 */
export type OptOutFeature = "macros" | "derive" | "extensions" | "typeclasses" | "operators";

/** Every {@link OptOutFeature}, in the order the guide lists them. */
export const OPT_OUT_FEATURES: readonly OptOutFeature[] = [
  "macros",
  "derive",
  "extensions",
  "typeclasses",
  "operators",
];

function isOptOutFeature(word: string): word is OptOutFeature {
  return (OPT_OUT_FEATURES as readonly string[]).includes(word);
}

/** A `@syntax-operators`/`@syntax-methods` tag whose typeclass name means no type in its module. */
export interface UnresolvedSyntaxMarker {
  /** The import of the marker module, in the importing file. */
  readonly importDeclaration: ts.ImportDeclaration;
  readonly tag: "syntax-operators" | "syntax-methods";
  readonly name: string;
  /**
   * `"unresolved"`: the name means no type in the marker module, so the tag
   * activates nothing. `"export-declaration"`: the tag is on an
   * `export … from` statement of a source file; it activates here, but a
   * `.d.ts` bundler drops comments on such statements, so the published
   * marker would activate nothing.
   */
  readonly reason: "unresolved" | "export-declaration";
}

/**
 * Resolution scope for a single file.
 */
export interface FileResolutionScope {
  /** The file path */
  fileName: string;
  /** The resolution mode for this file */
  mode: ResolutionMode;
  /** Typeclasses defined in this file (via @typeclass) — always in scope */
  definedTypeclasses: TypeclassRefSet;
  /** Whether this file has a "use no typesugar" directive */
  optedOut: boolean;
  /** Specific features opted out of */
  optedOutFeatures: Set<OptOutFeature>;
  /** Whether this file has a "use extension" directive */
  hasUseExtension: boolean;
  /**
   * Typeclasses whose OPERATOR syntax (tier 3) is activated in this file, via a
   * side-effect import of a module carrying a `@syntax-operators <TC>` marker
   * (PEP-052). `a === b` only rewrites when its typeclass is in this set.
   * Operators imply methods, so an entry here is also added to
   * {@link activatedMethodSyntax}. By declaration: the marker's `<TC>` is
   * resolved in the marker module (PEP-060 item 13).
   */
  activatedOperatorSyntax: TypeclassRefSet;
  /**
   * Typeclasses whose METHOD syntax (tier 2) is activated in this file, via a
   * side-effect import of a module carrying a `@syntax-methods <TC>` (or the
   * louder `@syntax-operators <TC>`) marker (PEP-052). `a.eq(b)` only resolves
   * when its typeclass is in this set.
   */
  activatedMethodSyntax: TypeclassRefSet;
  /**
   * Marker tags whose typeclass name means no type in the marker module: they
   * activate nothing, and the transformer warns at the import.
   */
  unresolvedSyntaxMarkers: UnresolvedSyntaxMarker[];
  /**
   * The labels in scope in this file and the macro each means, built from the
   * file's imports (PEP-066 §6, `label-scope.ts`). A `let: { ... }` block only
   * expands when `let` is bound here.
   */
  labels: FileLabelScope;
}

/**
 * Global scope tracker for all files being processed.
 */
export class ResolutionScopeTracker {
  /** `fileScopes` may be a store shared with another build (globalResolutionScope). */
  constructor(private readonly fileScopes = new Map<string, FileResolutionScope>()) {}

  /**
   * Get or create a resolution scope for a file.
   */
  getScope(fileName: string): FileResolutionScope {
    if (!this.fileScopes.has(fileName)) {
      this.fileScopes.set(fileName, {
        fileName,
        mode: config.getResolutionModeForFile(fileName),
        definedTypeclasses: new TypeclassRefSet(),
        optedOut: false,
        optedOutFeatures: new Set(),
        hasUseExtension: false,
        activatedOperatorSyntax: new TypeclassRefSet(),
        activatedMethodSyntax: new TypeclassRefSet(),
        unresolvedSyntaxMarkers: [],
        labels: EMPTY_LABEL_SCOPE,
      });
    }
    return this.fileScopes.get(fileName)!;
  }

  /**
   * Register a typeclass as defined in the current file.
   *
   * Typeclasses defined in a file are always in scope for that file,
   * regardless of resolution mode. You don't need to import what you define.
   */
  registerDefinedTypeclass(fileName: string, typeclass: TypeclassRef): void {
    const scope = this.getScope(fileName);
    scope.definedTypeclasses.add(typeclass);
  }

  /**
   * Activate operator syntax (tier 3) for a typeclass in a file (PEP-052).
   * Operators imply methods, so this also activates method syntax.
   */
  activateOperatorSyntax(fileName: string, typeclass: TypeclassRef): void {
    const scope = this.getScope(fileName);
    scope.activatedOperatorSyntax.add(typeclass);
    scope.activatedMethodSyntax.add(typeclass);
  }

  /**
   * Activate method syntax (tier 2) for a typeclass in a file (PEP-052).
   */
  activateMethodSyntax(fileName: string, typeclass: TypeclassRef): void {
    const scope = this.getScope(fileName);
    scope.activatedMethodSyntax.add(typeclass);
  }

  /** Record a file's label table (built by {@link scanImportsForScope}). */
  setLabelScope(fileName: string, labels: FileLabelScope): void {
    this.getScope(fileName).labels = labels;
  }

  /**
   * Whether a typeclass's operator syntax is activated in a file.
   * Respects file-level opt-out.
   */
  isOperatorSyntaxActivated(fileName: string, typeclass: TypeclassRef): boolean {
    const scope = this.getScope(fileName);
    if (scope.optedOut) return false;
    return scope.activatedOperatorSyntax.has(typeclass);
  }

  /**
   * Whether a typeclass's method syntax is activated in a file.
   * Respects file-level opt-out.
   */
  isMethodSyntaxActivated(fileName: string, typeclass: TypeclassRef): boolean {
    const scope = this.getScope(fileName);
    if (scope.optedOut) return false;
    return scope.activatedMethodSyntax.has(typeclass);
  }

  /**
   * The macro `label` means in a file, as the file's imports bind it
   * (PEP-066 §6); undefined when the file does not import that label, or
   * opted out of typesugar.
   */
  getLabelBinding(fileName: string, label: string): LabelBinding | undefined {
    const scope = this.getScope(fileName);
    if (scope.optedOut) return undefined;
    return scope.labels.bindings.get(label);
  }

  /** Every label in scope in a file (empty when the file opted out). */
  getLabelBindings(fileName: string): ReadonlyMap<string, LabelBinding> {
    const scope = this.getScope(fileName);
    return scope.optedOut ? EMPTY_LABEL_SCOPE.bindings : scope.labels.bindings;
  }

  /** Problems with a file's label imports (two offers of one label, ...). */
  getLabelProblems(fileName: string): readonly LabelScopeProblem[] {
    const scope = this.getScope(fileName);
    return scope.optedOut ? [] : scope.labels.problems;
  }

  /** Typeclasses defined in a file (via `@typeclass`) — always activated locally. */
  getDefinedTypeclasses(fileName: string): TypeclassRefSet {
    return this.getScope(fileName).definedTypeclasses;
  }

  /** All typeclasses with operator syntax activated in a file. */
  getActivatedOperatorSyntax(fileName: string): TypeclassRefSet {
    return this.getScope(fileName).activatedOperatorSyntax;
  }

  /** All typeclasses with method syntax activated in a file. */
  getActivatedMethodSyntax(fileName: string): TypeclassRefSet {
    return this.getScope(fileName).activatedMethodSyntax;
  }

  /** Marker tags in this file's imports that named no type (see {@link FileResolutionScope}). */
  getUnresolvedSyntaxMarkers(fileName: string): readonly UnresolvedSyntaxMarker[] {
    return this.getScope(fileName).unresolvedSyntaxMarkers;
  }

  /**
   * Set the opt-out status for a file.
   */
  setOptedOut(fileName: string, optedOut: boolean): void {
    const scope = this.getScope(fileName);
    scope.optedOut = optedOut;
  }

  /**
   * Add a specific feature to the opt-out list.
   */
  addOptedOutFeature(fileName: string, feature: OptOutFeature): void {
    const scope = this.getScope(fileName);
    scope.optedOutFeatures.add(feature);
  }

  /**
   * Check if a specific feature is opted out for a file.
   */
  isFeatureOptedOut(fileName: string, feature: OptOutFeature): boolean {
    const scope = this.getScope(fileName);
    return scope.optedOut || scope.optedOutFeatures.has(feature);
  }

  /**
   * Set whether a file has "use extension" directive.
   * When set, all exports from this file are treated as extension methods.
   */
  setHasUseExtension(fileName: string, hasUseExtension: boolean): void {
    const scope = this.getScope(fileName);
    scope.hasUseExtension = hasUseExtension;
  }

  /**
   * Check if a file has "use extension" directive.
   */
  hasUseExtension(fileName: string): boolean {
    const scope = this.getScope(fileName);
    return scope.hasUseExtension;
  }

  /**
   * Clear the scope for a file (e.g., when re-processing).
   */
  clearScope(fileName: string): void {
    this.fileScopes.delete(fileName);
  }

  /**
   * Clear all scopes.
   */
  reset(): void {
    this.fileScopes.clear();
  }
}

/**
 * Global resolution scope tracker instance. Shared by the CJS and ESM builds:
 * the transformer (ESM) fills it, and `isInOptedOutScope`/`isMacroOptedOut`,
 * which default to it, may be called from a `./macros` entry (CJS) (review of
 * #124).
 */
export const globalResolutionScope = new ResolutionScopeTracker(
  // Only the data is shared, not the instance: each build keeps its own
  // methods, so a version that adds one doesn't depend on the other's.
  // @2: a file's labels are a label table (PEP-066 §6), not activated names.
  sharedAcrossBuilds("resolutionFileScopes@2", () => new Map<string, FileResolutionScope>())
);

/**
 * Read PEP-052 operator/method syntax-activation markers from a module imported
 * by a side-effect (or any) import. A marker module is a tiny file whose first statement carries a
 * module-level JSDoc tag naming the typeclass it activates, e.g.:
 *
 * ```ts
 * // @typesugar/std/syntax/eq/ops
 * /** @syntax-operators Eq *\/
 * export const __typesugar_syntax_operators_Eq = true;
 * export type { Eq } from "../../typeclasses/index.js";
 * ```
 *
 * The typeclass name is resolved in the marker module (PEP-060 item 13): a
 * type it declares, imports or re-exports, followed to its declaration. A
 * name that means no type there activates nothing and is returned in
 * `unresolved`. Label syntax (`@syntax-labels`) is read by
 * `label-scope.ts` instead. `moduleFile` is undefined when the checker could
 * not resolve the import.
 */
interface SyntaxMarkers {
  moduleFile?: ts.SourceFile;
  operatorTCs: TypeclassRef[];
  methodTCs: TypeclassRef[];
  unresolved: Array<Omit<UnresolvedSyntaxMarker, "importDeclaration">>;
}

// Memoized per checker (symbols belong to one program's checker), then per
// resolved module SourceFile (marker modules are program-stable, and a large
// barrel/.d.ts would otherwise be re-scanned per importing file).
const markerCache = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, SyntaxMarkers>>();

/**
 * The typeclass `name` means in a marker module (the `<TC>` of a
 * `@syntax-operators <TC>` tag on `at`, a statement of that module): the
 * module's export of that name (a re-export binds no local name), else a local
 * or imported type, followed to its declaration. Exports come first because
 * `resolveName` falls through to globals: `export type { Range } from "./tc"`
 * must not resolve to lib.dom's `Range`. A name that means only a default-lib
 * global is unresolved.
 */
export function resolveMarkerTypeclass(
  checker: ts.TypeChecker,
  moduleSymbol: ts.Symbol,
  at: ts.Node,
  name: string
): TypeclassRef | undefined {
  const exported = checker.getExportsOfModule(moduleSymbol).find((e) => e.name === name);
  const sym =
    exported ?? checker.resolveName(name, at, ts.SymbolFlags.Type | ts.SymbolFlags.Alias, false);
  const ref = typeclassRefOfSymbol(checker, sym);
  return ref?.symbol && isDeclaredOnlyInDefaultLib(ref.symbol) ? undefined : ref;
}

function readSyntaxActivationMarkers(
  checker: ts.TypeChecker,
  moduleSpecifier: ts.Expression
): SyntaxMarkers {
  const empty: SyntaxMarkers = { operatorTCs: [], methodTCs: [], unresolved: [] };

  // Resolve the imported module via the checker (respects the program's module
  // resolution — works for on-disk and virtual/in-memory hosts alike).
  const moduleSymbol = checker.getSymbolAtLocation(moduleSpecifier);
  const moduleFile = moduleSymbol?.declarations?.find((d): d is ts.SourceFile =>
    ts.isSourceFile(d)
  );
  if (!moduleSymbol || !moduleFile) return empty;

  let perChecker = markerCache.get(checker);
  if (!perChecker) markerCache.set(checker, (perChecker = new WeakMap()));
  const cached = perChecker.get(moduleFile);
  if (cached) return cached;

  // The marker JSDoc is attached to an exported declaration in the module (a real
  // declaration rather than a bare `export {}`, so it survives `.d.ts` bundling).
  // Scan every top-level statement so we don't depend on declaration ordering in
  // the generated declaration file.
  const result: SyntaxMarkers = { ...empty, moduleFile, operatorTCs: [], methodTCs: [] };
  for (const stmt of moduleFile.statements) {
    for (const tag of ts.getJSDocTags(stmt)) {
      const tagName = tag.tagName.text;
      if (tagName !== "syntax-operators" && tagName !== "syntax-methods") continue;
      const name =
        typeof tag.comment === "string"
          ? tag.comment.trim()
          : ts.getTextOfJSDocComment(tag.comment)?.trim();
      if (!name) continue;
      const tc = resolveMarkerTypeclass(checker, moduleSymbol, stmt, name);
      if (!tc) result.unresolved.push({ tag: tagName, name, reason: "unresolved" });
      else if (ts.isExportDeclaration(stmt) && !moduleFile.isDeclarationFile) {
        result.unresolved.push({ tag: tagName, name, reason: "export-declaration" });
      }
      if (!tc) continue;
      if (tagName === "syntax-operators") result.operatorTCs.push(tc);
      else result.methodTCs.push(tc);
    }
  }
  perChecker.set(moduleFile, result);
  return result;
}

/**
 * Parse imports from a source file and register them in the scope.
 *
 * When `program` is supplied, PEP-052 syntax-activation markers on imported
 * modules are discovered and recorded (operator/method syntax activation).
 */
export function scanImportsForScope(
  sourceFile: ts.SourceFile,
  tracker: ResolutionScopeTracker = globalResolutionScope,
  program?: ts.Program
): void {
  const fileName = sourceFile.fileName;

  // Clear existing scope for this file
  tracker.clearScope(fileName);

  // Imports are scanned from the program's copy of the file when available:
  // `sourceFile` may be a re-parsed copy that is not part of `program` (the
  // expression-comprehension preprocessor rewrites the text and the pipeline
  // re-parses it), and checker-based module resolution only works on nodes
  // that belong to the program. Preprocessing never touches imports, so the
  // program copy's import list is authoritative either way. When the file is
  // not in the program at all, checker resolution is guaranteed to fail —
  // skip it entirely (the syntaxModule text fallback below still applies).
  const programFile = program?.getSourceFile(fileName);
  const importScanFile = programFile ?? sourceFile;
  const checker = programFile ? program!.getTypeChecker() : undefined;

  // Scan imports
  ts.forEachChild(importScanFile, (node) => {
    if (ts.isImportDeclaration(node)) {
      const moduleSpecifier = node.moduleSpecifier;
      if (!ts.isStringLiteral(moduleSpecifier)) return;

      const moduleName = moduleSpecifier.text;

      // PEP-052: discover syntax-activation markers on the imported module.
      // This runs for every import — including side-effect imports
      // (`import "@typesugar/std/syntax/eq/ops"`), which have no import clause.
      let resolved = false;
      if (checker) {
        const markers = readSyntaxActivationMarkers(checker, moduleSpecifier);
        resolved = markers.moduleFile !== undefined;
        for (const tc of markers.operatorTCs) tracker.activateOperatorSyntax(fileName, tc);
        for (const tc of markers.methodTCs) tracker.activateMethodSyntax(fileName, tc);
        for (const u of markers.unresolved) {
          tracker
            .getScope(fileName)
            .unresolvedSyntaxMarkers.push({ importDeclaration: node, ...u });
        }
      }
      // PEP-052 Wave 6: resolution-free fallback for operator/method
      // syntax markers, keyed by exact import specifier — see
      // syntax-marker-fallback.ts. Only for an import the checker could not
      // resolve (a host without module resolution, such as the playground):
      // where the module resolves, its own tags decide, by declaration. Its
      // typeclasses are named `(module, name)`, so they match only the
      // built-in seeds and instances by name there (PEP-060 item 13).
      const markerFallback = resolved ? undefined : getSyntaxMarkerFallback(moduleName);
      if (markerFallback) {
        for (const tc of markerFallback.operators ?? [])
          tracker.activateOperatorSyntax(fileName, tc);
        for (const tc of markerFallback.methods ?? []) tracker.activateMethodSyntax(fileName, tc);
      }
    }
  });

  // PEP-066 §6: the labels this file imports, and what each one means.
  tracker.setLabelScope(fileName, computeFileLabelScope(importScanFile, checker));

  // PEP-052: pre-register typeclasses DEFINED in this file (interfaces carrying a
  // `@typeclass` JSDoc tag). A defined typeclass activates its own operator/method
  // syntax locally ("you don't import what you define"). Doing this in the pre-scan
  // (rather than waiting for the `@typeclass` macro to expand during the top-down
  // visit) makes activation independent of declaration order — an operator used
  // above its typeclass's declaration in the same file still activates.
  // By declaration when the checker can see the file's own copy (the
  // program's), else by name.
  for (const stmt of importScanFile.statements) {
    // `/** @typeclass */ interface Foo<A> { ... }`
    if (
      ts.isInterfaceDeclaration(stmt) &&
      ts.getJSDocTags(stmt).some((tag) => tag.tagName.text === "typeclass")
    ) {
      const symbol = checker?.getSymbolAtLocation(stmt.name);
      tracker.registerDefinedTypeclass(fileName, { name: stmt.name.text, symbol });
    }
  }

  // Scan for directives at file level (top-level statements only)
  for (const stmt of sourceFile.statements) {
    if (ts.isExpressionStatement(stmt)) {
      const expr = stmt.expression;
      if (ts.isStringLiteral(expr)) {
        const text = expr.text;

        // Full opt-out
        if (text === "use no typesugar") {
          tracker.setOptedOut(fileName, true);
          continue;
        }

        // Feature-specific opt-outs
        const featureMatch = text.match(/^use no typesugar (\w+)$/);
        if (featureMatch) {
          const feature = featureMatch[1];
          if (isOptOutFeature(feature)) {
            tracker.addOptedOutFeature(fileName, feature);
          }
        }

        // "use extension" directive - marks all exports as extension methods
        if (text === "use extension") {
          tracker.setHasUseExtension(fileName, true);
        }
      }
    }
  }
}

/**
 * Parse a single line for inline opt-out comments.
 * Supports: // @ts-no-typesugar, // @ts-no-typesugar operators, etc.
 */
export function hasInlineOptOut(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  feature?: OptOutFeature
): boolean {
  // Synthetic nodes have no source position — no comment to check
  if (isSyntheticNode(node)) return false;

  const nodeStart = node.getStart(sourceFile);
  const lineStarts = sourceFile.getLineStarts();

  // Find the line this node is on
  let lineIndex = 0;
  for (let i = 0; i < lineStarts.length; i++) {
    if (lineStarts[i] <= nodeStart) {
      lineIndex = i;
    } else {
      break;
    }
  }

  const lineStart = lineStarts[lineIndex];
  const lineEnd =
    lineIndex + 1 < lineStarts.length ? lineStarts[lineIndex + 1] : sourceFile.getEnd();

  // Only COMMENT text on the line counts: a marker inside a string literal
  // (`log("// @ts-no-typesugar")`) is not an opt-out.
  const comments = commentTextsInRange(sourceFile, lineStart, lineEnd);

  // Check for inline opt-out comment
  if (feature) {
    const featureMarker = new RegExp(`@ts-no-typesugar[ \t]+${escapeRegExp(feature)}(?![\\w-])`);
    return comments.some(
      (c) =>
        featureMarker.test(c) ||
        c.includes("@ts-no-typesugar-all") ||
        // The bare marker (no feature word after it) opts out of everything —
        // the documented `// @ts-no-typesugar` form (deep review core #17).
        BARE_OPT_OUT.test(c)
    );
  }

  return comments.some((c) => c.includes("@ts-no-typesugar"));
}

/** `@ts-no-typesugar` not followed by `-all`/a word char or by a feature name. */
const BARE_OPT_OUT = /@ts-no-typesugar(?![\w-]|[ \t]+\w)/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Texts of the comments that START within [start, end) of the file, found by
 * scanning tokens (with trivia) over that range — so string/template contents
 * are never mistaken for comments.
 */
function commentTextsInRange(sourceFile: ts.SourceFile, start: number, end: number): string[] {
  const text = sourceFile.text;
  if (!text.slice(start, end).includes("@ts-no-typesugar")) return []; // fast path
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /* skipTrivia */ false,
    sourceFile.languageVariant,
    text,
    undefined,
    start,
    end - start
  );
  const out: string[] = [];
  // Template substitutions: the scanner returns a `}` as a plain brace, and
  // only the caller knows it closes a `${`. Without re-scanning it as the
  // template's continuation, the template's closing backtick read as the
  // start of a new template, which swallowed the rest of the line, comments
  // included (`grammar\`a ${y}\` // @ts-no-typesugar` was not opted out).
  // Each entry: the brace depth inside one open `${ ... }`.
  const substitutions: number[] = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (
      kind === ts.SyntaxKind.SingleLineCommentTrivia ||
      kind === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      out.push(scanner.getTokenText());
    } else if (kind === ts.SyntaxKind.TemplateHead) {
      substitutions.push(0);
    } else if (kind === ts.SyntaxKind.OpenBraceToken && substitutions.length > 0) {
      substitutions[substitutions.length - 1]++;
    } else if (kind === ts.SyntaxKind.CloseBraceToken && substitutions.length > 0) {
      if (substitutions[substitutions.length - 1] > 0) {
        substitutions[substitutions.length - 1]--;
      } else if (scanner.reScanTemplateToken(false) === ts.SyntaxKind.TemplateTail) {
        substitutions.pop();
      } // TemplateMiddle: the next substitution, at depth 0 again
    }
  }
  return out;
}

/**
 * Is `macro` turned off at `node` by the opt-out feature it declares
 * ({@link MacroDefinitionBase.optOutFeature})? The `macros` feature is the
 * caller's own, earlier check; this adds the macro-specific one.
 */
export function isMacroOptedOut(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  macro: Pick<MacroDefinitionBase, "optOutFeature">,
  tracker: ResolutionScopeTracker = globalResolutionScope
): boolean {
  return (
    macro.optOutFeature !== undefined &&
    isInOptedOutScope(sourceFile, node, tracker, macro.optOutFeature)
  );
}

/**
 * Check if a node is inside a function with "use no typesugar" directive.
 */
export function isInOptedOutScope(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  tracker: ResolutionScopeTracker = globalResolutionScope,
  feature?: OptOutFeature
): boolean {
  const fileName = sourceFile.fileName;
  const scope = tracker.getScope(fileName);

  // Check file-level opt-out
  if (scope.optedOut) {
    return true;
  }

  // Check feature-specific opt-out
  if (feature && scope.optedOutFeatures.has(feature)) {
    return true;
  }

  // Check inline opt-out comment on this line
  if (hasInlineOptOut(sourceFile, node, feature)) {
    return true;
  }

  // Check for function-scoped opt-out
  let current: ts.Node | undefined = node;
  while (current) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current) ||
      ts.isMethodDeclaration(current)
    ) {
      // Check if the function body starts with "use no typesugar"
      const body = (current as { body?: ts.Node }).body;
      if (body && ts.isBlock(body)) {
        const firstStatement = body.statements[0];
        if (firstStatement && ts.isExpressionStatement(firstStatement)) {
          const expr = firstStatement.expression;
          if (ts.isStringLiteral(expr)) {
            const text = expr.text;
            if (text === "use no typesugar") {
              return true;
            }
            if (feature && text === `use no typesugar ${feature}`) {
              return true;
            }
          }
        }
      }
    }
    current = current.parent;
  }

  return false;
}
