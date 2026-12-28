/**
 * TransformationPipeline - Unified transformation orchestration
 *
 * This is the single source of truth for all typesugar transformation.
 * Used by: unplugin-typesugar, ts-patch, ts-plugin.
 */

import * as ts from "typescript";
import * as path from "path";
import {
  globalExpansionTracker,
  answerNow,
  collectFileDependencies,
  type ResolvedImport,
  hashFileOnDisk,
  settledFileStamp,
  globalRegistry,
  globalResolutionScope,
  scanImportsForScope,
  createCodePrinter,
  createMacroContext,
  type MacroContextImpl,
  type MacroDiagnostic,
  HygieneContext,
  type ExpansionRecord,
  type RawSourceMap,
  profiler,
  runFileChecks,
  PROFILING_ENABLED,
  type FileTimings,
  config as typesugarConfig,
  type ConfigSnapshot,
  assertProgramOfSupportedTypeScript,
  assertSupportedTypeScript,
  forEachDescendant,
  TS9704,
  TS9705,
  TS9706,
  TS9707,
  TS9708,
  TS9709,
  TS9224,
  TS9228,
  isInOptedOutScope,
  registerProgramHost,
  followCrossFileFacts,
  crossFileReadsOf,
  importModeOf,
  packageNameOfSourceFile,
  packageNameOfSpecifier,
  parseAsWritten,
  recordExpanded,
  commentDirectives,
  usedDirectivesIn,
  acceptsError,
  type ErasedReads,
  withKeptForms,
  typeScriptParentheses,
  declaresForOthers,
  modulesNamedIn,
} from "@typesugar/core";
import { setCfgConfig, clearDerivationCaches } from "@typesugar/macros";
import {
  MacroTransformer,
  reportOnlyDeclaredIn,
  REQUIRED_GUARD_MODULE,
  isCoveredByRequiredGuard,
  labelImportFixes,
  checkExpandedProgram,
  unerasableSyntax,
  ensureTypeRewriteProviders,
  FunctionCalls,
  skippedTags,
  macroOriginOf,
  type CheckedText,
  type ExpandedCheckFile,
  type MacroOrigin,
  type OriginSpan,
  type WrittenFile,
} from "@typesugar/transformer-core";
import {
  installedMacroFiles,
  isScannedFile,
  linkedMacroFiles,
  loadMacroPackages,
  loadMacroPackagesFromFile,
  UnapprovedMacroPackagesError,
} from "./macro-loader.js";
import {
  labelExpressionSyntaxOf,
  mayContainLabelExpression,
  rewriteLabeledText,
  unimportedLabelExpressionHints,
  type LabelExpressionSyntax,
} from "./label-expression-gate.js";
import {
  VirtualCompilerHost,
  firstCandidate,
  importKey,
  packagePlace,
  type PreprocessedFile,
} from "./virtual-host.js";
import { composeSourceMapChain } from "./source-map-utils.js";
import { inProject, newerVersion } from "./project-typescript.js";
import {
  checkerKey,
  checkerKeyOf,
  ProjectCheckerError,
  projectProgramMaker,
  unansweredByProject,
  useProjectChecker,
} from "./project-checker/index.js";
import { parseTsConfig, tsConfigErrorText } from "./tsconfig-utils.js";
import { bareWriteTargets } from "./write-targets.js";
import {
  createPositionMapper,
  IdentityPositionMapper,
  type PositionMapper,
} from "./position-mapper.js";
import { TransformCache, hashContent, DiskTransformCache, initHasher } from "./cache.js";
import {
  computeCacheConfigKey,
  installListsFor,
  installListsOf,
  isInstalled,
  isInstallList,
  leadToTheSame,
  manifestOf,
  restsOnEveryFile,
  shortHash,
  apartFromDependencies,
  type CurrentState,
  type ResultRecord,
  type LeadsTo,
  type ProjectState,
} from "./result-record.js";
import { ProjectFiles, type FileFacts } from "./project-files.js";
import { jsxRuntimeOf, filesForAll, moduleSpecifiersIn } from "./module-graph.js";
import type { PreprocessResult } from "./arrow-comprehension-preprocess.js";
import {
  attachDiagnosticData,
  diagnosticDataFromDescriptor,
  diagnosticDataOf,
  importEdit,
  isProjectSource,
  mapDiagnosticData,
  mapUnchangedSpan,
  resolveModuleFileName,
  type DiagnosticData,
} from "@typesugar/core";

/**
 * Marks the stored hash of a file a macro read (PEP-067 Wave 1). Such a file
 * is hashed from its bytes, not decoded text: `includeBytes` reads binary
 * files, and decoding turns every invalid UTF-8 byte into the same U+FFFD.
 */
const READ_FILE_HASH_PREFIX = "read:";
const isHashOfRead = (hash: string): boolean => hash.startsWith(READ_FILE_HASH_PREFIX);

/** A file that can be a source file of the program as well as read by a macro. */
export function isScriptFile(fileName: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(fileName);
}

// ---------------------------------------------------------------------------
// Node-host macro transformer factory (PEP-056 Wave 4)
//
// This is the single source of truth for standing up transformer-core's
// shared MacroTransformer class in a real Node.js/ts.Program environment --
// package loading from disk, .d.ts @opaque discovery, file-level opt-out,
// and TS-diagnostic-pipeline wiring, none of which belong in transformer-core
// itself (browser-compatible, zero Node deps). Replaces legacy
// `@typesugar/transformer`'s now-deleted `macroTransformerFactory`, which
// wrapped a private, duplicate copy of the same dispatch engine.
// ---------------------------------------------------------------------------

/**
 * Configuration for the Node-host macro transformer factory.
 */
export interface MacroTransformerConfig {
  /** Enable verbose logging */
  verbose?: boolean;

  // `macroModules` (documented as "custom macro module paths to load") was
  // removed before 1.0: nothing ever read it. Macro packages are discovered
  // through their package.json `typesugar.macros` field (PEP-055).

  /** Conditional compilation configuration (for cfg/cfgAttr macros) */
  cfgConfig?: Record<string, unknown>;

  /** Enable expansion tracking for source maps and diagnostics */
  trackExpansions?: boolean;

  /**
   * Called with every macro error and warning the transformer reports, as a
   * fully-formed `ts.Diagnostic`. Information (a macro diagnostic of severity
   * `info`, a `ts.DiagnosticCategory.Suggestion` here) asks for no change, so a
   * build isn't told: `ts.transform()` callers get it in `result.diagnostics`.
   *
   * This is the diagnostics side channel: TypeScript DISCARDS diagnostics a
   * `before` transformer pushes via `context.addDiagnostic` during
   * `program.emit()` (they never reach `emitResult.diagnostics`), so a host
   * that drives emit itself (the CLI's build/watch) must collect them here
   * and merge them into its own error count. `ts.transform()` callers get
   * them in `result.diagnostics` as well.
   */
  onDiagnostic?: (diagnostic: ts.Diagnostic) => void;

  /**
   * Warn (TS9705) about a file the transformer changes that no
   * `import "typesugar/required"` guard covers, unless the project's config
   * says `requiredGuard: "off"`. The hosts that build or edit a project set
   * it; it is off by default for programmatic use.
   */
  warnMissingGuard?: boolean;
}

/**
 * The third argument ts-patch passes to a `type: "program"` transformer
 * factory (`factory(program, pluginConfig, extras)`) -- see ts-patch's
 * `resources/module-patch.js`. Diagnostics added via `addDiagnostic` are
 * merged by ts-patch into `program.emit()`'s result, so patched `tsc`
 * reports them and exits non-zero.
 */
export interface TsPatchTransformerExtras {
  ts?: typeof ts;
  library?: string;
  addDiagnostic: (diagnostic: ts.Diagnostic) => number | void;
  removeDiagnostic?: (index: number) => void;
  diagnostics?: readonly ts.Diagnostic[];
}

/**
 * Duck-typed (not `instanceof`): tsup builds each entry point with
 * `splitting: false`, so `@typesugar/transformer` and
 * `@typesugar/transformer/pipeline` each carry their OWN copy of the
 * `TransformerState` class, and a state built from one would fail an
 * `instanceof` check in the other.
 */
function isTransformerState(value: unknown): value is TransformerState {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as TransformerState).hasLoadedMacroPackages === "function" &&
    typeof (value as TransformerState).markMacroPackagesLoaded === "function"
  );
}

function isTsPatchExtras(value: unknown): value is TsPatchTransformerExtras {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as TsPatchTransformerExtras).addDiagnostic === "function"
  );
}

/**
 * Holds state that can be reused across multiple factory invocations.
 *
 * In watch mode, creating a new factory on each rebuild discards all caches.
 * By passing a TransformerState to subsequent factory calls, expensive setup
 * work is preserved: hygiene context (alias generation) and macro packages
 * already loaded per program.
 */
export class TransformerState {
  /** Shared hygiene context for alias management */
  readonly hygiene: HygieneContext;

  /** Track which programs have had macro packages loaded */
  private loadedPrograms = new WeakSet<ts.Program>();

  /**
   * Macro diagnostics collected by every factory built with this state (the
   * diagnostics side channel -- see `MacroTransformerConfig.onDiagnostic`).
   * Drain with `takeDiagnostics()` after each emit.
   */
  private collectedDiagnostics: ts.Diagnostic[] = [];

  constructor(options: { verbose?: boolean } = {}) {
    this.hygiene = new HygieneContext();
    if (options.verbose) console.log("[typesugar] Created TransformerState");
  }

  /** Check if macro packages have been loaded for this program. */
  hasLoadedMacroPackages(program: ts.Program): boolean {
    return this.loadedPrograms.has(program);
  }

  /** Mark that macro packages have been loaded for this program. */
  markMacroPackagesLoaded(program: ts.Program): void {
    this.loadedPrograms.add(program);
  }

  /** Record a macro diagnostic (called by the transformer factory). */
  recordDiagnostic(diagnostic: ts.Diagnostic): void {
    this.collectedDiagnostics.push(diagnostic);
  }

  /** Return and clear the macro diagnostics collected since the last call. */
  takeDiagnostics(): ts.Diagnostic[] {
    const out = this.collectedDiagnostics;
    this.collectedDiagnostics = [];
    return out;
  }
}

/**
 * Safety net: clamp any negative source positions to 0.
 *
 * Synthetic nodes created by macro expansion have pos = -1 (set by
 * stripPositions). This is fine for the printer, but TypeScript's emitter
 * crashes in createTextSpan when it encounters negative positions during
 * program.emit(). Walking the tree once after transformation prevents that.
 */
function clampSyntheticPositions<T extends ts.Node>(node: T): T {
  if ((node as unknown as { pos: number }).pos < 0) {
    (node as unknown as { pos: number }).pos = 0;
  }
  if ((node as unknown as { end: number }).end < 0) {
    (node as unknown as { end: number }).end = 0;
  }
  // NOTE: forEachChild stops at the first child for which the callback
  // returns a truthy value, and this returns `node` -- so only the first
  // child at each level is visited. Visiting every child (clamping every
  // synthetic node to 0) makes the printer read source text/comments for
  // them and corrupts output; the existing behaviour is kept deliberately.
  ts.forEachChild(node, clampSyntheticPositions);
  return node;
}

/**
 * Detach scratch-file `=>` tokens from synthetic arrow functions.
 *
 * A macro that built nodes by parsing a code template in a scratch file of its
 * own, and didn't copy them, hands back arrows whose `equalsGreaterThanToken`
 * keeps its offset in the scratch file. The printer then emits the CURRENT
 * file's comments found at that offset between `)` and `=>` -- a syntax error
 * ("Line terminator not permitted before arrow"). This is the AST-level
 * replacement for the old line-regex `stripLeakedArrowComments` pass over
 * printed output (review finding #5), which corrupted string/template
 * literals. (`ctx.parseExpression`/`parseStatements` return synthesized
 * copies since audit F20, so this only catches other macros' scratch nodes.)
 *
 * The synthetic arrow (ours: `pos` -1) gets a fresh token; the old one is
 * never changed, since it may belong to one of the program's own files, and
 * resetting it would corrupt that file's AST for the next build (audit F20).
 */
function detachScratchArrowTokens(root: ts.Node): void {
  // Iterative: a file can hold an expression thousands of levels deep.
  forEachDescendant(root, (node) => {
    if (ts.isArrowFunction(node) && node.pos < 0 && node.equalsGreaterThanToken.pos >= 0) {
      (node as { equalsGreaterThanToken: ts.EqualsGreaterThanToken }).equalsGreaterThanToken =
        ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken);
    }
  });
}

/** TS9705 on the first line of the file's first import (or first statement). */
function missingGuardWarning(sourceFile: ts.SourceFile, program: ts.Program): ts.Diagnostic {
  const at = sourceFile.statements.find(ts.isImportDeclaration) ?? sourceFile.statements[0];
  const start = at.getStart(sourceFile);
  const lineEnd = sourceFile.text.indexOf("\n", start);
  // A package `typesugar` depends on can only resolve the second.
  const module = [REQUIRED_GUARD_MODULE, "@typesugar/core/required"].find((m) =>
    resolveModuleFileName(program, m, sourceFile)
  );
  const edit = module && importEdit(sourceFile, module, [], { first: true });
  const data = diagnosticDataFromDescriptor(TS9705, {
    help: `Add \`import "${REQUIRED_GUARD_MODULE}";\` as the file's first import.`,
    fixes: edit
      ? [
          {
            id: "add-required-guard",
            description: `Add import "${module}"`,
            preferred: true,
            safe: true,
            edits: [edit],
          },
        ]
      : [],
  });
  const warning: ts.Diagnostic = {
    file: sourceFile,
    start,
    length: Math.min(at.end, lineEnd === -1 ? at.end : lineEnd) - start,
    messageText:
      `[typesugar] [TS${TS9705.code}] ${TS9705.messageTemplate}\n` +
      `  = help: Add \`import "${REQUIRED_GUARD_MODULE}";\` as the file's first import.`,
    category: ts.DiagnosticCategory.Warning,
    code: TS9705.code,
    source: "typesugar",
  };
  return attachDiagnosticData(warning, data);
}

/** ts-patch asks for a new factory for each file that a watch emits: one report for each program. */
const checkedForSkippedTags = new WeakSet<ts.Program>();

/** Reports once (TS9709) that `program` was parsed without typesugar's JSDoc tags, if it was. */
function reportSkippedTags(program: ts.Program, report: (diagnostic: ts.Diagnostic) => void): void {
  if (checkedForSkippedTags.has(program)) return;
  checkedForSkippedTags.add(program);
  const [first, ...others] = skippedTags(program);
  if (!first) return;
  const { file, tag } = first;
  const files = others.length === 1 ? "file" : "files";
  const message = TS9709.messageTemplate
    .replace("{tag}", `@${tag.tagName.text}`)
    .replace("{others}", others.length > 0 ? ` and in ${others.length} more ${files}` : "");
  const diagnostic: ts.Diagnostic = {
    file,
    start: tag.pos,
    length: tag.tagName.end - tag.pos,
    messageText: `[typesugar] [TS${TS9709.code}] ${message}`,
    category: ts.DiagnosticCategory.Error,
    code: TS9709.code,
    source: "typesugar",
  };
  attachDiagnosticData(diagnostic, diagnosticDataFromDescriptor(TS9709, { message }));
  report(diagnostic);
}

/**
 * Create the TypeScript transformer factory backed by transformer-core's
 * shared MacroTransformer class. This is the entry point called by ts-patch,
 * unplugin-typesugar, and cli.ts's build/watch/expand/run commands.
 *
 * The signature is ts-patch-compatible: ts-patch (`type: "program"`) calls
 * `factory(program, pluginConfig, extras)` with its own extras object as the
 * third argument, so that argument is EITHER a reusable `TransformerState`
 * OR ts-patch's extras (whose `addDiagnostic` then receives every macro
 * diagnostic, so patched `tsc` fails on macro errors).
 *
 * @param program - The TypeScript program to transform
 * @param config - Configuration options (for ts-patch: the plugin entry's options)
 * @param stateOrExtras - Reusable state for watch mode (caches, hygiene
 *   context, diagnostics collector), or ts-patch's extras object
 */
export function macroTransformerFactory(
  program: ts.Program,
  config?: MacroTransformerConfig,
  stateOrExtras?: TransformerState | TsPatchTransformerExtras
): ts.TransformerFactory<ts.SourceFile> {
  assertSupportedTypeScript(ts);
  const state = isTransformerState(stateOrExtras) ? stateOrExtras : undefined;
  const tsPatchExtras = !state && isTsPatchExtras(stateOrExtras) ? stateOrExtras : undefined;
  // The program can come from the project's TypeScript, and our own copy reads it.
  if (tsPatchExtras?.ts) assertSupportedTypeScript(tsPatchExtras.ts, "ts-patch");
  assertProgramOfSupportedTypeScript(program);
  const reportDiagnostic = (diag: ts.Diagnostic): void => {
    // See `MacroTransformerConfig.onDiagnostic`. `tsc` would fail on it too.
    if (diag.category === ts.DiagnosticCategory.Suggestion) return;
    state?.recordDiagnostic(diag);
    config?.onDiagnostic?.(diag);
    tsPatchExtras?.addDiagnostic(diag);
  };
  const verbose = config?.verbose ?? false;
  const trackExpansions = config?.trackExpansions ?? false;

  // ts-patch runs inside `tsc`, whose `--incremental` and `--watch` decide by
  // themselves what to emit again. Every other host here expands all files anew,
  // or follows what they were made from (the pipeline, cross-file-emit.ts).
  if (!tsPatchExtras) followCrossFileFacts(program);

  if (config?.cfgConfig) {
    setCfgConfig(config.cfgConfig);
  }

  let hygiene: HygieneContext;

  if (state) {
    hygiene = state.hygiene;

    if (!state.hasLoadedMacroPackages(program)) {
      // A new program (e.g. a watch rebuild reusing this state): derivation
      // results cached for the previous program may describe types that have
      // since been edited, so they must not survive into this one
      // (macros-typeclass review #6).
      clearDerivationCaches();
      loadMacroPackages(program, verbose);
      state.markMacroPackagesLoaded(program);
    }

    if (verbose) {
      console.log("[typesugar] Reusing TransformerState from previous build");
    }
  } else {
    clearDerivationCaches();

    hygiene = new HygieneContext();

    loadMacroPackages(program, verbose);
  }

  // After the macro packages: they say which tags are ours.
  reportSkippedTags(program, reportDiagnostic);

  const expansionTracker = trackExpansions ? globalExpansionTracker : undefined;

  if (verbose) {
    console.log(
      state
        ? "[typesugar] Initializing transformer (reusing state)"
        : "[typesugar] Initializing transformer (fresh state)"
    );
    console.log(
      `[typesugar] Registered macros: ${globalRegistry
        .getAll()
        .map((m) => m.name)
        .join(", ")}`
    );
  }

  return (context: ts.TransformationContext & { addDiagnostic?: (d: ts.Diagnostic) => void }) => {
    const report = (diagnostic: ts.Diagnostic): void => {
      context.addDiagnostic?.(diagnostic);
      // Side channel: program.emit() drops context.addDiagnostic output.
      reportDiagnostic(diagnostic);
    };
    const reportMacroDiagnostics = (ctx: MacroContextImpl): void => {
      for (const diagnostic of ctx.getDiagnostics()) {
        const tsDiagnostic = asTsDiagnostic(diagnostic, ctx.sourceFile);
        report(tsDiagnostic);
        if (!verbose) continue;
        const { line } = ctx.sourceFile.getLineAndCharacterOfPosition(tsDiagnostic.start!);
        const loc = diagnostic.node ? ` at ${ctx.sourceFile.fileName}:${line + 1}` : "";
        const prefix = diagnostic.severity.toUpperCase();
        console.log(`[typesugar ${prefix}]${loc} ${diagnostic.message}`);
      }
    };
    return (sourceFile: ts.SourceFile) => {
      if (verbose) {
        console.log(`[typesugar] Processing: ${sourceFile.fileName}`);
      }

      // Load macro packages based on this file's imports, BEFORE scanning for
      // activation scope below -- a provider's registerSyntaxMarkerFallback
      // side effect must be registered before scanImportsForScope's lookups
      // depend on it. Safe to run first: loadPackage is idempotent.
      // A macro package the file imports but whose macros could not be
      // loaded (unresolvable from the project, or its macro entry threw)
      // would otherwise leave its calls unexpanded with no trace, so each
      // one becomes a warning on the import (docs review 2026-10), or an error
      // where a macro doesn't say its `module` (TS9707).
      for (const { node, message, descriptor } of loadMacroPackagesFromFile(sourceFile, verbose)) {
        const start = node.getStart(sourceFile);
        const diagnostic: ts.Diagnostic = {
          file: sourceFile,
          start,
          length: node.end - start,
          messageText: `[typesugar] ${message}`,
          category:
            descriptor.severity === "error"
              ? ts.DiagnosticCategory.Error
              : ts.DiagnosticCategory.Warning,
          code: descriptor.code,
          source: "typesugar",
        };
        attachDiagnosticData(diagnostic, diagnosticDataFromDescriptor(descriptor, { message }));
        report(diagnostic);
      }

      // Scan for imports and opt-out directives
      scanImportsForScope(sourceFile, globalResolutionScope, program);

      // @opaque types are found by declaration through
      // @typesugar/core's per-Program index (PEP-060 D2), whichever file is
      // transformed first; this registers the providers that derive them.
      ensureTypeRewriteProviders();

      // Check for file-level opt-out
      const fileScope = globalResolutionScope.getScope(sourceFile.fileName);
      if (fileScope.optedOut) {
        if (verbose) {
          console.log(`[typesugar] Skipping: ${sourceFile.fileName} (opted out)`);
        }
        const ctx = createMacroContext(program, sourceFile, context, hygiene);
        reportOnlyDeclaredIn(ctx);
        reportMacroDiagnostics(ctx);
        return sourceFile;
      }

      const ctx = createMacroContext(program, sourceFile, context, hygiene);
      profiler.start("fileChecks");
      runFileChecks(ctx);
      profiler.end("fileChecks");
      const transformer = new MacroTransformer(ctx, verbose, expansionTracker);

      const result = ts.visitNode(sourceFile, transformer.visit.bind(transformer));
      if (result !== sourceFile || ctx.getDiagnostics().length > 0) {
        recordExpanded(program, sourceFile);
      }

      if (
        config?.warnMissingGuard &&
        result !== sourceFile &&
        typesugarConfig.get("requiredGuard") !== "off" &&
        !isCoveredByRequiredGuard(sourceFile, program)
      ) {
        const warning = missingGuardWarning(sourceFile, program);
        if (tsPatchExtras) {
          // tsc exits non-zero on any diagnostic, warnings included, and this
          // one is about builds that don't expand macros: print it instead.
          console.warn(
            ts.formatDiagnostic(warning, {
              getCanonicalFileName: (f) => f,
              getCurrentDirectory: () => program.getCurrentDirectory(),
              getNewLine: () => "\n",
            })
          );
        } else {
          report(warning);
        }
      }

      reportMacroDiagnostics(ctx);

      detachScratchArrowTokens(result as ts.SourceFile);

      // Safety net: clamp negative positions so program.emit() doesn't crash
      clampSyntheticPositions(result as ts.SourceFile);

      return result as ts.SourceFile;
    };
  };
}

/** A macro's `diagnostic` of `file`, as TypeScript has them. */
function asTsDiagnostic(diagnostic: MacroDiagnostic, file: ts.SourceFile): ts.Diagnostic {
  const { node, message, severity, suggestion, data } = diagnostic;
  const code = diagnostic.code ?? Number(/\[TS(\d{4})\]/.exec(message)?.[1] ?? 9999);
  const result: ts.Diagnostic & { __typesugarSuggestion?: string } = {
    file,
    ...spanOf(node),
    messageText: `[typesugar] ${message}`,
    category: categoryOf(severity),
    code,
    source: "typesugar",
  };
  if (suggestion) result.__typesugarSuggestion = suggestion;
  attachDiagnosticData(result, data);
  return result;
}

/** Where `node` stands in its file: at the start, for a synthetic one, whose position is -1. */
function spanOf(node: ts.Node | undefined): { start: number; length: number } {
  if (!node || node.pos < 0) return { start: 0, length: 0 };
  // `getStart` needs the parents that lead to the file.
  const start = node.getSourceFile() ? node.getStart() : node.pos;
  return { start, length: node.end - start };
}

function categoryOf(severity: TransformDiagnostic["severity"]): ts.DiagnosticCategory {
  const { Error, Warning, Suggestion } = ts.DiagnosticCategory;
  return severity === "error" ? Error : severity === "info" ? Suggestion : Warning;
}

function severityOf(category: ts.DiagnosticCategory): TransformDiagnostic["severity"] {
  const { Error, Suggestion } = ts.DiagnosticCategory;
  return category === Error ? "error" : category === Suggestion ? "info" : "warning";
}

/**
 * Diagnostic from macro expansion
 */
export interface TransformDiagnostic {
  file: string;
  start: number;
  length: number;
  message: string;
  /**
   * `info` asks for no change: `typesugar expand` prints it and the editor shows
   * it as a hint. A build, a check, a run and a bundler leave it out.
   */
  severity: "error" | "warning" | "info";
  /** typesugar error code (9001-9999), extracted from message [TS9XXX] prefix */
  code?: number;
  /** Optional code fix suggestion (replacement text) */
  suggestion?: {
    description: string;
    start: number;
    length: number;
    replacement: string;
  };
  /** Notes, help and fixes, as the macro reported them */
  data?: DiagnosticData;
}

/**
 * Result of transforming a single file
 */
export interface TransformResult {
  /** Original source content */
  original: string;
  /** Transformed code (valid TypeScript) */
  code: string;
  /**
   * The text to type-check or emit declarations from instead of `code`: with
   * what `code` erased (`Some(x)`, `m.value`) as it was written. Undefined
   * when nothing was erased.
   */
  checked?: CheckedText;
  /** Transpiled JavaScript (when emitJs is enabled) */
  js?: string;
  /** Composed source map (original → transformed TS) */
  sourceMap: RawSourceMap | null;
  /** Composed source map (original → transpiled JS, when emitJs is enabled) */
  jsSourceMap?: RawSourceMap | null;
  /** Position mapper for IDE features */
  mapper: PositionMapper;
  /** Whether the file was modified */
  changed: boolean;
  /** Macro expansion diagnostics */
  diagnostics: TransformDiagnostic[];
  /**
   * Dependencies: the project files this file imports (transitively), and
   * the files its macros read while expanding (`ctx.addDependency`).
   */
  dependencies?: Set<string>;
  /**
   * The subset of `dependencies` that macros read as files rather than
   * import as modules. A host checks these on disk (by content or mtime)
   * whatever their extension: tsserver never versions a file outside the
   * program.
   */
  readFiles?: Set<string>;
  /** The files of the project's own macro packages, and linked ones, that were loaded. */
  macroFiles?: Set<string>;
  /**
   * The expansion also rests on something that is in neither `dependencies` nor
   * `macroFiles`, such as an environment variable or the time. A host that keeps results
   * and compares only files asks again for this one.
   */
  restsOnMoreThanFiles?: boolean;
  /** Individual expansion records (populated when trackExpansions is enabled) */
  expansions?: ExpansionRecord[];
  /**
   * The positions in `original` of the `// @ts-expect-error` comments that
   * accepted a macro's error: TypeScript calls them unused, and they are not.
   */
  expectedErrors?: readonly number[];
  /**
   * With `erasableSyntaxOnly`, where `original` has syntax that it rejects
   * (TS1294) and no directive accepts. `code` can't say: it also has what the
   * macros generated.
   */
  unerasable?: readonly ts.TextSpan[];
  /**
   * Why the file couldn't be expanded, if it couldn't (`diagnostics` has it too). The cause can be in a
   * file that isn't one of its `dependencies`, so ask the pipeline again before using this after any
   * other change.
   */
  failed?: string;
}

/**
 * Options for the transformation pipeline
 */
export interface PipelineOptions {
  /** Enable verbose logging */
  verbose?: boolean;
  /**
   * The project's typesugar config (`config.capture()` after
   * `config.load({ searchFrom: projectDir })`), made current around every
   * transform and strict check this pipeline runs. A host serving several
   * projects in one process passes it, so one project's config (its
   * `security.allowedMacroPackages` included) never applies to another's
   * files (review 8). `createPipeline` sets it. Without it, the pipeline
   * reads whatever config is current.
   */
  config?: ConfigSnapshot;
  /** Macro transformer config */
  transformerConfig?: MacroTransformerConfig;
  /** Custom file reader (defaults to ts.sys.readFile) */
  readFile?: (fileName: string) => string | undefined;
  /** Custom file existence checker (defaults to ts.sys.fileExists) */
  fileExists?: (fileName: string) => boolean;
  /** Maximum cache size (default: 1000) */
  maxCacheSize?: number;
  /** Enable disk-backed transform cache (defaults to false) */
  diskCache?: boolean | string;
  /**
   * Enable strict mode — typecheck expanded output for macro bugs.
   *
   * - `true`: Full typecheck of all files on every build
   * - `"incremental"`: Only typecheck files whose expanded output changed
   *   (+ their dependents). All files on the first build, and when a file came or went.
   * - `false` / `undefined`: No strict typecheck
   */
  strict?: boolean | "incremental";
  // remove-in 1.0.0: preserveBlankLines
  /**
   * Preserve original formatting in the output.
   *
   * When true, uses surgical text replacement (MagicString) to only
   * modify macro call sites, keeping everything else — blank lines,
   * comments, indentation — byte-for-byte identical to the original.
   * This produces clean diffs that show only the actual expansions.
   *
   * @deprecated Removed in PEP-032 Wave 10. Blank line restoration will be
   * reimplemented using source maps. This option is now ignored.
   */
  preserveBlankLines?: boolean;
  /**
   * Typecheck the transformer's output and report any TypeScript errors
   * as diagnostics with severity "warning".
   *
   * Use this to verify that macro expansion produces valid TypeScript.
   * Intended for playground / CI validation — not recommended in hot
   * build paths since it adds a typecheck pass per file.
   */
  strictOutput?: boolean;
  /**
   * Transpile expanded TypeScript to JavaScript using ts.transpileModule().
   *
   * When enabled, the result includes `js` and `jsSourceMap` fields containing
   * portable JavaScript that works with esbuild, swc, and other tools that
   * don't support the full TypeScript language (namespaces, const enums, etc.).
   */
  emitJs?: boolean;
  /**
   * Let the project's config choose whose type checker macros ask (`checker`,
   * PEP-072). For a command that expands a project once: TypeScript 7 opens the
   * project again for each new Program, so an editor or `watch` doesn't set it.
   */
  projectChecker?: boolean;
}

/** TS9706: the project's checker couldn't answer a macro. */
const unansweredIn = (file: string, { message }: ProjectCheckerError): TransformDiagnostic => ({
  file,
  start: 0,
  length: 0,
  message,
  severity: "error",
  code: TS9706.code,
});

/** Leaf token classes `generateASTSourceMap` matches between the AST and the output. */
type LeafKind = "identifier" | "string" | "template" | "literal" | "keyword";

/**
 * A leaf token for source-map matching: its class and its cooked text (the
 * identifier name, a string's contents), or undefined for an inner node.
 * String-like literals share a class because the printer may change quotes.
 */
function leafOf(node: ts.Node): { kind: LeafKind; text: string } | undefined {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
    return { kind: "identifier", text: node.text };
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { kind: "string", text: node.text };
  }
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    return { kind: "template", text: `${node.kind}:${node.text}` };
  }
  if (
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node)
  ) {
    return { kind: "literal", text: node.text };
  }
  switch (node.kind) {
    case ts.SyntaxKind.ThisKeyword:
      return { kind: "keyword", text: "this" };
    case ts.SyntaxKind.SuperKeyword:
      return { kind: "keyword", text: "super" };
    case ts.SyntaxKind.TrueKeyword:
      return { kind: "keyword", text: "true" };
    case ts.SyntaxKind.FalseKeyword:
      return { kind: "keyword", text: "false" };
    case ts.SyntaxKind.NullKeyword:
      return { kind: "keyword", text: "null" };
    case ts.SyntaxKind.UndefinedKeyword:
      return { kind: "keyword", text: "undefined" };
  }
  return undefined;
}

/**
 * What to do about a transform that ran out of stack: something in the file
 * nests too deeply for a recursive step (in practice, a very long chain of
 * typeclass operators on objects, `a + a + ... + a` thousands of terms long,
 * each rewritten level of which is rebuilt around its left operand).
 */
function stackOverflowHint(error: unknown): string {
  if (!(error instanceof RangeError) || !/call stack/i.test(error.message)) return "";
  return (
    ". An expression in this file nests too deeply for the transformer (for example, a " +
    "chain of thousands of typeclass operators, `a + b + ...`). Split it into intermediate " +
    "consts (`const s1 = a + b + ...; const s2 = s1 + ...`)."
  );
}

/** How many output leaves ahead a generated leaf is looked for (generateASTSourceMap). */
const GENERATED_LEAF_LOOKAHEAD = 8;

/**
 * Generate a source map by walking the transformed AST and reading
 * `getSourceMapRange()` from each node. Correlates AST nodes with output
 * positions using TypeScript's scanner for token-boundary precision.
 *
 * This approach is:
 * - **Complete**: handles all transform types (macros, operators, erasure, etc.)
 *   without requiring each transform to opt in via recordExpansion()
 * - **Precise**: token-level granularity (not line-level like the diff fallback)
 * - **No fallbacks**: single code path for all cases
 *
 * Algorithm:
 * 1. Parse the output and collect its leaf tokens (identifiers, literals,
 *    template parts, `this`/`true`/...) in document order, with positions
 * 2. Walk the transformed AST depth-first in source order
 * 3. Match each leaf node to the next output leaf of the same kind and text
 * 4. Read getSourceMapRange(node) for the original source position
 * 5. Encode the collected mappings as a VLQ source map
 *
 * Step 1 parses rather than running a bare scanner over the output: a scanner
 * without the parser's context reads the `}` that ends a template
 * substitution as a brace and the next backtick as the start of a new
 * template, swallowing the rest of the file into one bogus token (and a
 * regular expression can do the same). Every position after the first
 * `${...}` was then unmapped (PEP-060 item 5).
 */
export function generateASTSourceMap(
  originalCode: string,
  transformedSF: ts.SourceFile,
  outputCode: string,
  fileName: string,
  /**
   * With `origins`, also the printed span of every macro output root the
   * transformer tagged (origin-tags.ts), for the expanded-program check.
   */
  out?: { origins?: OriginSpan[] }
): RawSourceMap | null {
  if (originalCode === outputCode) return null;

  // The output's leaves, in document order. `text` is the cooked value
  // (identifier name, string contents), so matching doesn't depend on the
  // quote style or escapes the printer chose.
  const outputTokens: Array<{ kind: LeafKind; text: string; pos: number; end: number }> = [];
  const outputSF = ts.createSourceFile(fileName, outputCode, ts.ScriptTarget.Latest, false);
  // Iterative, in forEachChild (document) order: an expression in the output
  // can be thousands of levels deep (a long generated chain).
  forEachDescendant(outputSF, (node) => {
    const leaf = leafOf(node);
    if (!leaf) return;
    outputTokens.push({ ...leaf, pos: node.getStart(outputSF), end: node.end });
    return false;
  });

  if (outputTokens.length === 0) return null;
  if (out?.origins) collectOriginSpans(transformedSF, outputTokens, out.origins);

  // Precompute line starts for both original and output
  function computeLineStarts(text: string): number[] {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) starts.push(i + 1);
    }
    return starts;
  }

  function offsetToLineCol(lineStarts: number[], pos: number): { line: number; col: number } {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, col: pos - lineStarts[lo] };
  }

  const origLineStarts = computeLineStarts(originalCode);
  const outLineStarts = computeLineStarts(outputCode);

  // Collect mappings: output position → original position
  const mappings: Array<{
    genLine: number;
    genCol: number;
    origLine: number;
    origCol: number;
  }> = [];

  // Token cursor — advances as we match AST nodes to output tokens
  let tokenCursor = 0;

  function findNextToken(
    kind: LeafKind,
    text: string,
    within = outputTokens.length
  ): { pos: number } | null {
    const end = Math.min(outputTokens.length, tokenCursor + within);
    for (let i = tokenCursor; i < end; i++) {
      if (outputTokens[i].kind === kind && outputTokens[i].text === text) {
        tokenCursor = i + 1;
        return outputTokens[i];
      }
    }
    return null;
  }

  function addMapping(outPos: number, origPos: number): void {
    if (origPos < 0 || origPos >= originalCode.length) return;
    const gen = offsetToLineCol(outLineStarts, outPos);
    const orig = offsetToLineCol(origLineStarts, origPos);
    mappings.push({ genLine: gen.line, genCol: gen.col, origLine: orig.line, origCol: orig.col });
  }

  // Skip trivia (whitespace, comments) to find the actual token start.
  // This mirrors TypeScript's emitter which calls skipSourceTrivia() on
  // sourceMapRange.pos before recording the mapping.
  function skipTrivia(pos: number): number {
    if (pos < 0 || pos >= originalCode.length) return pos;
    let i = pos;
    while (i < originalCode.length) {
      const ch = originalCode.charCodeAt(i);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
        // space, tab, newline, carriage return
        i++;
      } else if (ch === 47) {
        // '/' — possible comment
        if (i + 1 < originalCode.length && originalCode.charCodeAt(i + 1) === 47) {
          // // line comment — skip to end of line
          i += 2;
          while (i < originalCode.length && originalCode.charCodeAt(i) !== 10) i++;
        } else if (i + 1 < originalCode.length && originalCode.charCodeAt(i + 1) === 42) {
          // /* block comment */ — skip to */
          i += 2;
          while (i + 1 < originalCode.length) {
            if (originalCode.charCodeAt(i) === 42 && originalCode.charCodeAt(i + 1) === 47) {
              i += 2;
              break;
            }
            i++;
          }
        } else {
          break;
        }
      } else {
        break;
      }
    }
    return i;
  }

  // Walk the transformed AST depth-first, matching leaves to output tokens.
  // For statements, also emit a statement-level mapping at the start so that
  // positions between tokens (whitespace, operators) map to the correct line.
  // Iterative (forEachDescendant visits in the same order as a recursive
  // forEachChild walk): an expression can be thousands of levels deep.
  function walkNode(node: ts.Node): false | void {
    const range = ts.getSourceMapRange(node);

    const leaf = leafOf(node);
    if (leaf) {
      // Only map nodes that have a valid source position. A generated leaf
      // still takes its own output token: else the next source leaf with the
      // same text was matched to it (the `b` of a written type `{ b?: U }`
      // for the user's `b` after it). Looked for only nearby, so that one
      // that prints as something else can't skip over the source's leaves.
      if (range.pos < 0 || range.end < 0) {
        findNextToken(leaf.kind, leaf.text, GENERATED_LEAF_LOOKAHEAD);
        return false;
      }

      // Skip leading trivia to get the actual token start in the original
      const origPos = skipTrivia(range.pos);

      const token = findNextToken(leaf.kind, leaf.text);
      if (token) {
        addMapping(token.pos, origPos);
      }
      return false;
    }

    // Non-leaf: its children next (forEachChild order, source order)
  }

  // Walk the full AST for token-level precision
  forEachDescendant(transformedSF, walkNode);

  // Add line-start mappings: for each output line that has at least one
  // token mapping, add a col-0 mapping pointing to the same original line.
  // This ensures positions between tokens (whitespace, keywords like 'const')
  // map correctly for the PositionMapper.
  const lineHasMapping = new Map<number, number>(); // genLine → origLine
  for (const m of mappings) {
    if (!lineHasMapping.has(m.genLine)) {
      lineHasMapping.set(m.genLine, m.origLine);
    }
  }
  for (const [genLine, origLine] of lineHasMapping) {
    mappings.push({ genLine, genCol: 0, origLine, origCol: 0 });
  }

  if (mappings.length === 0) return null;

  // Sort mappings by generated position (required for VLQ encoding)
  mappings.sort((a, b) => a.genLine - b.genLine || a.genCol - b.genCol);

  // Deduplicate: remove consecutive mappings that point to the same generated position
  const deduped: typeof mappings = [];
  for (const m of mappings) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.genLine === m.genLine && prev.genCol === m.genCol) continue;
    deduped.push(m);
  }

  // Encode as VLQ source map
  let vlqMappings = "";
  let prevGenLine = 0;
  let prevGenCol = 0;
  let prevOrigLine = 0;
  let prevOrigCol = 0;

  for (const m of deduped) {
    // Emit semicolons for new lines
    while (prevGenLine < m.genLine) {
      vlqMappings += ";";
      prevGenLine++;
      prevGenCol = 0;
    }

    // Comma separator between segments on the same line
    if (vlqMappings.length > 0 && !vlqMappings.endsWith(";")) {
      vlqMappings += ",";
    }

    // VLQ-encode: genCol, sourceIdx(0), origLine, origCol
    vlqMappings += vlqEncode(m.genCol - prevGenCol);
    vlqMappings += vlqEncode(0); // source index (always 0 — single file)
    vlqMappings += vlqEncode(m.origLine - prevOrigLine);
    vlqMappings += vlqEncode(m.origCol - prevOrigCol);

    prevGenCol = m.genCol;
    prevOrigLine = m.origLine;
    prevOrigCol = m.origCol;
  }

  return {
    version: 3,
    file: fileName.replace(/\.ts$/, ".js"),
    sourceRoot: "",
    sources: [fileName],
    sourcesContent: [originalCode],
    names: [],
    mappings: vlqMappings,
  };
}

/**
 * The printed span of each tagged macro output root in `transformedSF`
 * (origin-tags.ts), pushed onto `out`. A walk of its own, separate from the
 * source map's: the map matches only the leaves that have a source position,
 * while a generated subtree may have none, so this one matches every leaf to
 * the next output leaf of the same kind and text, in document order. A
 * tagged node's span runs from its first matched leaf to the end of its
 * last; one whose leaves matched nothing (keyword-only output) has none.
 */
function collectOriginSpans(
  transformedSF: ts.SourceFile,
  outputTokens: ReadonlyArray<{ kind: LeafKind; text: string; pos: number; end: number }>,
  out: OriginSpan[]
): void {
  interface Open {
    origin: MacroOrigin;
    first?: number;
    last?: number;
  }
  let cursor = 0;
  const open: Open[] = [];
  // Iterative with exit markers: a generated expression can nest thousands
  // of levels deep.
  const stack: Array<ts.Node | Open> = [transformedSF];
  const children: ts.Node[] = [];
  while (stack.length > 0) {
    const top = stack.pop()!;
    if (!("kind" in top)) {
      open.pop();
      if (top.first !== undefined && top.last !== undefined) {
        out.push({ ...top.origin, genStart: top.first, genEnd: top.last });
      }
      continue;
    }
    const node = top;
    const leaf = leafOf(node);
    if (leaf) {
      for (let i = cursor; i < outputTokens.length; i++) {
        const t = outputTokens[i];
        if (t.kind !== leaf.kind || t.text !== leaf.text) continue;
        cursor = i + 1;
        for (const o of open) {
          if (o.first === undefined) o.first = t.pos;
          o.last = t.end;
        }
        break;
      }
      continue;
    }
    const origin = macroOriginOf(node);
    if (origin) {
      const frame: Open = { origin };
      open.push(frame);
      stack.push(frame);
    }
    children.length = 0;
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

/** Base64 VLQ encoding (source map v3 format) */
const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlqEncode(value: number): string {
  let vlq = value < 0 ? (-value << 1) | 1 : value << 1;
  let encoded = "";
  do {
    let digit = vlq & 0x1f;
    vlq >>>= 5;
    if (vlq > 0) digit |= 0x20; // continuation bit
    encoded += VLQ_CHARS[digit];
  } while (vlq > 0);
  return encoded;
}

/**
 * TransformationPipeline - Orchestrates preprocessing and macro transformation
 *
 * This class provides:
 * 1. A unified pipeline that works for all consumers (build tools, IDE, ts-patch)
 * 2. Proper type-aware transformation via VirtualCompilerHost
 * 3. Source map composition for accurate error locations
 * 4. Layered caching for performance
 *
 * Usage:
 * ```typescript
 * const pipeline = createPipeline('./tsconfig.json');
 * const result = pipeline.transform('src/app.ts');
 * console.log(result.code);
 * ```
 */
export function transpileExpanded(
  code: string,
  fileName: string,
  compilerOptions: ts.CompilerOptions,
  options?: {
    sourceMap?: boolean;
    jsx?: ts.JsxEmit;
    /** Module system to emit (default ESNext: imports/exports kept). */
    module?: ts.ModuleKind;
  }
): {
  outputText: string;
  sourceMapText?: string;
  // remove-in 1.0.0: fixMap
  /**
   * @deprecated Always null. The legacy companion-const regex rewrite this
   * described (`const X: Record<string, any> = {}` → `var X = {}`) was
   * removed: derive has not emitted that pattern since PEP-033, and a
   * line-regex rewrite of code is what CLAUDE.md forbids (review #20).
   */
  fixMap?: RawSourceMap | null;
} {
  const emitSourceMap = options?.sourceMap ?? true;
  // `code` is already expanded. Leave out the project's `plugins`: a
  // ts-patched TypeScript applies each `{ "transform": ... }` entry in
  // transpileModule too, which would run the typesugar transformer a second
  // time over its own output (a @typeclass companion emitted twice).
  const { plugins: _plugins, ...transpileOptions } = compilerOptions;

  const result = ts.transpileModule(code, {
    transformers: { before: [bareWriteTargets()], after: [typeScriptParentheses()] },
    compilerOptions: {
      ...transpileOptions,
      module: options?.module ?? ts.ModuleKind.ESNext,
      target: compilerOptions.target ?? ts.ScriptTarget.ESNext,
      sourceMap: emitSourceMap,
      declaration: false,
      declarationMap: false,
      isolatedModules: false,
      jsx: options?.jsx,
    },
    fileName,
  });
  return {
    outputText: result.outputText,
    sourceMapText: result.sourceMapText ?? undefined,
    fixMap: null,
  };
}

/**
 * Cache for incremental strict typechecking.
 * Stores per-file results from the previous strict typecheck run so
 * only changed files (and their dependents) need re-checking.
 */
interface StrictTypecheckCache {
  /** Hash of effective content (expanded or original) per file from last run */
  effectiveHashes: Map<string, string>;
  /** The text as written of each expanded file at the last run */
  written: ReadonlyMap<string, string>;
  /** Per-file diagnostics (syntactic + semantic) from last run */
  fileDiagnostics: Map<string, readonly ts.Diagnostic[]>;
  /** Previous expanded program for ts.createProgram structural reuse */
  expandedProgram: ts.Program | null;
  /** The files of the program at the last run */
  programFiles: ReadonlySet<string>;
  /** The {@link TransformationPipeline.installedTexts} at the last run */
  installed: ReadonlyMap<string, string | undefined>;
}

const emptyStrictCache = (): StrictTypecheckCache => ({
  effectiveHashes: new Map(),
  written: new Map(),
  fileDiagnostics: new Map(),
  expandedProgram: null,
  programFiles: new Set(),
  installed: new Map(),
});

export class TransformationPipeline {
  private host: VirtualCompilerHost;
  private program: ts.Program | null = null;
  /** The program that a failed result comes from. In another one the file is tried again. */
  private readonly failedIn = new WeakMap<TransformResult, WeakRef<ts.Program>>();
  private cache: TransformCache;
  private diskCache: DiskTransformCache | null = null;
  /** What the project's files say to files that don't import them. Made on first use. */
  private projectFiles: ProjectFiles | undefined;
  /** What {@link ProjectFiles} knows of each file, for the disk cache to keep. */
  private projectFacts = new Map<string, FileFacts>();
  /** The key, the project and the {@link manifestsNow} as the Program holds them. */
  private held:
    | { readonly key: string; readonly project: ProjectState; readonly manifests: string }
    | undefined;
  /**
   * The package manifests and install lists that changed after a file that rests on them was
   * expanded. Until it is expanded again its record names the old one, whatever the Program holds.
   */
  private readonly changedManifests = new Set<string>();
  /**
   * The hashes of macro packages' files, asked for once: a process loads a macro once, so
   * expanding again after an edit to it would give the same.
   */
  private readonly bytes = new Map<string, string>();
  /** Whose checker the disk cache's entries are made with ({@link checkerKey}). */
  private checkerInKey: string | undefined;
  private verbose: boolean;
  private transformerConfig: MacroTransformerConfig;
  /** What of it changes the output. */
  private configInKey: MacroTransformerConfig;
  private customReadFile: (fileName: string) => string | undefined;
  private fileNames: string[];
  /** Content hash cache for dependency validation */
  private contentHashes = new Map<string, string>();
  /** Side pipeline for files outside this pipeline's Program. */
  private outOfProject: TransformationPipeline | undefined;
  /** True for such a side pipeline (it never spawns further ones). */
  private isOutOfProjectPipeline = false;
  /** Gives the transformer factory, reused across all file transforms, or throws what stopped it */
  private cachedTransformerFactory: (() => ts.TransformerFactory<ts.SourceFile>) | null = null;
  /** The {@link ambientModules} of the Program they were read from. */
  private ambient: (AmbientModules & { program: ts.Program | null }) | undefined;
  /** What each file imports itself, for the Program it was read from */
  private imports:
    | { program: ts.Program | null; byFile: Map<string, readonly ResolvedImport[]> }
    | undefined;
  /** Cache for incremental strict typechecking */
  private strictCache = emptyStrictCache();
  /** See {@link programMaker}. */
  private maker: { readonly with7: ReturnType<typeof projectProgramMaker> } | undefined;

  constructor(
    private compilerOptions: ts.CompilerOptions,
    fileNames: string[],
    private options: PipelineOptions = {}
  ) {
    assertSupportedTypeScript(ts);
    this.verbose = options.verbose ?? false;
    this.transformerConfig = {
      verbose: this.verbose,
      trackExpansions: true, // Always track — needed for CodeLens, inlay hints, expand preview
      ...options.transformerConfig,
    };
    const { verbose: _verbose, ...configInKey } = this.transformerConfig;
    this.configInKey = configInKey;
    this.customReadFile = options.readFile ?? ts.sys.readFile;
    this.fileNames = fileNames;

    // Create layered cache with dependency tracking
    this.cache = new TransformCache({ maxSize: options.maxCacheSize ?? 1000 });

    // Create disk cache if enabled
    if (options.diskCache) {
      const cacheDir =
        typeof options.diskCache === "string" ? options.diskCache : ".typesugar-cache/transforms";
      const setting = (name: string): unknown =>
        options.config
          ? typesugarConfig.runWith(options.config, () => typesugarConfig.get(name))
          : typesugarConfig.get(name);
      if (options.projectChecker) {
        this.checkerInKey = checkerKey(compilerOptions, setting("checker"));
      }
      this.diskCache = new DiskTransformCache(cacheDir);
      if (this.verbose) {
        console.log(`[typesugar] Disk cache enabled at ${cacheDir}`);
      }
    }

    // Create virtual host that serves preprocessed content
    this.host = new VirtualCompilerHost({
      compilerOptions,
      readFile: this.customReadFile,
      fileExists: options.fileExists,
    });

    // Not waited for: a hash that is made before it has loaded uses the fallback.
    initHasher().catch(() => {
      /* ignore - fallback available */
    });
  }

  /**
   * Create a pipeline with async initialization.
   * Use this for optimal hashing performance (xxhash64 instead of its fallback).
   */
  static async create(
    compilerOptions: ts.CompilerOptions,
    fileNames: string[],
    options: PipelineOptions = {}
  ): Promise<TransformationPipeline> {
    await initHasher();
    return new TransformationPipeline(compilerOptions, fileNames, options);
  }

  /**
   * Run `fn` with this pipeline's project config current (see `PipelineOptions.config`),
   * and the project's library names (see `inProject`).
   */
  private withProjectConfig<T>(fn: () => T): T {
    const snapshot = this.options.config;
    return inProject(this.compilerOptions.configFilePath, () =>
      snapshot ? typesugarConfig.runWith(snapshot, fn) : fn()
    );
  }

  /**
   * Transform a single file
   */
  transform(fileName: string): TransformResult {
    return this.withProjectConfig(() => {
      try {
        return this.transformFile(fileName);
      } catch (error) {
        // Whatever the macros made, some of it rests on an answer that is missing.
        if (!(error instanceof ProjectCheckerError)) throw error;
        profiler.end("transform");
        const original = this.customReadFile(fileName) ?? "";
        const diagnostics = [unansweredIn(path.normalize(fileName), error)];
        return { ...this.createEmptyResult(fileName), original, code: original, diagnostics };
      }
    });
  }

  private transformFile(fileName: string, isRetry = false): TransformResult {
    const transformStart = PROFILING_ENABLED ? performance.now() : 0;
    profiler.start("transform");

    const normalizedFileName = path.normalize(fileName);

    // Read original content
    const readStart = PROFILING_ENABLED ? performance.now() : 0;
    const original = this.customReadFile(normalizedFileName);
    const readMs = PROFILING_ENABLED ? performance.now() - readStart : 0;

    if (!original) {
      profiler.end("transform");
      return this.createEmptyResult(normalizedFileName);
    }

    // Update content hash
    const hashStart = PROFILING_ENABLED ? performance.now() : 0;
    const contentHash = hashContent(original);
    const hashMs = PROFILING_ENABLED ? performance.now() - hashStart : 0;
    this.noteHash(normalizedFileName, contentHash);

    // Check cache with dependency validation
    const cacheCheckStart = PROFILING_ENABLED ? performance.now() : 0;
    const now = this.now();
    const cached = this.checkCache(normalizedFileName, contentHash, now);
    const cacheCheckMs = PROFILING_ENABLED ? performance.now() - cacheCheckStart : 0;

    if (cached) {
      if (this.verbose) {
        console.log(`[typesugar] Cache hit for ${normalizedFileName}`);
      }
      profiler.end("transform");
      return cached;
    }

    this.dropOldProgram(normalizedFileName, now);

    // Check disk cache if in-memory missed
    if (this.diskCache) {
      // Read again, as in checkCache: nobody reports an edited declaration file.
      const diskCached = this.diskCache.get(normalizedFileName, contentHash, now);
      if (diskCached) {
        const { record } = diskCached;
        // Parse source map from JSON string
        const sourceMap: RawSourceMap | null = diskCached.sourceMap
          ? (JSON.parse(diskCached.sourceMap) as RawSourceMap)
          : null;
        const changed = diskCached.code.trimEnd() !== original.trimEnd();
        const result: TransformResult = {
          original,
          code: diskCached.code,
          sourceMap,
          mapper: sourceMap
            ? createPositionMapper(sourceMap, original, diskCached.code)
            : new IdentityPositionMapper(),
          checked: diskCached.checked && {
            ...diskCached.checked,
            mapper: createPositionMapper(
              diskCached.checked.sourceMap,
              original,
              diskCached.checked.code
            ),
          },
          changed,
          // Replay the diagnostics recorded with the entry -- a cache hit
          // must not silently drop a macro error (review finding #15).
          diagnostics: (diskCached.diagnostics ?? []) as TransformDiagnostic[],
          dependencies: new Set(Object.keys(record.dependencies)),
          readFiles: new Set(
            Object.entries(record.dependencies)
              .filter(([, hash]) => isHashOfRead(hash))
              .map(([file]) => file)
          ),
          ...apartFromDependencies(record),
          ...(diskCached.expectedErrors ? { expectedErrors: diskCached.expectedErrors } : {}),
          ...(diskCached.unerasable ? { unerasable: diskCached.unerasable } : {}),
        };

        // Transpile cached TS to JS if requested
        if (this.options.emitJs && changed) {
          this.applyTranspileStep(result, normalizedFileName, sourceMap);
        }

        // Populate in-memory cache (don't write back to disk)
        this.cache.setTransformed(normalizedFileName, { result, record });
        if (this.verbose) {
          console.log(`[typesugar] Disk cache hit for ${normalizedFileName}`);
        }
        profiler.end("transform");
        return result;
      }
    }

    // Ensure program exists (lazy creation)
    this.ensureProgram();

    // Get preprocessed content from host
    const preprocessStart = PROFILING_ENABLED ? performance.now() : 0;
    const preprocessed = this.host.getPreprocessedFile(normalizedFileName);
    const preprocessMs = PROFILING_ENABLED ? performance.now() - preprocessStart : 0;
    const preprocessMap = preprocessed?.map ?? null;
    let codeForTransform = preprocessed?.code ?? original;

    // Labeled blocks in expression position (`const r = seq: {...}`, PEP-066):
    // move them to statement position and report TS9223 for `yield:` inside a
    // generator (arrow-comprehension-preprocess.ts). Only for the labels the
    // file imports whose macro returns a value: the text rewrite commits to
    // the macro before the AST dispatch can run, so the imports are scanned
    // first (the scan re-runs later in the transformer; it is idempotent).
    const codeBeforeLabels = codeForTransform;
    const labelSyntax = this.labelExpressionSyntax(normalizedFileName, codeForTransform);
    const rewritten = rewriteLabeledText(codeForTransform, normalizedFileName, labelSyntax);
    const compResult: PreprocessResult = {
      ...rewritten,
      diagnostics: [
        ...rewritten.diagnostics,
        ...unimportedLabelExpressionHints(codeForTransform, normalizedFileName, labelSyntax),
      ],
    };
    let compMap: RawSourceMap | null = null;
    if (compResult.changed) {
      codeForTransform = compResult.source;
      compMap = compResult.sourceMap ?? null;
    }
    // Comprehension-preprocessor diagnostics are positioned in the
    // HKT-preprocessed text: map them back through the HKT map only.
    const hktMapper =
      preprocessed && preprocessMap
        ? createPositionMapper(preprocessMap, original, preprocessed.code)
        : null;
    const compDiagnostics: TransformDiagnostic[] = compResult.diagnostics.map((d) =>
      mapDiagnosticToOriginal(
        {
          file: normalizedFileName,
          start: d.start,
          length: d.length,
          message: d.message,
          severity: d.severity,
          code: d.code,
          data: d.data,
        },
        hktMapper,
        codeBeforeLabels,
        original
      )
    );

    // The CHECKER must see the same text: macros (e.g. do-notation inferring a
    // bind's type constructor) query types of the rewritten nodes. It does
    // already (serveLabelRewrites), except for a block that parses as written,
    // on the line after a bare `return`; for a file of an installed package; and
    // when a label the file imports has changed where it is re-exported from.
    const held = this.program?.getSourceFile(normalizedFileName);
    const callText = () => held && this.host.getCallText(held.fileName);
    if (held && (callText()?.original ?? held.text) !== codeForTransform) {
      this.host.setContentOverride(
        held.fileName,
        compResult.changed ? codeForTransform : undefined,
        codeBeforeLabels
      );
      this.replaceProgram();
    }
    const calls = callText();
    if (calls) codeForTransform = calls.source;

    // A file outside the Program (not in tsconfig's file list and not
    // imported by it -- a test file next to the project, a bundler handing
    // us some dist/*.js). Running macros on a detached SourceFile makes every
    // checker call throw (CLAUDE.md "Calling the type checker on
    // macro-generated nodes"), so either give it a Program of its own or
    // leave it untouched.
    if (!this.program?.getSourceFile(normalizedFileName)) {
      const isJs = /\.[cm]?jsx?$/.test(normalizedFileName);
      if (!this.isOutOfProjectPipeline && !(isJs && !this.compilerOptions.allowJs)) {
        // One side pipeline for all such files (its roots grow as they
        // arrive): real types, without growing -- and rebuilding -- the
        // project's own Program for every stray file.
        if (!this.outOfProject) {
          this.outOfProject = new TransformationPipeline(this.compilerOptions, [], {
            ...this.options,
            readFile: this.customReadFile,
            // One manifest per cache dir: only the main pipeline writes it.
            diskCache: false,
          });
          this.outOfProject.isOutOfProjectPipeline = true;
        }
        this.outOfProject.addRootFile(normalizedFileName);
        profiler.end("transform");
        return this.outOfProject.transform(normalizedFileName);
      }
      if (this.verbose) {
        console.log(
          `[typesugar] Skipping ${normalizedFileName}: not part of the TypeScript program`
        );
      }
      profiler.end("transform");
      const result: TransformResult = {
        original,
        code: original,
        sourceMap: null,
        mapper: new IdentityPositionMapper(),
        changed: false,
        diagnostics: [],
        dependencies: new Set(),
      };
      const { key, project } = this.held!;
      const { forAll, installed } = project;
      const nothing = { dependencies: {}, imports: [], answers: [], notCacheable: [] };
      const record: ResultRecord = { contentHash, key, forAll, installed, ...nothing };
      this.cache.setTransformed(normalizedFileName, { result, record });
      return result;
    }

    // Get or create source file
    const sourceFile = this.getSourceFile(normalizedFileName, codeForTransform);
    if (!sourceFile) {
      profiler.end("transform");
      return this.createEmptyResult(normalizedFileName);
    }

    // Extract dependencies from source file
    const { dependencies, imports, isMoved } = this.extractDependencies(
      sourceFile,
      normalizedFileName
    );
    if (isMoved && !isRetry) return this.transformAfresh(fileName);

    // Run macro transformer
    const transformerStart = PROFILING_ENABLED ? performance.now() : 0;
    const readHashes = new Map<string, string>();
    const {
      result: {
        code: transformed,
        map: transformMap,
        checked,
        diagnostics: rawMacroDiagnostics,
        printMs,
        expansions,
        failed,
      },
      files: macroReadFiles,
      answers,
      imports: askedImports,
      ofWholeProject,
      ofProjectImports,
      notCacheable,
    } = collectFileDependencies(
      () => this.runMacroTransformer(sourceFile, codeForTransform),
      // Hashed as the macro is about to read it: hashed any later, a save in
      // between would store what the old contents gave as current.
      (file) => readHashes.set(file, this.readFileHash(file, false))
    );

    imports.push(...askedImports);

    const reads = crossFileReadsOf(this.program, sourceFile);
    // A package's module that another file's import brought into the Program, or may bring.
    const ledTo = this.leadsFrom([normalizedFileName, ...dependencies]);
    const isBroughtIn = [...(reads?.packages ?? [])].some((file) => !ledTo(file));
    if (isBroughtIn && !isRetry && this.lacksFoundFile()) return this.transformAfresh(fileName);
    // A package that a macro looked for in vain counts as an import of this file that leads
    // nowhere: the result stands only while it does.
    const mode = importModeOf(sourceFile, this.compilerOptions);
    const missing = [...(reads?.missing ?? [])].map(
      (name): ResolvedImport => [normalizedFileName, name, null, mode]
    );
    imports.push(...missing);
    if (!isRetry && !leadToTheSame(missing, this.leadsTo)) return this.transformAfresh(fileName);

    // Expanded with what other files say: their types, or what a function there
    // promises. An edit of one that nobody reported would leave a check out that
    // is needed now, and be cached as current.
    if (reads && (reads.isExpanded || reads.used.size > 0)) {
      const behind = this.declarationsBehind(reads.used, [normalizedFileName, ...dependencies]);
      behind.files.forEach((dep) => dependencies.add(dep));
      reads.seen.forEach((dep) => dependencies.add(path.normalize(dep)));
      imports.push(...this.thatCanMove(behind.imports));
      const isOutdated =
        !leadToTheSame(behind.imports, this.leadsTo) ||
        this.isProgramOld(dependencies, reads.used.size > 0);
      if (isOutdated && !isRetry) return this.transformAfresh(fileName);
    }

    // Files the macros read (includeStr, comptime fs, schema providers) are
    // dependencies too: editing one re-expands this file (PEP-067 Wave 1).
    // Added after the block above, which is about files of the Program.
    for (const file of macroReadFiles) dependencies.add(file);
    // Where no package manager's list says what is installed.
    for (const manifest of this.unlistedPackages()) dependencies.add(manifest);
    for (const file of this.linkedBehindInstalled()) dependencies.add(file);

    const record: ResultRecord = {
      contentHash,
      key: this.held!.key,
      dependencies: this.hashesOf(dependencies, readHashes),
      imports,
      forAll: this.held!.project.forAll,
      installed: this.held!.project.installed,
      ...(ofWholeProject ? { projectTexts: this.held!.project.texts } : {}),
      ...(ofProjectImports || isBroughtIn ? { projectImports: this.held!.project.imports } : {}),
      // A macro package is loaded once, so its files are hashed as they were then.
      answers: [
        ...answers,
        ...[...linkedMacroFiles()].map(([file, hash]) => ["bytes", file, hash] as const),
      ],
      notCacheable,
    };

    // Macro diagnostics are positioned in `codeForTransform` (after the HKT
    // and comprehension rewrites, which shift text: +6 chars per `F<A>`,
    // more for an injected import). Map them back to the ORIGINAL source
    // (review finding #12).
    const preMap = composeSourceMapChain([calls?.sourceMap, compMap, preprocessMap]);
    const preMapper =
      preMap && codeForTransform !== original
        ? createPositionMapper(preMap, original, codeForTransform)
        : null;
    const diagnostics = rawMacroDiagnostics.map((d) =>
      mapDiagnosticToOriginal(d, preMapper, codeForTransform, original)
    );
    // Of the text that was expanded, and so are the directives that accept it:
    // a label in an expression doesn't parse as written.
    const unerasable =
      this.compilerOptions.erasableSyntaxOnly &&
      unerasableSyntax(sourceFile, this.compilerOptions)
        .filter((span) => !acceptsError(sourceFile, span.start))
        .map((span) => mapSpanToOriginal(preMapper, span.start, span.length));
    const expectedErrors = usedDirectivesAsWritten(sourceFile, original);
    const unanswered = unansweredByProject(this.program);
    if (unanswered) throw unanswered;
    const transformerMs = PROFILING_ENABLED ? performance.now() - transformerStart : 0;

    // Compose source maps
    // Chain: original → (preprocess) → (expr-comp rewrite) → (calls) → transform.
    // composeSourceMapChain expects outermost first (closest to final).
    const toWritten = (map: RawSourceMap | null): RawSourceMap | null =>
      composeSourceMapChain([map, calls?.sourceMap, compMap, preprocessMap]);
    const composedMap = toWritten(transformMap);
    const checkedMap = checked ? toWritten(checked.map) : null;

    // Create position mapper
    const mapper = createPositionMapper(composedMap, original, transformed);

    // Determine if file changed (normalize trailing whitespace — the TS printer
    // always adds a trailing newline, causing false-positive diffs for unchanged files)
    const changed = transformed.trimEnd() !== original.trimEnd();

    const result: TransformResult = {
      original,
      code: transformed,
      checked: checked && {
        code: checked.code,
        sourceMap: checkedMap,
        mapper: createPositionMapper(checkedMap, original, checked.code),
        erasedReads: checked.erasedReads,
      },
      sourceMap: composedMap,
      mapper,
      changed,
      diagnostics: compDiagnostics.length > 0 ? [...compDiagnostics, ...diagnostics] : diagnostics,
      dependencies,
      readFiles: macroReadFiles,
      ...apartFromDependencies(record),
      expansions,
      ...(expectedErrors.length > 0 ? { expectedErrors } : {}),
      ...(unerasable ? { unerasable } : {}),
      ...(failed !== undefined ? { failed } : {}),
    };

    // Transpile to JS if requested
    if (this.options.emitJs && changed) {
      this.applyTranspileStep(result, normalizedFileName, composedMap);
    }

    // Cache the result with dependencies. The cause of a failure can be in a file
    // that isn't one of them: an import of an unapproved package stops every file.
    if (failed !== undefined && this.program) this.failedIn.set(result, new WeakRef(this.program));
    this.cacheResult(
      normalizedFileName,
      result,
      record,
      failed === undefined && checkerKeyOf(this.program) === this.checkerInKey
    );

    const totalMs = PROFILING_ENABLED ? performance.now() - transformStart : 0;

    // Record per-file timing breakdown
    if (PROFILING_ENABLED) {
      const fileTimings: FileTimings = {
        fileName: normalizedFileName,
        readMs,
        hashMs,
        cacheCheckMs,
        preprocessMs,
        transformMs: transformerMs,
        printMs: printMs ?? 0,
        totalMs,
      };
      profiler.recordFileTimings(fileTimings);
    }

    profiler.end("transform");

    if (this.verbose) {
      console.log(`[typesugar] Transformed ${normalizedFileName} (changed: ${changed})`);
      if (preprocessed) {
        console.log(`[typesugar]   Preprocessed: yes`);
      }
      console.log(`[typesugar]   Dependencies: ${dependencies.size}`);
      console.log(`[typesugar]   Diagnostics: ${diagnostics.length}`);
    }

    return result;
  }

  /**
   * Transform all files in the project
   */
  transformAll(): Map<string, TransformResult> {
    const results = new Map<string, TransformResult>();
    for (const fileName of this.fileNames) {
      results.set(fileName, this.transform(fileName));
    }
    return results;
  }

  /**
   * Invalidate cache for a file and its dependents
   */
  invalidate(fileName: string): void {
    const normalizedFileName = path.normalize(fileName);
    this.host.invalidate(normalizedFileName);
    this.contentHashes.delete(normalizedFileName);
    this.projectFiles?.forget();
    this.outOfProject?.invalidate(normalizedFileName);

    // Invalidate this file and all files that depend on it
    this.cache.invalidate(normalizedFileName);

    // The ts.Program (and the transformer factory, which captures it) holds
    // the PRE-edit SourceFile; keeping it would serve the old AST to the
    // macro transformer (and old types to the checker). Rebuild lazily,
    // passing the old program for structural reuse of unchanged files
    // (review finding #4).
    this.resetProgram();

    // Also invalidate disk cache for this file
    if (this.diskCache) {
      this.diskCache.invalidate(normalizedFileName);
    }

    if (this.verbose) {
      const dependents = this.cache.getTransitiveDependents(normalizedFileName);
      if (dependents.size > 0) {
        console.log(
          `[typesugar] Invalidated ${normalizedFileName} and ${dependents.size} dependents`
        );
      }
    }
  }

  /** Add a root file to this pipeline's Program (rebuilt lazily). */
  addRootFile(fileName: string): void {
    const normalized = path.normalize(fileName);
    if (!this.fileNames.includes(normalized)) this.setRootFiles([...this.fileNames, normalized]);
  }

  /**
   * The root files of this pipeline's Program (rebuilt lazily) from now on. False when they are
   * the ones it has.
   */
  setRootFiles(fileNames: readonly string[]): boolean {
    const isSame =
      fileNames.length === this.fileNames.length &&
      fileNames.every((fileName, i) => fileName === this.fileNames[i]);
    if (isSame) return false;
    this.fileNames = [...fileNames];
    this.projectFiles?.forget();
    this.resetProgram();
    return true;
  }

  /**
   * The kept result of each file that {@link transform} would give again. For a host that keeps a
   * result until its files change, such as Rollup's watch: it can rest on more, such as what is
   * installed. Asked for all at once, as most of what they are compared with is the same.
   */
  currentResults(): Map<string, TransformResult> {
    // A file that has joined the project since has a result in both: the project's counts.
    const results = this.outOfProject?.currentResults() ?? new Map<string, TransformResult>();
    this.withProjectConfig(() => {
      const now = this.now();
      for (const [file] of this.cache.entries()) {
        const hash = this.getContentHash(file, true);
        const result = hash !== undefined && this.checkCache(file, hash, now);
        if (result) results.set(file, result);
      }
    });
    return results;
  }

  /**
   * Files whose cached transform depends (transitively) on `fileName` -- the
   * ones that may give something else after `fileName` changes (for Vite's HMR). After {@link invalidate},
   * also those that rest on what the project's files import, if that is no longer the same: the
   * function of a method can be imported by a name that only another file has.
   */
  getDependents(fileName: string): Set<string> {
    const dependents = new Set([
      ...this.cache.getTransitiveDependents(path.normalize(fileName)),
      ...(this.outOfProject?.getDependents(fileName) ?? []),
    ]);
    let now: string | undefined;
    for (const [file, { record }] of this.cache.entries()) {
      if (record.projectImports === undefined) continue;
      now ??= this.withProjectConfig(() => this.project().imports);
      if (record.projectImports !== now) dependents.add(file);
    }
    return dependents;
  }

  /**
   * Full invalidation (e.g., tsconfig change)
   */
  invalidateAll(): void {
    this.outOfProject = undefined;
    this.host.invalidateAll();
    this.cache.clear();
    this.contentHashes.clear();
    this.projectFiles?.forget();
    // Save old program for incremental recompilation
    this.oldProgram = this.program;
    this.program = null;
    this.cachedTransformerFactory = null;
    // Note: We don't clear disk cache on invalidateAll() since it's project-wide
    // and expensive to rebuild. The disk cache has its own versioning.
  }

  /**
   * Lightweight invalidation for single-file content changes (e.g., playground).
   * Resets the TypeScript program for incremental recompilation but preserves
   * the cached transformer factory, which is expensive to recreate.
   */
  invalidateContent(fileName: string): void {
    const normalizedFileName = path.normalize(fileName);
    this.host.invalidate(normalizedFileName);
    this.contentHashes.delete(normalizedFileName);
    this.projectFiles?.forget();
    this.cache.invalidate(normalizedFileName);
    // Reset program and transformer factory — the factory captures a reference
    // to the program at creation time, so it must be recreated when the program changes.
    this.oldProgram = this.program;
    this.program = null;
    this.cachedTransformerFactory = null;
  }

  /**
   * Get cache statistics for debugging
   */
  getCacheStats(): {
    transformedCount: number;
    accessOrderLength: number;
  } {
    return this.cache.getStats();
  }

  /**
   * Print profiling report (if TYPESUGAR_PROFILE=1)
   */
  printProfilingReport(): void {
    profiler.printReport();
  }

  /**
   * Get profiling report as string (if TYPESUGAR_PROFILE=1)
   */
  getProfilingReport(): string {
    return profiler.generateReport();
  }

  /**
   * Reset profiling data
   */
  resetProfiling(): void {
    profiler.reset();
  }

  /**
   * Cleanup method - saves caches to disk and prints profiling report.
   * Call this when the pipeline is done (e.g., in unplugin's buildEnd hook).
   */
  cleanup(): void {
    // Save disk transform cache if enabled
    if (this.diskCache) {
      this.diskCache.removeUnused();
      if (this.projectFacts.size > 0) {
        this.diskCache.saveFacts(this.now().key, this.projectFacts);
      }
      if (this.verbose) {
        console.log(`[typesugar] ${this.diskCache.getStatsString()}`);
      }
    }

    // Print profiling report if enabled
    this.printProfilingReport();
  }

  /**
   * Typecheck expanded output (strict mode).
   * Transforms all files and typechecks the result to catch macro bugs.
   *
   * Respects `options.strict`:
   * - `true`: Full typecheck of all files every time
   * - `"incremental"`: Only re-check files whose expanded output changed
   * - `false`/`undefined`: Returns empty (caller should not call in this case)
   *
   * A project with TypeScript 7.1 is checked by that, which checks every file again.
   *
   * @returns Array of diagnostics from typechecking expanded code
   */
  strictTypecheck(): ts.Diagnostic[] {
    const mode = this.options.strict;
    if (!mode) return [];

    return this.withProjectConfig(() => {
      if (mode !== "incremental") return this.fullStrictTypecheck();
      const installed = this.renewIfInstalledChanged();
      if (!this.programMaker()) return this.incrementalStrictTypecheck(installed);
      const diagnostics = this.fullStrictTypecheck();
      this.strictCache.installed = this.installedTexts(installed);
      return diagnostics;
    });
  }

  /** Makes the program that is checked by the project's own TypeScript 7.1: the last one, changed. */
  private programMaker(): ReturnType<typeof projectProgramMaker> {
    const { configFilePath } = this.compilerOptions;
    this.maker ??= {
      with7:
        typeof configFilePath === "string"
          ? projectProgramMaker(configFilePath, { noEmit: true })
          : undefined,
    };
    return this.maker.with7;
  }

  /**
   * The files of installed packages can be behind the types of any other, and nobody reports a
   * change in them. A Program would take over from an older one where its imports lead.
   * @returns their texts, to be kept once the check is done
   */
  private renewIfInstalledChanged(): Map<string, string | undefined> {
    const installed = this.installedTexts();
    const { installed: last } = this.strictCache;
    if ([...last].some(([f, text]) => installed.has(f) && installed.get(f) !== text)) {
      this.resetProgram();
      this.oldProgram = null;
      this.strictCache = emptyStrictCache();
    }
    return installed;
  }

  /**
   * The files the strict check expands and reports on: the ones tsconfig lists, and those that
   * only an import reaches, in the project and in the source of linked packages. Lazy: when a
   * file was created or deleted, expanding one that imports it makes a new Program, which can
   * reach others.
   */
  private *strictFiles(): Generator<string> {
    const done = new Set<string>();
    for (let hasMore = true; hasMore; ) {
      hasMore = false;
      const program = this.getProgram();
      const reached = program
        .getSourceFiles()
        .filter((file) => isProjectSource(program, file) && !file.fileName.endsWith(".json"));
      for (const fileName of [...this.fileNames, ...reached.map((file) => file.fileName)]) {
        const normalized = path.normalize(fileName);
        if (done.has(normalized)) continue;
        done.add(normalized);
        hasMore = true;
        yield fileName;
      }
    }
  }

  /**
   * The expanded files of this pipeline's current transforms, for the
   * expanded-program check, keyed by normalized path; each map goes to the
   * text as written (the pipeline composes the preprocessing layers into it).
   */
  private expandedCheckInput(): {
    expanded: Map<string, ExpandedCheckFile>;
    written: Map<string, string>;
    effective: Map<string, string>;
    usedDirectives: Map<string, readonly number[]>;
    unerasable: Map<string, readonly ts.TextSpan[]>;
    reportedMembers: Map<string, readonly number[]>;
  } {
    const expanded = new Map<string, ExpandedCheckFile>();
    const written = new Map<string, string>();
    const effective = new Map<string, string>();
    const usedDirectives = new Map<string, readonly number[]>();
    const unerasable = new Map<string, readonly ts.TextSpan[]>();
    const reportedMembers = new Map<string, readonly number[]>();
    for (const fileName of this.strictFiles()) {
      const result = this.transform(fileName);
      const normalized = path.normalize(fileName);
      if (result.expectedErrors) usedDirectives.set(normalized, result.expectedErrors);
      if (result.unerasable) unerasable.set(normalized, result.unerasable);
      const members = result.diagnostics.filter((d) => d.code === TS9228.code);
      if (members.length > 0)
        reportedMembers.set(
          normalized,
          members.map((d) => d.start)
        );
      const { code, sourceMap } = result.checked ?? result;
      effective.set(normalized, hashContent(result.changed ? code : result.original));
      if (!result.changed) continue;
      expanded.set(normalized, {
        text: code,
        map: () => sourceMap,
        erasedReads: () => result.checked?.erasedReads,
        mapsTo: "written",
      });
      written.set(normalized, result.original);
    }
    return { expanded, written, effective, usedDirectives, unerasable, reportedMembers };
  }

  /**
   * The expanded-program check (transformer-core `checkExpandedProgram`,
   * PEP-060 item 3 W1) over this pipeline's expansion, its diagnostics at the
   * positions as written. `files`: only those files' diagnostics (and no
   * global ones).
   */
  private runExpandedCheck(
    input: ReturnType<TransformationPipeline["expandedCheckInput"]>,
    files?: ReadonlySet<string>
  ): { program: ts.Program; diagnostics: ts.Diagnostic[] } {
    this.ensureProgram();
    const program = this.program!;
    const result = checkExpandedProgram({
      program,
      host: this.host,
      rootNames: this.fileNames,
      options: this.compilerOptions,
      expanded: input.expanded,
      key: (f) => path.normalize(f),
      written: (k) => {
        const text = input.written.get(k);
        return text === undefined ? undefined : { text, layers: [] };
      },
      usedDirectives: (k) => input.usedDirectives.get(k),
      unerasable: (k) => input.unerasable.get(k),
      reportedMembers: (k) => input.reportedMembers.get(k),
      files,
      reuse: this.strictCache.expandedProgram ?? program,
      makeProgram: this.programMaker(),
    });
    return { program: result.program, diagnostics: result.diagnostics };
  }

  /**
   * Full strict typecheck — checks every file. Used when `strict: true`.
   */
  private fullStrictTypecheck(): ts.Diagnostic[] {
    profiler.start("strictTypecheck");
    const input = this.expandedCheckInput();
    const { diagnostics } = this.runExpandedCheck(input);
    const elapsed = profiler.end("strictTypecheck");
    if (this.verbose) {
      console.log(
        `[typesugar] Strict typecheck: ${diagnostics.length} diagnostics, ` +
          `${input.effective.size} files (${elapsed.toFixed(0)}ms)`
      );
    }
    return diagnostics;
  }

  /**
   * Incremental strict typecheck — only re-checks files whose effective
   * content (expanded or original) changed since the last run, plus their
   * transitive dependents. Checks every file on the first run, and when a file
   * came into the program or left it, or an installed package has changed.
   */
  private incrementalStrictTypecheck(
    installed: ReadonlyMap<string, string | undefined>
  ): ts.Diagnostic[] {
    profiler.start("strictTypecheck");

    // 1. Transform all files, collect expanded code + effective hashes
    const input = this.expandedCheckInput();
    const currentEffectiveHashes = input.effective;

    // Those with nothing to expand, such as a `.d.ts` or JSON: others rest on them too.
    const program = this.getProgram();
    const notExpanded: string[] = [];
    for (const file of program.getSourceFiles()) {
      const { fileName, text } = file;
      const normalized = path.normalize(fileName);
      if (currentEffectiveHashes.has(normalized)) continue;
      if (isInstalled(fileName) || program.isSourceFileDefaultLibrary(file)) continue;
      currentEffectiveHashes.set(normalized, hashContent(text));
      notExpanded.push(normalized);
    }

    // 2. Determine which files changed since the last strict typecheck. When a
    //    file came or went, an import may lead somewhere else, also in a file that
    //    didn't change, and the previous expanded program would keep the old
    //    answer: that counts as a first run.
    const programFiles = new Set(program.getSourceFiles().map((f) => f.fileName));
    const { programFiles: before } = this.strictCache;
    const isFirstRun =
      before.size !== programFiles.size || [...programFiles].some((f) => !before.has(f));
    if (isFirstRun) this.strictCache.expandedProgram = null;
    const changedFiles = new Set<string>();
    if (!isFirstRun) {
      for (const [normalized, currentHash] of currentEffectiveHashes) {
        if (this.strictCache.effectiveHashes.get(normalized) !== currentHash) {
          changedFiles.add(normalized);
        }
      }
    }

    // 3. Expand to include transitive dependents
    const filesToCheck = new Set(changedFiles);
    for (const changed of changedFiles) {
      for (const dep of this.cache.getTransitiveDependents(changed)) filesToCheck.add(dep);
    }
    // An edit that leaves the expansion as it was still moves the file's own
    // errors, and can add or fix one in code that a macro discards.
    for (const [normalized, text] of input.written) {
      if (this.strictCache.written.get(normalized) !== text) filesToCheck.add(normalized);
    }
    // What a `.d.ts` imports isn't recorded, since it is never expanded: any edit may be to that.
    if (filesToCheck.size > 0) for (const file of notExpanded) filesToCheck.add(file);

    // 4. Check the changed files (every file on the first run), reusing the
    //    previous expanded program's SourceFiles; the rest keep their last
    //    diagnostics.
    const checked = this.runExpandedCheck(
      input,
      isFirstRun ? new Set(currentEffectiveHashes.keys()) : filesToCheck
    );
    const expandedProgram = checked.program;
    const byFile = new Map<string, ts.Diagnostic[]>();
    for (const d of checked.diagnostics) {
      if (!d.file) continue;
      const normalized = path.normalize(d.file.fileName);
      byFile.set(normalized, [...(byFile.get(normalized) ?? []), d]);
    }
    const allDiagnostics: ts.Diagnostic[] = [];
    const newFileDiagnostics = new Map<string, readonly ts.Diagnostic[]>();
    for (const normalized of currentEffectiveHashes.keys()) {
      const fileDiags =
        isFirstRun || filesToCheck.has(normalized)
          ? (byFile.get(normalized) ?? [])
          : (this.strictCache.fileDiagnostics.get(normalized) ?? []);
      newFileDiagnostics.set(normalized, fileDiags);
      allDiagnostics.push(...fileDiags);
    }

    // Global + options diagnostics always included
    allDiagnostics.push(...expandedProgram.getGlobalDiagnostics());
    allDiagnostics.push(...expandedProgram.getOptionsDiagnostics());

    // 7. Update cache
    this.strictCache.effectiveHashes = currentEffectiveHashes;
    this.strictCache.written = input.written;
    this.strictCache.fileDiagnostics = newFileDiagnostics;
    this.strictCache.expandedProgram = expandedProgram;
    this.strictCache.programFiles = programFiles;
    this.strictCache.installed = this.installedTexts(installed);

    const fileCount = currentEffectiveHashes.size;
    const checkedCount = isFirstRun
      ? fileCount
      : [...filesToCheck].filter((f) => currentEffectiveHashes.has(f)).length;
    const elapsed = profiler.end("strictTypecheck");
    if (this.verbose) {
      console.log(
        `[typesugar] Strict typecheck (incremental): ${checkedCount} of ${fileCount} files, ` +
          `${allDiagnostics.length} diagnostics (${elapsed.toFixed(0)}ms)`
      );
    }

    return allDiagnostics;
  }

  /**
   * What the Program rests on that no `invalidate` tells of, as it is now: the text of
   * each file of an installed package, and each `package.json` above a file, or that
   * there is none. It decides where imports lead and what module format a file has.
   * Those in `known` aren't read again.
   */
  private installedTexts(
    known: ReadonlyMap<string, string | undefined> = new Map()
  ): Map<string, string | undefined> {
    const texts = new Map(known);
    for (const { fileName, text } of this.getProgram().getSourceFiles()) {
      if (isInstalled(fileName) && !texts.has(fileName)) {
        const now = this.customReadFile(fileName);
        // Mostly the string that the Program holds: no second copy of it then.
        texts.set(fileName, now === text ? text : now);
      }
      for (let folder = path.dirname(fileName); ; folder = path.dirname(folder)) {
        const manifest = path.join(folder, "package.json");
        if (texts.has(manifest)) break;
        texts.set(manifest, this.customReadFile(manifest));
        if (folder === path.dirname(folder)) break;
      }
    }
    return texts;
  }

  /**
   * Get the current ts.Program (creates if needed). `forFile`: the one that
   * file is expanded in, which isn't the project's for a file outside it.
   */
  getProgram(forFile?: string): ts.Program {
    this.ensureProgram();
    const own = this.program!;
    if (forFile === undefined || !this.outOfProject || own.getSourceFile(forFile)) return own;
    return this.outOfProject.getProgram();
  }

  /**
   * Get preprocessed file info (for debugging/IDE features)
   */
  getPreprocessedFile(fileName: string): PreprocessedFile | undefined {
    return this.host.getPreprocessedFile(fileName);
  }

  /**
   * Get all file names in the project
   */
  getFileNames(): string[] {
    return this.fileNames;
  }

  /** The compiler options this pipeline's Program is built with. */
  getCompilerOptions(): ts.CompilerOptions {
    return this.compilerOptions;
  }

  /**
   * Check if a file should be transformed (based on extensions)
   */
  shouldTransform(fileName: string): boolean {
    // Skip node_modules and declaration files
    if (fileName.includes("node_modules")) return false;
    if (fileName.endsWith(".d.ts")) return false;

    if (/\.d\.[cm]?ts$/.test(fileName)) return false;

    // Transform TS/TSX/JS/JSX, including the .mts/.cts/.mjs/.cjs module
    // variants. (A former path regex excluding `packages/{core,macros,...}/src`
    // -- meant for typesugar's own monorepo -- also excluded USER files at
    // such paths; tooling review #11.)
    return /\.[cm]?[tj]sx?$/.test(fileName);
  }

  // ---------------------------------------------------------------------------
  // Private methods
  // ---------------------------------------------------------------------------

  /**
   * Old program reference for incremental compilation.
   * Allows ts.createProgram to reuse unchanged ASTs.
   */
  private oldProgram: ts.Program | null = null;

  /**
   * The labels the file can use in expression position (label-expression-gate.ts,
   * shared with the CLI). Scans the program's copy of the file, or a detached
   * parse when the file is not in the program (labels then match by exact
   * `syntaxModule` specifier). The scan re-runs later in the transformer and
   * is idempotent.
   */
  private labelExpressionSyntax(fileName: string, code: string): LabelExpressionSyntax {
    // Cheap text pre-filter: most files skip the import scan.
    if (!mayContainLabelExpression(code)) return new Map();
    const scanFile =
      this.program?.getSourceFile(fileName) ??
      ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false);
    // The program-wide macro packages first (review finding #9); the gate
    // loads the file's own.
    this.ensureTransformerFactory();
    return labelExpressionSyntaxOf(scanFile, this.program ?? undefined, this.verbose, code);
  }

  /**
   * Transform `fileName` with a Program that shares nothing with the current
   * one, which holds a file that has changed or an import that now leads to
   * another file. TypeScript would take over the second from an older Program.
   */
  private transformAfresh(fileName: string): TransformResult {
    this.resetProgram();
    this.oldProgram = null;
    profiler.end("transform");
    return this.transformFile(fileName, true);
  }

  /** Drop the Program (and the factory bound to it); rebuilt lazily. */
  private resetProgram(): void {
    if (this.program) this.oldProgram = this.program;
    this.program = null;
    this.cachedTransformerFactory = null;
  }

  /**
   * Make the Program again with a text that rests on what the current one said, which an
   * answer missing there (TS9706) makes wrong: the next one wouldn't know of it.
   */
  private replaceProgram(): void {
    const unanswered = unansweredByProject(this.program);
    if (unanswered) throw unanswered;
    this.resetProgram();
    this.ensureProgram();
  }

  private ensureProgram(): void {
    if (!this.program) {
      profiler.start("ensureProgram");
      if (this.verbose) {
        const mode = this.oldProgram ? "incremental" : "initial";
        console.log(
          `[typesugar] Creating TypeScript program with ${this.fileNames.length} files (${mode})`
        );
      }
      const key = this.now().key;
      const manifests = this.manifestsNow();
      // TypeScript would take over where a package's import led.
      if (this.held?.manifests !== manifests) this.oldProgram = null;
      // Before the Program reads the files, so that an edit in between makes the record
      // too old, not too new. Without a disk cache nothing was kept that this could match,
      // and then the Program's own files save parsing them here.
      const before = this.diskCache ? this.project() : undefined;
      // Any file may decide which calls are of an extension: found anew below.
      this.host.setCallTexts(new Map());
      this.program = this.createProgram(this.oldProgram);
      // The project was looked at before this Program was made: without a package that has only now arrived.
      this.projectFiles?.forget();
      this.held = { key, project: before ?? this.project(), manifests };
      const elapsed = profiler.end("ensureProgram");
      if (PROFILING_ENABLED && elapsed > 100) {
        console.log(
          `[profiler] ensureProgram: ${elapsed.toFixed(1)}ms (${this.fileNames.length} files)`
        );
      }
      if (this.withProjectConfig(() => this.serveLabelRewrites())) this.replaceProgram();
      else this.withProjectConfig(() => this.serveCallTexts());
    }
  }

  /** Reuses the unchanged files of `old`. */
  private createProgram(old: ts.Program | null): ts.Program {
    const program = inProject(this.compilerOptions.configFilePath, () =>
      this.host.createProgram(this.fileNames, old ?? undefined)
    );
    // Typeclass identity reads package.json through this host (PEP-060 item 13).
    registerProgramHost(program, this.host);
    if (this.options.projectChecker) {
      this.withProjectConfig(() => useProjectChecker(program, { last: old ?? undefined }));
    }
    return program;
  }

  /**
   * Have the host serve the project's files with the calls of extensions that need it
   * written as calls of functions (transformer-core's function-calls.ts), and make the
   * Program with those texts.
   */
  private serveCallTexts(): void {
    const first = this.program!;
    const calls = new FunctionCalls(isScannedFile, () => loadMacroPackages(first, this.verbose));
    const texts = new Map<string, WrittenFile>();
    try {
      for (;;) {
        const found = calls.next(this.program!);
        if (found.size === 0) return;
        const unanswered = unansweredByProject(this.program);
        if (unanswered) throw unanswered;
        for (const [file, written] of found) texts.set(file.fileName, written);
        this.host.setCallTexts(texts);
        this.program = this.createProgram(this.program);
        this.cachedTransformerFactory = null;
      }
    } catch (error) {
      // As in serveLabelRewrites.
      if (!(error instanceof UnapprovedMacroPackagesError)) throw error;
    }
  }

  /**
   * Have the host serve the project's files with their labeled blocks in
   * expression position rewritten; true if it now serves one that the Program holds
   * as written. Before anything asks for a type: a file that uses such a value can
   * be expanded before the one that declares it, and one found in the disk cache
   * isn't expanded at all. Only files with a syntax error are looked at, to keep an
   * edit cheap: such a block is one, except after a bare `return` (transformFile).
   */
  private serveLabelRewrites(): boolean {
    const program = this.program!;
    let isServed = false;
    for (const file of program.getSourceFiles()) {
      if (!isScannedFile(file) || program.getSyntacticDiagnostics(file).length === 0) continue;
      const { fileName, text } = file;
      if (this.host.getContentOverride(fileName) !== undefined) continue;
      let syntax: LabelExpressionSyntax;
      try {
        syntax = this.labelExpressionSyntax(fileName, text);
      } catch (error) {
        // Expanding a file reports it; `getProgram` and the disk cache go on without.
        if (error instanceof UnapprovedMacroPackagesError) return false;
        throw error;
      }
      const { changed, source } = rewriteLabeledText(text, fileName, syntax);
      if (!changed) continue;
      this.host.setContentOverride(fileName, source, text);
      isServed ||= this.host.getContentOverride(fileName) !== undefined;
    }
    return isServed;
  }

  /**
   * The transformer factory for the current program (created once per
   * program; creating it loads the program's macro packages, and throws
   * when one of them isn't approved).
   */
  private ensureTransformerFactory(): ts.TransformerFactory<ts.SourceFile> {
    this.ensureProgram();
    if (!this.cachedTransformerFactory) {
      profiler.start("macroTransformerFactory");
      try {
        const factory = macroTransformerFactory(this.program!, this.transformerConfig);
        this.cachedTransformerFactory = () => factory;
      } catch (error) {
        if (!(error instanceof UnapprovedMacroPackagesError)) throw error;
        const { packages, message } = error;
        // The same for every file of this program, and finding it again reads all their imports.
        // Each file gets its own copy, since Vite writes the file's name on it.
        this.cachedTransformerFactory = () => {
          throw Object.assign(new UnapprovedMacroPackagesError(packages), { message });
        };
      }
      const factoryMs = profiler.end("macroTransformerFactory");
      if (PROFILING_ENABLED && factoryMs > 100) {
        console.log(`[profiler] macroTransformerFactory: ${factoryMs.toFixed(1)}ms`);
      }
    }
    return this.cachedTransformerFactory();
  }

  private getSourceFile(fileName: string, code: string): ts.SourceFile | undefined {
    // First try to get from program (for type information)
    const programSourceFile = this.program?.getSourceFile(fileName);

    if (programSourceFile) {
      // The program's copy already holds the preprocessed text (the host
      // serves it). Only if the text still differs is a detached copy made --
      // which has NO type information, so prefer the program's.
      if (code !== programSourceFile.text) {
        return ts.createSourceFile(
          fileName,
          code,
          this.compilerOptions.target ?? ts.ScriptTarget.Latest,
          true
        );
      }
      return programSourceFile;
    }

    // File not in program - create standalone source file
    return ts.createSourceFile(
      fileName,
      code,
      this.compilerOptions.target ?? ts.ScriptTarget.Latest,
      true
    );
  }

  private runMacroTransformer(
    sourceFile: ts.SourceFile,
    originalCode: string
  ): {
    code: string;
    map: RawSourceMap | null;
    checked?: { code: string; map: RawSourceMap | null; erasedReads: ErasedReads };
    diagnostics: TransformDiagnostic[];
    printMs?: number;
    expansions?: ExpansionRecord[];
    /** Why the macros didn't run, if they didn't. */
    failed?: string;
  } {
    return this.runTypescriptTransformer(sourceFile, originalCode);
  }

  /**
   * Run the TypeScript-based macro transformer.
   *
   * Uses ts.transform() with the macro transformer factory for full
   * type-aware macro expansion.
   */
  private runTypescriptTransformer(
    sourceFile: ts.SourceFile,
    originalCode: string
  ): {
    code: string;
    map: RawSourceMap | null;
    checked?: { code: string; map: RawSourceMap | null; erasedReads: ErasedReads };
    diagnostics: TransformDiagnostic[];
    printMs?: number;
    expansions?: ExpansionRecord[];
    /** Why the macros didn't run, if they didn't. */
    failed?: string;
  } {
    // Clear expansion tracker before transformation
    globalExpansionTracker.clear();

    try {
      const factory = this.ensureTransformerFactory();

      profiler.start("ts.transform");
      const result = ts.transform(sourceFile, [factory]);
      profiler.end("ts.transform");

      if (result.transformed.length === 0) {
        result.dispose();
        return { code: originalCode, map: null, diagnostics: [], printMs: 0 };
      }

      const transformedSourceFile = result.transformed[0];

      // Collect diagnostics even if the AST didn't change (macros may have
      // reported errors without modifying the AST, e.g. summon() for a missing instance)
      const rawDiagnostics = result.diagnostics ?? [];

      if (rawDiagnostics.length > 0 && this.options.verbose) {
        for (const d of rawDiagnostics) {
          console.log(
            `[typesugar pipeline] raw diag: start=${d.start}, length=${d.length}, file=${d.file?.fileName ?? "none"}`
          );
        }
      }

      // OPTIMIZATION: Skip printing if the AST didn't change (reference equality)
      // This is a significant win for files with no macros or macro-free regions
      if (transformedSourceFile === sourceFile) {
        const unchangedDiags: TransformDiagnostic[] = rawDiagnostics.map((d) => {
          const message =
            typeof d.messageText === "string" ? d.messageText : d.messageText.messageText;
          const codeMatch = message.match(/\[TS(\d{4})\]/);
          const suggestionText = (d as { __typesugarSuggestion?: string }).__typesugarSuggestion;
          const result: TransformDiagnostic = {
            file: d.file?.fileName ?? sourceFile.fileName,
            start: d.start ?? 0,
            length: d.length ?? 0,
            message,
            severity: severityOf(d.category),
            code: d.code ?? (codeMatch ? parseInt(codeMatch[1], 10) : undefined),
            data: diagnosticDataOf(d),
          };
          if (suggestionText) {
            result.suggestion = {
              description: "Apply suggested fix",
              start: d.start ?? 0,
              length: d.length ?? 0,
              replacement: suggestionText,
            };
          }
          return result;
        });
        result.dispose();
        globalExpansionTracker.clear();
        return { code: originalCode, map: null, diagnostics: unchangedDiags, printMs: 0 };
      }

      const diagnostics: TransformDiagnostic[] = rawDiagnostics.map((d) => {
        const message =
          typeof d.messageText === "string" ? d.messageText : d.messageText.messageText;
        const codeMatch = message.match(/\[TS(\d{4})\]/);
        const suggestionText = (d as { __typesugarSuggestion?: string }).__typesugarSuggestion;
        const result: TransformDiagnostic = {
          file: d.file?.fileName ?? sourceFile.fileName,
          start: d.start ?? 0,
          length: d.length ?? 0,
          message,
          severity: severityOf(d.category),
          code: d.code ?? (codeMatch ? parseInt(codeMatch[1], 10) : undefined),
          data: diagnosticDataOf(d),
        };
        if (suggestionText) {
          result.suggestion = {
            description: "Apply suggested fix",
            start: d.start ?? 0,
            length: d.length ?? 0,
            replacement: suggestionText,
          };
        }
        return result;
      });

      profiler.start("printFile");
      const printStart = PROFILING_ENABLED ? performance.now() : 0;

      // Always use the AST printer — it's correct by construction since it
      // reprints the entire transformed AST.
      //
      // Previous approach used surgical text replacement via ExpansionTracker
      // when preserveBlankLines was true. This was fragile because it required
      // every AST modification to manually record an expansion — any untracked
      // change (companion objects, implicit resolution, extension rewrites,
      // constructor erasure) was silently lost. The AST printer + blank line
      // restoration is correct by default with no opt-in tracking required.
      const printer = createCodePrinter({ newLine: ts.NewLineKind.LineFeed });
      const transformed = printer.printFile(transformedSourceFile);

      // Generate source map by walking the transformed AST.
      const mapOf = (file: ts.SourceFile, text: string): RawSourceMap | null =>
        generateASTSourceMap(originalCode, file, text, sourceFile.fileName);
      const map = mapOf(transformedSourceFile, transformed);
      const kept = withKeptForms(transformedSourceFile);
      const checkedText = kept && printer.printFile(kept.file);

      const printMs = PROFILING_ENABLED ? performance.now() - printStart : 0;
      profiler.end("printFile");

      // Dispose only AFTER printing: dispose() clears the emit nodes (emit
      // flags, comment/source-map ranges) macros attached to nodes, which the
      // printer needs.
      result.dispose();

      // Capture expansion records before clearing
      const expansions = globalExpansionTracker.getExpansionsForFile(sourceFile.fileName);

      // Clear tracker after extracting data
      globalExpansionTracker.clear();

      return {
        code: transformed,
        map,
        checked:
          kept && checkedText !== undefined
            ? {
                code: checkedText,
                map: mapOf(kept.file, checkedText),
                erasedReads: kept.erasedReads(),
              }
            : undefined,
        diagnostics,
        printMs,
        expansions: expansions.length > 0 ? expansions : undefined,
      };
    } catch (error) {
      const stack = error instanceof Error ? error.stack : String(error);
      if (this.verbose) {
        console.error(`[typesugar] Transform error for ${sourceFile.fileName}:\n${stack}`);
      }
      const failed = `Transform failed: ${error}${stackOverflowHint(error)}`;
      return {
        code: originalCode,
        map: null,
        diagnostics: [
          {
            file: sourceFile.fileName,
            start: 0,
            length: 0,
            message: failed,
            severity: "error",
          },
        ],
        printMs: 0,
        failed,
      };
    }
  }

  private checkCache(
    fileName: string,
    contentHash: string,
    now: CurrentState
  ): TransformResult | null {
    const old = this.cache.getTransformed(fileName);
    if (!old) return null;
    // Dependency hashes are re-read from the file system/reader rather than
    // taken from `contentHashes`: an edited dependency that nobody reported
    // via invalidate() (an editor buffer, a file outside the watcher) must
    // still invalidate its dependents (review findings #7/#17).
    if (!this.cache.holds(fileName, contentHash, now)) return null;
    const { result } = old;
    if (result.failed !== undefined && this.failedIn.get(result)?.deref() !== this.program)
      return null;
    return result;
  }

  /** The {@link changedManifests} with their hashes now. */
  private manifestsNow(): string {
    return JSON.stringify([...this.changedManifests].map((file) => [file, this.currentHash(file)]));
  }

  /** Drop the Program if it was made when something that the output of `fileName` rests on was another. */
  private dropOldProgram(fileName: string, now: CurrentState): void {
    if (!this.held) return;
    const { key, project, manifests } = this.held;
    const record = this.cache.getTransformed(fileName)?.record;
    const dependencies = record?.dependencies ?? {};
    const { forAll, installed, texts, imports } = now.project(!!record && restsOnEveryFile(record));
    for (const [dep, was] of Object.entries(dependencies)) {
      if ((isManifest(dep) || isInstallList(dep)) && this.currentDependencyHash(dep, was) !== was)
        this.changedManifests.add(dep);
    }
    const isOtherSetup =
      key !== now.key || project.installed !== installed || manifests !== this.manifestsNow();
    // Nobody may have reported an edit of these with invalidate().
    const isOldText =
      (record?.projectTexts !== undefined && project.texts !== texts) ||
      (record?.projectImports !== undefined && project.imports !== imports) ||
      [fileName, ...Object.keys(dependencies)].some((file) => this.isOldInProgram(file));
    if (isOtherSetup || project.forAll !== forAll || isOldText) this.resetProgram();
    // TypeScript would take over where a package's import led.
    if (isOtherSetup) this.oldProgram = null;
  }

  /**
   * How things are now, for records to be compared with. Its key is taken once, each file is hashed
   * and each import looked up once, as many records have the same ones, and the project looked at
   * again once.
   */
  private now(): CurrentState {
    let loaded: ReadonlyMap<string, string> | undefined;
    let hasLookedAgain = false;
    return this.withProjectConfig(() => ({
      key: this.currentKey(),
      hashOf: askedOnce(
        (dep, stored) => `${isHashOfRead(stored)} ${dep}`,
        (dep, stored) => this.currentDependencyHash(dep, stored)
      ),
      leadsTo: askedOnce(placeOf, this.leadsTo),
      project: (lookAgain) => {
        if (lookAgain && !hasLookedAgain) {
          this.projectFiles?.forget();
          hasLookedAgain = true;
        }
        return this.project();
      },
      answer: (question, name) => {
        if (question !== "bytes") return answerNow(question, name);
        // A macro stays as it was loaded, whatever is in its file now.
        loaded ??= linkedMacroFiles();
        let hash = loaded.get(name) ?? this.bytes.get(name);
        if (hash === undefined) this.bytes.set(name, (hash = answerNow(question, name)));
        return hash;
      },
    }));
  }

  /**
   * The key of everything besides file contents that changes the output
   * (review finding #3/#15). Kind "expanded-ts": what is kept is expanded TypeScript,
   * never emitted JS, so a host storing JS must use another kind.
   */
  private currentKey(): string {
    return computeCacheConfigKey({
      compilerOptions: this.compilerOptions,
      settings: typesugarConfig.getAll(),
      kind: "expanded-ts",
      extra: {
        transformerConfig: this.configInKey,
        // Undefined, and so not in the key, for TypeScript 6's.
        checker: this.checkerInKey,
        typescript: newerVersion(this.compilerOptions.configFilePath),
      },
    });
  }

  /**
   * A key for a host that keeps results by its own means, such as webpack's cache or the
   * editor plugin: it changes with whatever every file's result rests on.
   */
  getCacheKey(): string {
    const { key, project } = this.now();
    const { forAll, installed } = this.withProjectConfig(() => project());
    return `${key}-${forAll}-${installed}-${this.countArrivals()}`;
  }

  /** The imports that gave no types in the last Program (`of`), and where they led when last asked. */
  private untyped: Record<"of" | "now", readonly ResolvedImport[]> = { of: [], now: [] };
  private arrivals = 0;

  /**
   * How often an import that gave no types has come to lead elsewhere between two calls. While there
   * is no Program, as after an edit, those of the last one are asked about. It only goes up: a new
   * Program made for one file has the package that arrived, and the other files still rest on it.
   */
  private countArrivals(): number {
    const latest = this.program ? this.untypedImports(this.program).all : this.untyped.of;
    const { of, now } = this.untyped;
    const leadsTo: LeadsTo = askedOnce(placeOf, this.leadsTo);
    const isMoved =
      !leadToTheSame(now, leadsTo) || (latest !== of && !leadToTheSame(latest, leadsTo));
    if (isMoved) this.arrivals++;
    this.untyped = {
      of: latest,
      now: latest.map(([file, spec, , mode]) => [file, spec, leadsTo(file, spec, mode), mode]),
    };
    return this.arrivals;
  }

  /**
   * Files and folders that aren't there, and would change what an import that `fileName` rests on leads
   * to: for a host that keeps its result and doesn't resolve imports as TypeScript does,
   * such as webpack for `import type`.
   */
  missingFilesOf(fileName: string): ReadonlySet<string> {
    const { record } = this.cache.getTransformed(path.normalize(fileName)) ?? {};
    return new Set(
      (record?.imports ?? []).flatMap(([file, specifier, , mode]) =>
        this.host.placesBefore(file, specifier, mode ?? undefined)
      )
    );
  }

  private project(): ProjectState {
    if (!this.projectFiles) {
      if (this.diskCache) this.projectFacts = this.diskCache.loadFacts(this.now().key);
      this.projectFiles = new ProjectFiles(
        {
          folder: this.projectFolder(),
          roots: () => this.fileNames,
          hashOf: (file) => this.currentHash(file),
          formatOf: (file) =>
            ts.getImpliedNodeFormatForFile(file, undefined, this.host, this.compilerOptions),
          parse: (file) => {
            const held = this.program?.getSourceFile(file);
            const isCurrent = held && hashOfHeld(held) === this.currentHash(file);
            return isCurrent ? held : this.readSourceFile(file);
          },
          specifiersIn: (file) => this.specifiersIn(file),
          leadsTo: (file, spec, mode) => {
            const given = this.host.resolutionGiven(file, spec, mode);
            const { names, patterns } = this.ambientModules();
            if (given && (given.module || names.has(spec))) return pathOf(given.module);
            // A file may have been added since the Program was made. Where a pattern stands in, only the
            // project's own matter: packages take long, and a project may have many such imports.
            return given && patterns.some((p) => fits(spec, p))
              ? pathOf(this.host.resolveOwn(file, spec, mode))
              : this.leadsTo(file, spec, mode);
          },
          typesForAll: () => this.host.typesForAll(this.projectFolder()),
        },
        this.projectFacts
      );
    }
    return this.projectFiles.state();
  }

  /**
   * The manifest of every package that the Program or a macro package has a file of and
   * that no package manager's list has.
   */
  private unlistedPackages(): ReadonlySet<string> {
    const { program } = this;
    if (!program) return new Set();
    const manifestsOf = (files: readonly string[]): string[] =>
      [...new Set(files.flatMap((file) => manifestOf(path.normalize(file)) ?? []))].filter(
        (manifest) => installListsOf(manifest).length === 0
      );
    let inProgram = manifestsIn.get(program);
    if (!inProgram) {
      inProgram = new Set(manifestsOf(program.getSourceFiles().map((f) => f.fileName)));
      manifestsIn.set(program, inProgram);
    }
    return new Set([...inProgram, ...manifestsOf(installedMacroFiles())]);
  }

  /**
   * The files of a linked package that only an installed one imports, and the lists of what
   * is installed for it: no import of the project's files leads there.
   */
  private linkedBehindInstalled(): ReadonlySet<string> {
    const { program } = this;
    if (!program) return new Set();
    let found = linkedIn.get(program);
    if (!found) {
      const files = this.filesByOwner(program).others.filter(
        (f) => !isInstalled(f) && this.currentHash(f)
      );
      const folders = new Set(files.map((f) => path.dirname(f)));
      found = new Set([...files, ...installListsFor(folders)]);
      linkedIn.set(program, found);
    }
    return found;
  }

  private projectFolder(): string {
    const { configFilePath } = this.compilerOptions;
    return typeof configFilePath === "string" ? path.dirname(configFilePath) : process.cwd();
  }

  /**
   * Apply the transpile step to a TransformResult, populating `js` and `jsSourceMap`.
   * Used by both the fresh-transform path and the disk-cache-hit path.
   */
  private applyTranspileStep(
    result: TransformResult,
    fileName: string,
    upstreamMap: RawSourceMap | null
  ): void {
    const transpiled = transpileExpanded(result.code, fileName, this.compilerOptions);
    result.js = transpiled.outputText.replace(/\n\/\/# sourceMappingURL=.*$/m, "");
    if (transpiled.sourceMapText) {
      const transpileMap = JSON.parse(transpiled.sourceMapText) as RawSourceMap;
      result.jsSourceMap = composeSourceMapChain([transpileMap, upstreamMap]);
    }
  }

  private hashesOf(
    dependencies: ReadonlySet<string>,
    /** Of the files that macros read: their hashes, taken no later than the read. */
    readHashes: ReadonlyMap<string, string>
  ): Record<string, string> {
    // One that has gone since matches no hash, so the result isn't used again.
    return Object.fromEntries(
      [...dependencies].map((dep) => [dep, readHashes.get(dep) ?? this.getContentHash(dep) ?? ""])
    );
  }

  private cacheResult(
    fileName: string,
    result: TransformResult,
    record: ResultRecord,
    canBeOnDisk: boolean
  ): void {
    this.cache.setTransformed(fileName, { result, record });
    const { notCacheable } = record;
    if (this.verbose && notCacheable.length > 0) {
      console.log(`[typesugar] ${fileName} isn't cached: it rests on ${notCacheable.join(", ")}`);
    }

    // Not a result with a diagnostic about what an entry's dependencies don't list:
    // the files that lead to a guard (TS9705), or a macro package's (TS9704, TS9707, TS9708).
    const ofOtherFiles: readonly unknown[] = [TS9705.code, TS9704.code, TS9707.code, TS9708.code];
    const isOfOtherFiles = result.diagnostics.some(({ code }) => ofOtherFiles.includes(code));
    if (!this.diskCache || !canBeOnDisk || notCacheable.length > 0 || isOfOtherFiles) return;
    const { checked } = result;
    this.diskCache.set(fileName, {
      code: result.code,
      sourceMap: result.sourceMap ? JSON.stringify(result.sourceMap) : null,
      checked: checked && {
        code: checked.code,
        sourceMap: checked.sourceMap,
        erasedReads: checked.erasedReads,
      },
      record,
      diagnostics: result.diagnostics,
      expectedErrors: result.expectedErrors,
      unerasable: result.unerasable,
    });
  }

  /**
   * A script can be read by a macro both ways: from disk (`includeStr`) and
   * through the program, which an editor's unsaved text changes first. Its hash
   * covers both. `fresh` is false for what a macro is about to read: it gets the
   * text the program holds, whose hash is the kept one, and not a newer text.
   */
  private readFileHash(fileName: string, fresh: boolean): string {
    const onDisk = READ_FILE_HASH_PREFIX + (hashFileOnDisk(fileName) ?? "<missing>");
    if (!isScriptFile(fileName)) return onDisk;
    return `${onDisk}:${this.getContentHash(fileName, fresh) ?? "<missing>"}`;
  }

  /**
   * The current hash of a dependency, computed the same way as `stored` was:
   * a file a macro read is hashed from its bytes on disk (the stored hash
   * carries the `READ_FILE_HASH_PREFIX`), any other dependency through the
   * reader. Checking the stored form, rather than keeping a set of read files,
   * also works for a disk-cache entry written by an earlier process.
   */
  private currentDependencyHash(fileName: string, stored: string): string | undefined {
    return isHashOfRead(stored)
      ? this.readFileHash(fileName, true)
      : this.getContentHash(fileName, true);
  }

  private getContentHash(fileName: string, fresh = false): string | undefined {
    // Check cache first
    const cached = this.contentHashes.get(fileName);
    if (cached && !fresh) return cached;
    const hash = this.currentHash(fileName);
    if (hash !== undefined) this.noteHash(fileName, hash);
    return hash;
  }

  /**
   * The file's hash now, without a note of it in `contentHashes`. Many files may each
   * depend on all the others, so one that is as it was isn't read again for each of them.
   */
  private currentHash(fileName: string): string | undefined {
    const stamp = this.stampOf(fileName);
    const known = this.hashed.get(fileName);
    if (stamp !== undefined && known?.stamp === stamp) return known.hash;
    const content = this.customReadFile(fileName);
    if (content === undefined) return undefined;
    const hash = hashContent(content);
    if (stamp === undefined) this.hashed.delete(fileName);
    else this.hashed.set(fileName, { stamp, hash });
    return hash;
  }

  private noteHash(fileName: string, hash: string): void {
    this.projectFiles?.note(fileName, hash);
    this.contentHashes.set(fileName, hash);
  }

  /** The {@link stampOf} and the hash of each file as last read afresh. */
  private readonly hashed = new Map<string, { readonly stamp: string; readonly hash: string }>();

  /**
   * The {@link settledFileStamp}. A host's own `readFile` (an editor's buffers)
   * has none: the file system doesn't say when it changes.
   */
  private stampOf(fileName: string): string | undefined {
    return this.customReadFile === ts.sys.readFile ? settledFileStamp(fileName) : undefined;
  }

  /**
   * The project files this file's output depends on: everything it imports,
   * re-exports (`export ... from`), `import()`s anywhere in the file, or
   * `import x = require()`s, resolved with the program's own module
   * resolution (so NodeNext `./a.js` finds `a.ts`), plus -- transitively --
   * their dependencies, since a re-exported or imported type can change the
   * expansion. (Review finding #7.) Of an installed package only its
   * `package.json`. And what is declared for every file ({@link behindAll}).
   *
   * `imports` are those that lead to a project file, or would if a file were
   * added: the result stands only as long as each leads to the same one. Left
   * out are those whose file must go before they lead to another.
   * `isMoved`: one leads to another file already than in the Program.
   */
  private extractDependencies(
    sourceFile: ts.SourceFile,
    containingFile: string
  ): { dependencies: Set<string>; imports: ResolvedImport[]; isMoved: boolean } {
    const dependencies = new Set<string>();
    const imports: ResolvedImport[] = [];
    let isMoved = false;
    const resolved = new Map<string, { to: string | null; isProject: boolean }>();
    const queue: Array<{ sf: ts.SourceFile; file: string }> = [
      { sf: sourceFile, file: containingFile },
    ];
    const seen = new Set<string>([containingFile]);
    while (queue.length > 0) {
      const { sf, file } = queue.shift()!;
      for (const { text: spec, mode, target } of this.specifiersIn(sf)) {
        const given = this.host.resolutionGiven(file, spec, mode);
        // An installed package may have hundreds of files. Another version of it is
        // enough to look for, unless a fact came from it (declarationsBehind).
        if (given?.module && target === undefined && !isProjectFile(given.module)) {
          const manifest = manifestOf(pathOf(given.module));
          if (manifest) dependencies.add(manifest);
          // Its types may be installed later, in a package of their own.
          if (!givesNoTypes(pathOf(given.module))) continue;
        }
        // Node's own modules, mostly. TypeScript takes these before a file of that name.
        if (given && !given.module && this.ambientModules().names.has(spec)) continue;
        const asked = placeOf(file, spec, mode);
        let now = resolved.get(asked);
        if (now === undefined) {
          const module = this.host.resolveNow(file, spec, mode);
          resolved.set(asked, (now = { to: pathOf(module), isProject: isProjectFile(module) }));
          if (this.canMove(target, now.to)) imports.push([file, spec, now.to, mode]);
        }
        if (given && pathOf(given.module) !== now.to) isMoved = true;
        const dep = now.isProject ? now.to : null;
        if (!dep || seen.has(dep)) continue;
        seen.add(dep);
        dependencies.add(dep);
        const depSf = this.program?.getSourceFile(dep) ?? this.readSourceFile(dep);
        if (depSf) queue.push({ sf: depSf, file: dep });
      }
    }
    const forAll = this.behindAll();
    for (const file of forAll.files) if (file !== containingFile) dependencies.add(file);
    imports.push(...forAll.imports);
    if (!leadToTheSame(forAll.imports, this.leadsTo)) isMoved = true;
    return { dependencies, imports, isMoved };
  }

  /**
   * The files `facts` came from, and what can change what they say, where those
   * are not `files`, the project's own: the ones a chain of imports from `files`
   * goes through to get there, and everything they import themselves. With the
   * imports between them. A package's other files have no say in the facts, and
   * there may be hundreds.
   */
  private declarationsBehind(facts: ReadonlySet<string>, files: readonly string[]): Behind {
    const own = new Set(files);
    const behind = new Set([...facts].map((f) => path.normalize(f)).filter((f) => !own.has(f)));
    if (behind.size === 0) return { files: behind, imports: [] };
    const importers = new Map<string, string[]>();
    const reached = new Set(own);
    for (const f of reached) {
      for (const [, , to] of this.importsOf(f)) {
        if (to === null || own.has(to)) continue;
        reached.add(to);
        const from = importers.get(to);
        if (from) from.push(f);
        else importers.set(to, [f]);
      }
    }
    const onTheWay = new Set(behind);
    for (const f of onTheWay) {
      for (const from of importers.get(f) ?? []) if (!own.has(from)) onTheWay.add(from);
    }
    for (const f of behind) for (const [, , to] of this.importsOf(f)) if (to) behind.add(to);
    onTheWay.forEach((f) => behind.add(f));
    const imports = [...new Set([...own, ...behind])].flatMap((f) =>
      this.importsOf(f).filter(([, , to]) => to !== null && behind.has(to) && !own.has(to))
    );
    return { files: behind, imports };
  }

  /**
   * Does an import of a project file that led nowhere lead to a file now? A Program made from
   * the last one doesn't ask again.
   */
  private lacksFoundFile(): boolean {
    return !!this.program
      ?.getSourceFiles()
      .some(
        ({ fileName }) =>
          !isInstalled(fileName) &&
          this.importsOf(path.normalize(fileName)).some(
            ([file, spec, to, mode]) =>
              to === null &&
              !this.ambientModules().names.has(spec) &&
              this.leadsTo(file, spec, mode) !== null
          )
      );
  }

  /** Do the imports of `files` lead to a file of the Program, directly or not? */
  private leadsFrom(files: readonly string[]): (target: string) => boolean {
    let reached: Set<string> | undefined;
    const all = (): ReadonlySet<string> => {
      if (reached) return reached;
      reached = new Set(files);
      for (const file of reached) {
        for (const [, , to] of this.importsOf(file)) if (to !== null) reached.add(to);
      }
      return reached;
    };
    return (target) => !!this.program?.getSourceFile(target) && all().has(path.normalize(target));
  }

  /**
   * What every file depends on, though no import of its own leads there: the
   * project's files that declare something for all, with what these import or
   * would if it were installed, the packages that do, and the {@link untypedImports} `forRecords`.
   * Found once per Program.
   */
  private behindAll(): Behind {
    const { program } = this;
    if (!program) return { files: new Set(), imports: [] };
    let found = behindAllOf.get(program);
    if (!found) {
      const own = [...filesForAll(program)].map((f) => path.normalize(f.fileName));
      const installed = program
        .getSourceFiles()
        .filter((f) => !program.isSourceFileDefaultLibrary(f) && declaresForOthers(f))
        .flatMap((f) => manifestOf(f.fileName) ?? []);
      const imports = own
        .flatMap((f) => this.importsOf(f))
        .filter(([, spec, to]) => this.isUntyped(spec, to) || (to !== null && !isInstalled(to)));
      const files = new Set([...own, ...installed]);
      found = {
        files,
        imports: [...this.thatCanMove(imports), ...this.untypedImports(program).forRecords],
      };
      behindAllOf.set(program, found);
    }
    return found;
  }

  /**
   * The imports that give no types, of packages that may be installed later: in linked packages, in
   * installed ones that no package manager's list has, and, where the project has no list, in its own
   * files. Found once per Program.
   *
   * `forRecords`: those that every file may rest on. A file may rest on what one package gets from
   * another. Of the project's own, it may rest on those of a package that the Program has files of, by
   * way of another package: once any file can import it, the functions of its `@opaque` types can be
   * imported everywhere. The others matter to a file that imports them, whose record has its imports,
   * or by what they declare for all, which is compared for the whole project ({@link project}).
   * `all`: for a host that keeps results and asks only for the key.
   */
  private untypedImports(program: ts.Program): UntypedImports {
    let found = untypedIn.get(program);
    if (!found) {
      const unlisted = this.unlistedPackages();
      const { own, others } = this.filesByOwner(program);
      const untypedOf = (files: readonly string[]): ResolvedImport[] =>
        files.flatMap((f) => this.importsOf(f)).filter(([, spec, to]) => this.isUntyped(spec, to));
      const ofPackages = untypedOf(
        others.filter((f) => !isInstalled(f) || unlisted.has(manifestOf(f) ?? ""))
      );
      const isListed = installListsFor([this.projectFolder()]).length > 0;
      const ofProject = (isListed ? [] : untypedOf(own)).filter(
        ([, spec]) => !ts.isExternalModuleNameRelative(spec)
      );
      const isInProgram = ofProject.length > 0 ? this.packagesIn(program) : new Set<string>();
      const ofThose = ofProject.filter(([, spec]) =>
        isInProgram.has(packageNameOfSpecifier(spec) ?? "")
      );
      found = {
        forRecords: this.thatCanMove([...ofPackages, ...ofThose]),
        all: this.thatCanMove([...ofPackages, ...ofProject]),
      };
      untypedIn.set(program, found);
    }
    return found;
  }

  /**
   * The names that the packages of the Program are imported by. A linked package is outside
   * `node_modules`, so it is found by the folders of its files.
   */
  private packagesIn(program: ts.Program): ReadonlySet<string> {
    const oneOfEach = new Map<string, ts.SourceFile>();
    for (const file of program.getSourceFiles()) {
      if (program.isSourceFileDefaultLibrary(file)) continue;
      oneOfEach.set(manifestOf(file.fileName) ?? path.dirname(file.fileName), file);
    }
    return new Set(
      [...oneOfEach.values()].flatMap((file) => {
        const name = packageNameOfSourceFile(file);
        return name === undefined ? [] : importedAs(name);
      })
    );
  }

  /** The files of the Program, without TypeScript's: the project's own, and those of packages. */
  private filesByOwner(program: ts.Program): { own: string[]; others: string[] } {
    this.project();
    const own: string[] = [];
    const others: string[] = [];
    for (const f of program.getSourceFiles()) {
      if (program.isSourceFileDefaultLibrary(f)) continue;
      const file = path.normalize(f.fileName);
      (this.projectFiles!.has(file) ? own : others).push(file);
    }
    return { own, others };
  }

  /**
   * Has `spec`, which leads to `to`, no types, nor a declaration of them in a file of the Program,
   * such as `declare module "*.svg"`? A module that is there would come before such a pattern, but
   * isn't looked for here: a project may have many of these imports. {@link project} finds one of its own.
   */
  private isUntyped(spec: string, to: string | null): boolean {
    const { names, patterns } = this.ambientModules();
    return givesNoTypes(to) && !names.has(spec) && !patterns.some((p) => fits(spec, p));
  }

  /**
   * The modules that a file of the Program declares (`declare module "fs"`), or of the last one while
   * there is none, as after an edit. Found once per Program.
   */
  private ambientModules(): AmbientModules {
    const program = this.program ?? this.oldProgram;
    if (this.ambient?.program !== program) {
      const names = new Set<string>();
      const patterns: Pattern[] = [];
      for (const file of program?.getSourceFiles() ?? []) {
        if (ts.isExternalModule(file)) continue; // There it only adds to a module.
        for (const statement of file.statements) {
          if (ts.isModuleDeclaration(statement) && ts.isStringLiteral(statement.name)) {
            const { text } = statement.name;
            names.add(text);
            const [start, end] = text.split("*");
            // One that ends in `*` (`"@acme/*"`) stands in for packages, which may still arrive.
            if (end) patterns.push([start, end]);
          }
        }
      }
      this.ambient = { program, names, patterns };
    }
    return this.ambient!;
  }

  /** What `file` of the Program imports itself, as the Program has it; looked up once for each. */
  private importsOf(file: string): readonly ResolvedImport[] {
    if (this.imports?.program !== this.program) {
      this.imports = { program: this.program, byFile: new Map() };
    }
    const { byFile } = this.imports!;
    let found = byFile.get(file);
    if (!found) {
      const sf = this.program?.getSourceFile(file);
      const specs = sf ? this.specifiersIn(sf) : [];
      found = specs.map(({ text: spec, mode }) => {
        const given = this.host.resolutionGiven(file, spec, mode);
        const to = given ? pathOf(given.module) : this.leadsTo(file, spec, mode);
        return [file, spec, to, mode];
      });
      byFile.set(file, found);
    }
    return found;
  }

  /**
   * Has one of `files` changed since the Program was made? If not, the hashes kept
   * for them are those of what it holds, not of what they were when last hashed.
   * `lookAgain` reads each of them, not only those whose hash is of another text.
   */
  private isProgramOld(files: Iterable<string>, lookAgain: boolean): boolean {
    for (const file of files) {
      const held = this.program?.getSourceFile(file);
      if (!lookAgain && (!held || this.getContentHash(file) === hashOfHeld(held))) continue;
      if (this.isOldInProgram(file)) return true;
      this.getContentHash(file, true);
    }
    return false;
  }

  /** Does the Program hold another text of `fileName` than its host would now give it? */
  private isOldInProgram(fileName: string): boolean {
    const held = this.program?.getSourceFile(fileName);
    const now = held && this.host.readFile(held.fileName);
    return now !== undefined && held?.text !== now;
  }

  /** The file that an import leads to with the files there are now. */
  private readonly leadsTo: LeadsTo = (file, spec, mode) =>
    pathOf(this.host.resolveNow(file, spec, mode));

  /** A file that the Program doesn't have, as it would have it. */
  private readSourceFile(file: string): ts.SourceFile | undefined {
    const options = this.compilerOptions;
    return this.host.getSourceFile(file, {
      languageVersion: options.target ?? ts.ScriptTarget.Latest,
      impliedNodeFormat: ts.getImpliedNodeFormatForFile(file, undefined, this.host, options),
      // The host keeps the file, and a Program may be given it later.
      setExternalModuleIndicator: moduleIndicatorOf(options),
    });
  }

  private readonly specifiers = new WeakMap<ts.SourceFile, readonly Specifier[]>();

  /** Every module specifier `sf` depends on, once for each module format. */
  private specifiersIn(sf: ts.SourceFile): readonly Specifier[] {
    let found = this.specifiers.get(sf);
    if (!found) {
      const byKey = new Map<string, Specifier>();
      for (const literal of moduleSpecifiersIn(sf)) {
        const { text } = literal;
        const mode = ts.getModeForUsageLocation(sf, literal, this.compilerOptions);
        byKey.set(importKey(text, mode), { text, mode, target: relativeTarget(sf.fileName, text) });
      }
      const mode = sf.impliedNodeFormat;
      for (const text of modulesNamedIn(sf)) {
        byKey.set(importKey(text, mode), { text, mode, target: relativeTarget(sf.fileName, text) });
      }
      const jsx = jsxRuntimeOf(sf, this.compilerOptions);
      if (jsx) byKey.set(importKey(jsx, mode), { text: jsx, mode, target: undefined });
      this.specifiers.set(sf, (found = [...byKey.values()]));
    }
    return found;
  }

  /**
   * May the import of `target` lead to another file than `to` while `to` is still
   * there? If not, looking up the hash of `to` again says all there is to know.
   */
  private canMove(target: string | undefined, to: string | null): boolean {
    return target === undefined || to !== firstCandidate(target, this.compilerOptions);
  }

  /** Those of `imports` that {@link canMove}, one for each place. */
  private thatCanMove(imports: readonly ResolvedImport[]): ResolvedImport[] {
    const byPlace = new Map<string, ResolvedImport>();
    for (const found of imports) {
      const [file, spec, to, mode] = found;
      if (this.canMove(relativeTarget(file, spec), to))
        byPlace.set(placeOf(file, spec, mode), found);
    }
    return [...byPlace.values()];
  }

  private createEmptyResult(fileName: string): TransformResult {
    return {
      original: "",
      code: "",
      sourceMap: null,
      mapper: new IdentityPositionMapper(),
      changed: false,
      diagnostics: [
        {
          file: fileName,
          start: 0,
          length: 0,
          message: `File not found: ${fileName}`,
          severity: "error",
        },
      ],
    };
  }
}

/** Files that a result rests on, and the imports between them. */
interface Behind {
  readonly files: ReadonlySet<string>;
  readonly imports: readonly ResolvedImport[];
}

const behindAllOf = new WeakMap<ts.Program, Behind>();

interface AmbientModules {
  readonly names: ReadonlySet<string>;
  /** The names with something after a `*`, such as `"*.svg"`. */
  readonly patterns: readonly Pattern[];
}

/** What is before and after the `*`. */
type Pattern = readonly [string, string];
const fits = (spec: string, [start, end]: Pattern): boolean =>
  spec.length >= start.length + end.length && spec.startsWith(start) && spec.endsWith(end);

/** {@link TransformationPipeline.untypedImports} */
type UntypedImports = Record<"forRecords" | "all", readonly ResolvedImport[]>;
const untypedIn = new WeakMap<ts.Program, UntypedImports>();

/** {@link TransformationPipeline.linkedBehindInstalled} */
const linkedIn = new WeakMap<ts.Program, ReadonlySet<string>>();
const manifestsIn = new WeakMap<ts.Program, ReadonlySet<string>>();

/** How a Program with these options tells a module from a script (`moduleDetection`). */
const moduleIndicatorOf = (
  options: ts.CompilerOptions
): ts.CreateSourceFileOptions["setExternalModuleIndicator"] =>
  (
    ts as {
      getSetExternalModuleIndicator?: (
        options: ts.CompilerOptions
      ) => ts.CreateSourceFileOptions["setExternalModuleIndicator"];
    }
  ).getSetExternalModuleIndicator?.(options);

const heldHashes = new WeakMap<ts.SourceFile, string>();
/** The hash of the text a Program holds: another one than the file's if it was rewritten for it. */
function hashOfHeld(file: ts.SourceFile): string {
  let hash = heldHashes.get(file);
  if (hash === undefined) heldHashes.set(file, (hash = hashContent(file.text)));
  return hash;
}

const pathOf = (module: ts.ResolvedModule | undefined): string | null =>
  module ? path.normalize(module.resolvedFileName) : null;

/**
 * Is this a file of the project, and not of an installed package? One of a
 * workspace package is: its `node_modules` entry is a link to where it is edited.
 */
const isProjectFile = (module: ts.ResolvedModule | undefined): boolean =>
  module !== undefined && !isInstalled(pathOf(module)!);

/** Does an import that leads to `to` say nothing of types: is it missing, or JavaScript? */
const givesNoTypes = (to: string | null): boolean => to === null || /\.[cm]?jsx?$/.test(to);

const isManifest = (file: string): boolean => path.basename(file) === "package.json";

/** The name that the package is imported by: `@s/money` for `@types/s__money`, which has its types. */
function importedAs(packageName: string): string {
  const [, scope, name] = /^@types\/(?:(.+)__)?(.+)$/.exec(packageName) ?? [];
  if (!name) return packageName;
  return scope ? `@${scope}/${name}` : name;
}

/**
 * What a relative import names, before the extension; undefined for a package or a
 * `paths` entry. With the slash that `./floor/` ends in: it isn't `./floor.ts`.
 */
const relativeTarget = (file: string, spec: string): string | undefined =>
  /^[./]/.test(spec)
    ? path.resolve(path.dirname(file), spec) + (/(?:^|\/)\.{0,2}$/.test(spec) ? path.sep : "")
    : undefined;

/**
 * A key for where `spec` leads: the same for any file of a folder. The module
 * format decides which of a package's files it is, but not which relative one.
 */
const placeOf = (file: string, spec: string, mode: ts.ResolutionMode): string =>
  relativeTarget(file, spec) ?? packagePlace(file, spec, mode);

/** `look`, asked once for each `keyOf` what it is given. */
function askedOnce<A extends unknown[], T>(
  keyOf: (...asked: A) => string,
  look: (...asked: A) => T
): (...asked: A) => T {
  const found = new Map<string, T>();
  return (...asked) => {
    const key = keyOf(...asked);
    if (!found.has(key)) found.set(key, look(...asked));
    return found.get(key) as T;
  };
}

/** A module specifier, and what it names if it is a relative one. */
interface Specifier {
  readonly text: string;
  readonly mode: ts.ResolutionMode;
  readonly target: string | undefined;
}

/** A span of preprocessed text in the original source; kept if the map can't resolve it. */
function mapSpanToOriginal(
  mapper: PositionMapper | null,
  start: number,
  length: number
): ts.TextSpan {
  const s = mapper ? mapper.toOriginal(start) : null;
  if (!mapper || s === null) return { start, length };
  const e = mapper.toOriginal(start + length);
  return { start: s, length: e !== null && e >= s ? e - s : length };
}

/**
 * Map a diagnostic (and its suggestion span) from preprocessed-text offsets
 * back to original-source offsets. Positions the map can't resolve are kept.
 */
function mapDiagnosticToOriginal(
  d: TransformDiagnostic,
  mapper: PositionMapper | null,
  code: string,
  original: string
): TransformDiagnostic {
  if (!mapper) return d;
  const span = mapSpanToOriginal(mapper, d.start, d.length);
  const out: TransformDiagnostic = { ...d, start: span.start, length: span.length };
  if (d.suggestion) {
    const sug = mapSpanToOriginal(mapper, d.suggestion.start, d.suggestion.length);
    out.suggestion = { ...d.suggestion, start: sug.start, length: sug.length };
  }
  if (d.data) {
    // Only this file's map is at hand, so a fix that edits another is dropped.
    out.data = mapDiagnosticData(d.data, (file, start, end) =>
      file === d.file
        ? mapUnchangedSpan(code, original, (pos) => mapper.toOriginal(pos), start, end)
        : undefined
    );
  }
  return out;
}

/**
 * The positions in `original` of the directives in `file` that accepted a
 * macro's error. `file` may hold preprocessed text; a preprocessor adds and
 * removes no directive, so the nth there is the nth as written.
 */
function usedDirectivesAsWritten(file: ts.SourceFile, original: string): number[] {
  const used = usedDirectivesIn(file);
  if (used.size === 0 || file.text === original) return [...used];
  const written = commentDirectives(parseAsWritten(file, original));
  return commentDirectives(file).flatMap((d, i) =>
    used.has(d.range.pos) && written[i] ? [written[i].range.pos] : []
  );
}

/**
 * Create a pipeline from a tsconfig.json path
 */
export function createPipeline(
  tsconfigPath: string,
  options?: PipelineOptions
): TransformationPipeline {
  // Surface tsconfig problems (unknown options, bad `extends`, invalid
  // values) instead of silently building with a half-parsed config.
  const parsed = parseTsConfig(tsconfigPath);
  if (parsed.errors.length > 0) throw new Error(tsConfigErrorText(tsconfigPath, parsed.errors));

  // Load the project's typesugar config (typesugar.config.*, package.json
  // "typesugar") searching from the tsconfig's directory, not process.cwd():
  // a bundler/IDE host's cwd is often not the project.
  typesugarConfig.load({ searchFrom: path.dirname(path.resolve(tsconfigPath)) });

  // This project's config stays with its pipeline (one process may build
  // several: the Node loader keeps one per tsconfig).
  return new TransformationPipeline(parsed.options, parsed.fileNames, {
    config: typesugarConfig.capture(),
    ...options,
  });
}

/**
 * Simple single-file transformation (no type info)
 *
 * Use this for quick transformations. Falls through to the real filesystem
 * for lib files so the TypeScript type checker works correctly.
 */
export function transformCode(
  code: string,
  options?: {
    fileName?: string;
    extraRootFiles?: string[];
    /** Overrides the default (non-strict) compiler options. */
    compilerOptions?: ts.CompilerOptions;
  } & PipelineOptions
): TransformResult {
  const fileName = path.resolve(options?.fileName ?? "input.ts");
  const callerReadFile = options?.readFile ?? ts.sys.readFile;
  const callerFileExists = options?.fileExists ?? ts.sys.fileExists;
  const rootFiles = [fileName, ...(options?.extraRootFiles ?? [])];
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      esModuleInterop: true,
      strict: false,
      noImplicitAny: false,
      skipLibCheck: true,
      skipDefaultLibCheck: true,
      ...options?.compilerOptions,
    },
    rootFiles,
    {
      ...options,
      readFile: (f) =>
        f === fileName || f === (options?.fileName ?? "input.ts") ? code : callerReadFile(f),
      fileExists: (f) =>
        f === fileName || f === (options?.fileName ?? "input.ts") || callerFileExists(f),
    }
  );
  const result = pipeline.transform(fileName);

  // Unchanged code is checked too: a member an erasure missed (TS9228) can be
  // the only one in the file.
  if (options?.strictOutput) {
    // With its own options, so not a project's libraries.
    const outputDiags = inProject(undefined, () =>
      typecheckOutput(
        result,
        code,
        fileName,
        options.extraRootFiles,
        callerReadFile,
        callerFileExists
      )
    );
    if (outputDiags.length > 0) {
      result.diagnostics = [...result.diagnostics, ...outputDiags];
    }
  }

  return result;
}

/**
 * Compiler options for the strict output typecheck.
 * Intentionally permissive — we only want to catch transformer bugs,
 * not be a strict linter. `types: []` prevents loading `@types/*` from
 * disk which is the main source of slowness.
 */
const STRICT_OUTPUT_COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.Latest,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  esModuleInterop: true,
  strict: false,
  strictNullChecks: false,
  noImplicitAny: false,
  noEmit: true,
  skipLibCheck: true,
  skipDefaultLibCheck: true,
  types: [],
  typeRoots: [],
};

/**
 * Typecheck a transformed output to verify it's valid TypeScript.
 *
 * The expanded-program check (transformer-core `checkExpandedProgram`):
 * program A over the input, program B over the output (sharing A's lib
 * SourceFiles), `@opaque` types as declared (PEP-060 item 3 Q1 (b)).
 * Reports only errors that are NEW (introduced by transformation): B's
 * messages that A doesn't also report for the input. Positions stay in the
 * checked text, as `strictOutput` has always reported them.
 */
function typecheckOutput(
  output: TransformResult,
  inputCode: string,
  fileName: string,
  extraRootFiles?: string[],
  callerReadFile?: (f: string) => string | undefined,
  callerFileExists?: (f: string) => boolean
): TransformDiagnostic[] {
  const readFile = callerReadFile ?? ts.sys.readFile;
  const fileExists = callerFileExists ?? ts.sys.fileExists;
  const knownFiles = new Set<string>([fileName, ...(extraRootFiles ?? [])]);

  const host = ts.createCompilerHost(STRICT_OUTPUT_COMPILER_OPTIONS);
  const origReadFile = host.readFile.bind(host);
  const origFileExists = host.fileExists.bind(host);
  host.readFile = (f) => {
    if (f === fileName) return inputCode;
    if (knownFiles.has(f)) {
      const custom = readFile(f);
      if (custom !== undefined) return custom;
    }
    if (f.includes("lib.") && f.endsWith(".d.ts")) return origReadFile(f);
    return readFile(f);
  };
  host.fileExists = (f) => {
    if (knownFiles.has(f)) return true;
    if (f.includes("lib.") && f.endsWith(".d.ts")) return origFileExists(f);
    return fileExists(f);
  };
  const rootFiles = [fileName, ...(extraRootFiles ?? [])];
  const programA = ts.createProgram(rootFiles, STRICT_OUTPUT_COMPILER_OPTIONS, host);
  const { diagnostics } = checkExpandedProgram({
    program: programA,
    host,
    rootNames: rootFiles,
    options: STRICT_OUTPUT_COMPILER_OPTIONS,
    expanded: new Map([
      [
        fileName,
        {
          text: (output.checked ?? output).code,
          map: () => null,
          erasedReads: () => output.checked?.erasedReads,
        },
      ],
    ]),
    files: new Set([fileName]),
    mapPositions: false,
  });
  if (diagnostics.length === 0) return [];

  const message = (d: ts.Diagnostic) =>
    typeof d.messageText === "string" ? d.messageText : d.messageText.messageText;
  const inputSf = programA.getSourceFile(fileName);
  const inputMsgs = new Set(
    inputSf
      ? [
          ...programA.getSyntacticDiagnostics(inputSf),
          ...programA.getSemanticDiagnostics(inputSf),
        ].map(message)
      : []
  );

  return diagnostics
    .filter((d) => !inputMsgs.has(message(d)))
    .map((d) => ({
      file: fileName,
      start: d.start ?? 0,
      length: d.length ?? 0,
      message: `[strictOutput] ${message(d)}`,
      severity: "warning" as const,
      code: d.code,
    }));
}

// remove-in 1.0.0: restoreBlankLines
/**
 * Restore blank lines that TypeScript's printer strips.
 *
 * Uses a greedy two-pointer alignment: walks the printed output and the
 * original source together, re-inserting blank lines from the original
 * whenever the surrounding content lines match up. Lines that were
 * replaced by macro expansion (no match in original) pass through as-is.
 *
 * @deprecated Unused by the pipeline (blank-line restoration was removed in
 * PEP-032 Wave 10); kept only because it is part of the public export list.
 * Will be removed.
 */
export function restoreBlankLines(original: string, printed: string): string {
  const origLines = original.split("\n");
  const printedLines = printed.split("\n");
  const result: string[] = [];
  const MAX_LOOKAHEAD = 30;

  let oi = 0;

  for (let ti = 0; ti < printedLines.length; ti++) {
    const tTrimmed = printedLines[ti].trim();

    // Printed blank lines pass through unchanged
    if (tTrimmed === "") {
      result.push(printedLines[ti]);
      continue;
    }

    // Try to find a matching content line in the original within a window
    let matchOffset = -1;
    for (let look = 0; look < MAX_LOOKAHEAD && oi + look < origLines.length; look++) {
      if (origLines[oi + look].trim() === tTrimmed) {
        matchOffset = look;
        break;
      }
    }

    if (matchOffset >= 0) {
      // Emit blank lines from the skipped region in the original
      for (let j = 0; j < matchOffset; j++) {
        if (origLines[oi + j].trim() === "") {
          result.push("");
        }
      }
      oi += matchOffset + 1;
    }

    result.push(printedLines[ti]);
  }

  return result.join("\n");
}
