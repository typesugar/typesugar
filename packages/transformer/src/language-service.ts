/**
 * typesugar TypeScript Language Service Plugin (v2 - Transform-First)
 *
 * This plugin intercepts file reads and serves transformed code to TypeScript,
 * enabling full IDE support (completions, hover, go-to-definition) for
 * macro-generated code.
 *
 * Architecture:
 * 1. Intercept the original LanguageServiceHost methods
 * 2. Serve transformed code through getScriptSnapshot
 * 3. Use modified script versions to trigger TS re-analysis
 * 4. Map diagnostic positions back to original coordinates
 *
 * Configure in tsconfig.json:
 * {
 *   "compilerOptions": {
 *     "plugins": [{ "name": "@typesugar/transformer/language-service" }]
 *   }
 * }
 */

import type * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import {
  isScriptFile,
  TransformationPipeline,
  type PipelineOptions,
  type TransformResult,
  type TransformDiagnostic,
} from "./pipeline.js";
import { IdentityPositionMapper, type PositionMapper } from "./position-mapper.js";
import {
  config as typesugarConfig,
  filterDiagnostics,
  getDiagnosticSuppressionRules,
  isDiagnosticSuppressionAuditEnabled,
  assertSupportedTypeScript,
  TS9228,
  UNUSED_EXPECT_ERROR,
  directiveAbove,
  lineCoveredBy,
  parseAsWritten,
  type PositionMapFn,
  type DiagnosticFix,
} from "@typesugar/core";
import {
  registerAllDiagnosticSuppressionRules,
  setComptimeEvaluationEnabled,
} from "@typesugar/macros";
import {
  ensureTypeRewriteProviders,
  NOT_ERASABLE,
  notErasable,
  placementInSource,
  survivingMemberDiagnostics,
} from "@typesugar/transformer-core";
import { hashContent } from "./cache.js";
import {
  installSourceMethods,
  isToolingProject,
  isInsideWord,
  isWord,
  sourceAnswers,
  sourceHostOf,
  type SourceMethodsContext,
} from "./language-service-source.js";
import {
  mapTextSpanToOriginal,
  mapSourceSpanToOriginal,
  mapTextSpanToTransformed,
  computeMacroCodeActions,
  type MacroManifest,
} from "@typesugar/lsp-common";
import { FIXABLE_TS_CODES, parseWritten, tsErrorFixes } from "./ts-error-fixes.js";

/**
 * A transform as TypeScript's language service sees it: `code`, `sourceMap`
 * and `mapper` are the ones to type-check (`TransformResult.checked`), so the
 * editor reports what the CLI's check does. `emitted` is the code that runs.
 */
interface EditorResult extends TransformResult {
  readonly emitted: string;
}

function editorView(result: TransformResult): EditorResult {
  const { code, sourceMap, mapper } = result.checked ?? result;
  return { ...result, code, sourceMap, mapper, emitted: result.code };
}

/**
 * Cache entry for transformed files
 */
interface TransformCacheEntry {
  result: EditorResult;
  /** The pipeline's result it was made from. */
  from: TransformResult;
  /** For a failed result: `endedOtherwise` when it was last tried. */
  otherEnds: number;
  /** `changesForAll` when the pipeline was last asked for it. */
  changesForAll: number;
  version: string;
  /**
   * Versions of the file's dependencies when it was transformed (see
   * `dependencyVersion`). A changed dependency (e.g. an edited type a macro
   * inspects, or a schema a macro read) re-transforms the dependent (review
   * finding #17, PEP-067 Wave 1).
   */
  depVersions: Map<string, string>;
}

/**
 * Stored suggestion keyed by "fileName:start" for Quick Fix lookup
 */
interface StoredSuggestion {
  description: string;
  start: number;
  length: number;
  replacement: string;
}

// ---------------------------------------------------------------------------
// Editor-facing surface beyond the LanguageService (PEP-060 D5: this plugin is
// the single editor engine, so the VS Code extension's expansion views
// talk to it through custom tsserver requests instead of a separate LSP).
// ---------------------------------------------------------------------------

/**
 * Custom tsserver request: `{ file, position }` → `{ macroName, expandedText } | null`.
 * The leading `_` is what VS Code's `typescript.tsserverRequest` command
 * requires of a non-built-in request.
 */
export const EXPAND_MACRO_REQUEST = "_typesugar.expandMacro";
/** Custom tsserver request: `{ file }` → `{ original, transformed, changed } | null`. */
export const SHOW_TRANSFORMED_REQUEST = "_typesugar.showTransformed";

export interface ExpandMacroResponse {
  macroName: string;
  expandedText: string;
}
export interface ShowTransformedResponse {
  original: string;
  transformed: string;
  changed: boolean;
}

/**
 * What one live plugin instance (one project) exposes to the request handlers
 * and to a duplicate load of the plugin. Kept to plain methods so that two
 * copies of this module (the project's own `@typesugar/transformer` and the
 * one the VS Code extension bundles) can call each other's instances.
 */
interface PluginInstance {
  hasFile(fileName: string): boolean;
  showTransformed(fileName: string): ShowTransformedResponse | null;
  expandMacroAt(fileName: string, position: number): ExpandMacroResponse | null;
  applyEditorConfig(config: unknown): void;
}

/** Set on the project's LanguageServiceHost by the first load of the plugin. */
const ACTIVE_INSTANCE = Symbol.for("typesugar.languageService.activeInstance");
/** Per-session registry of live instances, shared across module copies. */
const SESSION_INSTANCES = Symbol.for("typesugar.languageService.sessionInstances");

interface ProtocolSession {
  addProtocolHandler(
    command: string,
    handler: (request: ts.server.protocol.Request) => ts.server.HandlerResponse
  ): void;
  [SESSION_INSTANCES]?: Set<PluginInstance>;
}

/**
 * Register the custom requests on tsserver's session once, and return the
 * session's instance registry. Every project's plugin instance adds itself to
 * the registry; a request is answered by the instance whose project has the
 * file. This is a live registry read at request time, not a snapshot.
 */
function registerSessionHandlers(
  session: ProtocolSession,
  log: (msg: string) => void
): Set<PluginInstance> {
  const existing = session[SESSION_INSTANCES];
  if (existing) return existing;
  const instances = new Set<PluginInstance>();
  session[SESSION_INSTANCES] = instances;

  const answer = (
    request: ts.server.protocol.Request,
    run: (inst: PluginInstance, file: string, args: Record<string, unknown>) => object | null
  ): ts.server.HandlerResponse => {
    const args = (request.arguments ?? {}) as Record<string, unknown>;
    const file = typeof args.file === "string" ? args.file : undefined;
    if (file) {
      for (const inst of instances) {
        if (inst.hasFile(file)) {
          // "No result" goes out as a response without a body.
          return { response: run(inst, file, args) ?? undefined, responseRequired: true };
        }
      }
    }
    return { response: undefined, responseRequired: true };
  };

  try {
    session.addProtocolHandler(SHOW_TRANSFORMED_REQUEST, (request) =>
      answer(request, (inst, file) => inst.showTransformed(file))
    );
    session.addProtocolHandler(EXPAND_MACRO_REQUEST, (request) =>
      answer(request, (inst, file, args) =>
        typeof args.position === "number" ? inst.expandMacroAt(file, args.position) : null
      )
    );
  } catch (error) {
    log(`Could not register typesugar tsserver requests: ${error}`);
  }
  return instances;
}

/** True when `comptimeInEditor` in the plugin config came from the editor, not the repo. */
function trustedComptimeOptIn(info: ts.server.PluginCreateInfo, log: (msg: string) => void) {
  const cfg = info.config as { comptimeInEditor?: unknown } | undefined;
  if (cfg?.comptimeInEditor !== true) return false;
  // tsserver merges an editor's `configurePlugin` override into the tsconfig
  // entry, so look at the tsconfig entries themselves: a repository must not be
  // able to switch on running its own comptime code in the editor.
  const tsconfigPlugins = (info.project.getCompilerOptions().plugins ?? []) as unknown[];
  const fromRepo = tsconfigPlugins.some(
    (p) => !!p && typeof p === "object" && "comptimeInEditor" in (p as object)
  );
  if (fromRepo) {
    log(
      "Ignoring `comptimeInEditor` from tsconfig.json: only the editor (VS Code setting " +
        "`typesugar.comptimeInEditor`) or TYPESUGAR_COMPTIME_IN_EDITOR=1 can enable it"
    );
    return false;
  }
  return true;
}

/**
 * Line starts of `text`, with TypeScript's line breaks (CR, LF, CRLF, U+2028,
 * U+2029), so line/column results match what tsserver computes for the file.
 */
function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13 /* \r */) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (ch === 10 || ch === 0x2028 || ch === 0x2029) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineAndCharacterOf(lineStarts: number[], position: number): ts.LineAndCharacter {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= position) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: position - lineStarts[lo] };
}

/**
 * Is this tsserver project a dependency's: its tsconfig (or, for a
 * non-configured project, its directory) inside a node_modules directory,
 * by path or by real path?
 */
function isDependencyProject(projectName: string): boolean {
  const inNodeModules = (p: string) => p.split(/[\\/]/).includes("node_modules");
  if (inNodeModules(projectName)) return true;
  try {
    return inNodeModules(fs.realpathSync(projectName));
  } catch {
    return false;
  }
}

function init(modules: { typescript: typeof ts }) {
  console.log("[typesugar] Language service plugin v2 (transform-first) initializing...");
  const tsModule = modules.typescript;
  // tsserver hands us its TypeScript, whose types our own copy reads.
  assertSupportedTypeScript(tsModule, "The editor");

  /**
   * tsserver calls init() once per project and keeps the returned module per
   * project, so this is the instance `onConfigurationChanged` must reach: our
   * own, or (for a duplicate load that stood down) the one already active.
   */
  let configTarget: PluginInstance | undefined;

  function create(info: ts.server.PluginCreateInfo): ts.LanguageService {
    const projectName = info.project.getProjectName();
    console.log("[typesugar] Creating language service proxy for project:", projectName);

    const log = (msg: string) => {
      info.project.projectService.logger.info(`[typesugar] ${msg}`);
    };

    // Skip entirely for:
    // 1. InferredProjects (virtual projects for files without tsconfig, e.g. macro-generated virtual files)
    // 2. Build infrastructure packages (don't use typesugar macros)
    // Processing these wastes TS server resources and causes multi-minute hangs.
    if (
      projectName.includes("/dev/null/inferredProject") ||
      isToolingProject(projectName, tsModule.sys)
    ) {
      log(`Skipping typesugar plugin for non-user project: ${projectName}`);
      return info.languageService;
    }
    // 3. A dependency's own project. Opening a file inside node_modules gives
    //    it the dependency's tsconfig (node_modules/evil/tsconfig.json) as its
    //    project; expanding macros there would load that dependency's config
    //    and its macros as if it were the user's project (review 8). A
    //    dependency is not the project (SECURITY.md): the editor ignores it.
    if (isDependencyProject(projectName)) {
      log(`Skipping typesugar plugin for a project inside node_modules: ${projectName}`);
      return info.languageService;
    }

    // Loaded twice for one project — e.g. tsconfig lists
    // `@typesugar/transformer/language-service` and the VS Code extension adds
    // `@typesugar/ts-plugin` globally (tsserver only de-duplicates identical
    // names). A second wrap would transform already-transformed code, so the
    // later load stands down and forwards editor configuration to the first.
    const hostMarks = info.languageServiceHost as unknown as Record<symbol, unknown>;
    const alreadyActive = hostMarks[ACTIVE_INSTANCE] as PluginInstance | undefined;
    if (alreadyActive) {
      log("typesugar plugin is already active for this project; this second load does nothing");
      configTarget = alreadyActive;
      if (trustedComptimeOptIn(info, log)) {
        alreadyActive.applyEditorConfig({ comptimeInEditor: true });
      }
      return info.languageService;
    }

    log("typesugar language service plugin v2 initialized");

    // ---------------------------------------------------------------------------
    // Transform cache and pipeline
    // ---------------------------------------------------------------------------
    const transformCache = new Map<string, TransformCacheEntry>();
    /** What TypeScript was given for each file, with the file's own version then. */
    type Served = { version: string; result: EditorResult | null };
    /** The latest of these, which the program holds. See `served` for one sync's. */
    const lastServed = new Map<string, Served>();
    /** Per-file raw macro diagnostic cache — converted to ts.Diagnostic[] lazily in getSemanticDiagnostics */
    const rawMacroDiagnosticCache = new Map<string, TransformDiagnostic[]>();
    /** Per-file suggestion cache for Quick Fix code actions */
    const suggestionCache = new Map<string, StoredSuggestion[]>();
    let pipeline: TransformationPipeline | null = null;
    /** The options `pipeline` was made with. */
    let pipelineOptions: PipelineOptions = {};

    /**
     * comptime in the editor runs the repository's code with the editor's
     * privileges, so it is off unless the user opted in: through the editor
     * (VS Code's `typesugar.comptimeInEditor`, sent with tsserver's
     * `configurePlugin`) or TYPESUGAR_COMPTIME_IN_EDITOR=1. Never via tsconfig.
     */
    let editorComptimeOptIn = trustedComptimeOptIn(info, log);
    const comptimeEnabled = () =>
      process.env.TYPESUGAR_COMPTIME_IN_EDITOR === "1" || editorComptimeOptIn;

    // Store original host methods BEFORE we modify them
    const originalHost = info.languageServiceHost;
    const boundGetScriptSnapshot = originalHost.getScriptSnapshot.bind(originalHost);
    const boundGetScriptVersion = originalHost.getScriptVersion.bind(originalHost);
    const boundGetScriptFileNames = originalHost.getScriptFileNames.bind(originalHost);

    /**
     * A dependency's version for the transform cache. Imported modules use
     * the host's script version, which follows editor buffers. A file a macro
     * read (`result.readFiles`: `includeStr`, comptime `fs`, a schema) may be
     * outside the program, where tsserver's script version never changes, so
     * it uses the file's modification time and size on disk, whatever its
     * extension. Edits to such a file count once it is saved. A script a macro
     * read may also be in the program, read through it (a fragment that `gql`
     * finds in another module), so its editor version counts too. The stored
     * version's `file:` prefix says which kind it was when checking it.
     */
    function dependencyVersion(dep: string, readByMacro: boolean): string {
      // The host has no version for a file that doesn't exist (`undefined`).
      if (!readByMacro) return boundGetScriptVersion(dep) ?? "";
      const inEditor = isScriptFile(dep) ? `:${editorVersion(dep)}` : "";
      try {
        const st = fs.statSync(dep);
        // The change time too: a rename can put an older file in place.
        return `file:${st.mtimeMs}:${st.ctimeMs}:${st.size}${inEditor}`;
      } catch {
        return `file:missing${inEditor}`;
      }
    }

    /**
     * The version of a script the editor may have open. In tsserver, asking the
     * host would add a file from outside the program to the project, so this
     * asks for what is already loaded.
     */
    function editorVersion(fileName: string): string {
      const { projectService } = info.project;
      if (typeof projectService?.getScriptInfo !== "function") {
        return boundGetScriptVersion(fileName);
      }
      return projectService.getScriptInfo(fileName)?.getLatestVersion() ?? "";
    }

    /**
     * The stamp to keep for a file a macro read in a transform that began at
     * `started`. If the file changed since, or so close to it that its
     * timestamps can't tell, the macro may have read the text before that, so
     * this is a stamp no file has and the next check looks again.
     */
    function stampAfterRead(dep: string, started: number): string {
      const stamp = dependencyVersion(dep, true);
      let changed: number;
      try {
        // Deleting a file changes its directory.
        const st = fs.statSync(stamp.startsWith("file:missing") ? path.dirname(dep) : dep);
        changed = Math.max(st.mtimeMs, st.ctimeMs);
      } catch {
        return stamp;
      }
      // Some file systems keep whole seconds, or two.
      const precision = changed % 1000 === 0 ? 2000 : 10;
      // A timestamp well in the future says nothing, and would never settle.
      const recent = changed > started - precision && changed < Date.now() + 1000;
      return recent ? "file:changed during the transform" : stamp;
    }

    /**
     * Files macros read, across every cached transform, each with a watcher.
     * A watcher marks the project dirty when one changes, so open files
     * refresh without a keystroke. Recomputed from the live transform cache
     * after each transform, so a file no transform reads any more is
     * dropped.
     */
    const readFileWatchers = new Map<string, ts.FileWatcher | undefined>();
    function syncReadFileWatchers(): void {
      const reads = new Set<string>();
      for (const entry of transformCache.values()) {
        for (const [dep, version] of entry.depVersions) {
          if (version.startsWith("file:")) reads.add(dep);
        }
      }
      for (const [file, watcher] of readFileWatchers) {
        if (reads.has(file)) continue;
        watcher?.close();
        readFileWatchers.delete(file);
      }
      for (const file of reads) {
        if (readFileWatchers.has(file)) continue;
        readFileWatchers.set(
          file,
          info.serverHost?.watchFile?.(
            file,
            () => {
              const project = info.project as { markAsDirty?: () => void };
              project.markAsDirty?.();
              const service = info.project.projectService as unknown as {
                delayEnsureProjectForOpenFiles?: () => void;
              };
              service?.delayEnsureProjectForOpenFiles?.();
            },
            // Needed for a file that doesn't exist: TypeScript polls for it,
            // and Node throws without an interval.
            500
          )
        );
      }
    }
    /** The current stamp of every file macros read. */
    function readFileStamps(): string {
      return [...readFileWatchers.keys()]
        .sort()
        .map((file) => `${file}=${dependencyVersion(file, true)}`)
        .join("|");
    }
    /**
     * Forget each cached transform that read a file which has changed since,
     * and say whether there was one. It compares with what each transform read,
     * not with the stamps at the last update: a save that lands while the
     * project updates is in those stamps without being in every transform.
     * Forgotten, not only found: a file that left the program is never
     * transformed again, and would count as changed on every request.
     */
    function forgetChangedReads(): boolean {
      const current = new Map<string, string>();
      let forgot = false;
      for (const [fileName, { depVersions }] of transformCache) {
        const changed = [...depVersions].filter(([dep, version]) => {
          if (!version.startsWith("file:")) return false;
          let now = current.get(dep);
          if (now === undefined) current.set(dep, (now = dependencyVersion(dep, true)));
          return now !== version;
        });
        if (changed.length === 0) continue;
        for (const [dep] of changed) pipeline?.invalidate(dep);
        pipeline?.invalidate(fileName);
        transformCache.delete(fileName);
        forgot = true;
      }
      if (forgot) syncReadFileWatchers();
      return forgot;
    }
    /** Counts transforms, and the count when the project was last updated. */
    let transforms = 0;
    let syncedTransforms = 0;
    /** Of these, how many failed, by the error. */
    const failures = new Map<string, number>();
    /**
     * Counts transforms that didn't fail with this error. When there is a new one, the cause may be gone
     * for all the files it stopped. Trying each of them after every change instead takes seconds in a
     * large project: the file that changed is transformed anyway, and shows it.
     */
    const endedOtherwise = (failure: string | undefined): number =>
      failure === undefined ? 0 : transforms - (failures.get(failure) ?? 0);
    /**
     * How often something has changed that files may rest on without importing it: the project's list
     * of files, which of them declare globals, or what is installed. The pipeline knows whether a
     * result still holds, so it is asked.
     */
    let changesForAll = 0;
    /** The pipeline's `getCacheKey()` at the last count. */
    let keyForAll: string | undefined;
    function closeReadFileWatchers(): void {
      for (const watcher of readFileWatchers.values()) watcher?.close();
      readFileWatchers.clear();
    }

    /**
     * Read file content from original host (bypass our interception)
     */
    function readOriginalFile(fileName: string): string | undefined {
      const snapshot = boundGetScriptSnapshot(fileName);
      if (snapshot) {
        return snapshot.getText(0, snapshot.getLength());
      }
      return undefined;
    }

    /**
     * Get or create the transformation pipeline
     */
    function getPipeline(): TransformationPipeline {
      if (!pipeline) {
        const compilerOptions = info.project.getCompilerOptions();
        // The files the project names, not `info.project.getFileNames()`: those are of the
        // program TypeScript has made so far, and it is making the first one now.
        const fileNames = boundGetScriptFileNames();

        log(`Initializing pipeline with ${fileNames.length} files`);

        // Opening a repository in an editor must not run that repository's
        // comptime code unless the user opts in; disabled comptime calls are
        // left unexpanded with a warning.
        setComptimeEvaluationEnabled(comptimeEnabled());

        // Load the project's typesugar config from the project directory
        // (tsserver's cwd is unrelated to the project).
        // tsserver serves every open project from one process, and config
        // is read through one process-wide `config`: the pipeline keeps this
        // project's (`config` below) so another project's never applies here.
        const projectDir = projectName.endsWith(".json")
          ? path.dirname(projectName)
          : (info.project.getCurrentDirectory?.() ?? undefined);
        if (projectDir) typesugarConfig.load({ searchFrom: projectDir });

        pipelineOptions = {
          config: projectDir ? typesugarConfig.capture() : undefined,
          transformerConfig: { warnMissingGuard: true },
          // Opt-in (plugin config `"verbose": true` or TYPESUGAR_VERBOSE=1);
          // was hard-coded on, flooding the tsserver log (review #20).
          verbose:
            (info.config as { verbose?: boolean } | undefined)?.verbose === true ||
            process.env.TYPESUGAR_VERBOSE === "1",
          readFile: (fileName: string): string | undefined => {
            return readOriginalFile(fileName) ?? tsModule.sys?.readFile(fileName);
          },
          // `transformCache` holds every result anyway.
          maxCacheSize: Infinity,
          fileExists: (fileName: string): boolean => {
            return originalHost.fileExists?.(fileName) ?? tsModule.sys.fileExists(fileName);
          },
        };
        pipeline = new TransformationPipeline(compilerOptions, fileNames, pipelineOptions);
        for (const fileName of fileNames) {
          reported.set(path.normalize(fileName), boundGetScriptVersion(fileName) ?? "");
        }
      }
      return pipeline;
    }

    /** The version of each file that the pipeline has been told of. */
    const reported = new Map<string, string>();
    /**
     * Tell the pipeline that a file changed, once for each version: it makes a new program each
     * time, and every file that rests on this one finds the change.
     */
    function reportEdit(fileName: string): void {
      const version = boundGetScriptVersion(fileName) ?? "";
      if (reported.get(fileName) === version) return;
      reported.set(fileName, version);
      getPipeline().invalidate(fileName);
    }

    /**
     * With these files' texts replaced, the code a file would expand to; null
     * when its transform throws. In a pipeline of its own: the project's would
     * drop its program and its results for the files that depend on these.
     */
    function expandWith(texts: ReadonlyMap<string, string>): (fileName: string) => string | null {
      // Its own list of files: the project's grows by the libraries it loads,
      // and a library that is a root is named by its path, not its package.
      const fileNames = getPipeline().getFileNames();
      const { readFile } = pipelineOptions;
      const replaced = new Map([...texts].map(([name, text]) => [path.normalize(name), text]));
      const trial = new TransformationPipeline(info.project.getCompilerOptions(), fileNames, {
        ...pipelineOptions,
        readFile: (name) => replaced.get(path.normalize(name)) ?? readFile?.(name),
      });
      return (fileName) => {
        try {
          setComptimeEvaluationEnabled(comptimeEnabled());
          // The text that the editor's program has, to compare with it.
          return editorView(trial.transform(path.normalize(fileName))).code;
        } catch (error) {
          log(`Could not expand ${path.basename(fileName)} with a new name: ${error}`);
          return null;
        }
      };
    }

    /**
     * Extract typesugar error code from [TS9XXX] prefix in a message string.
     * Falls back to 9999 if no code is found.
     */
    function extractErrorCode(message: string): number {
      const match = message.match(/\[TS(\d{4})\]/);
      return match ? parseInt(match[1], 10) : 9999;
    }

    /**
     * Convert pipeline TransformDiagnostics to ts.Diagnostic[] for a given file.
     * The pipeline already maps their positions back to ORIGINAL-source
     * coordinates (through the HKT / comprehension rewrites), the same space
     * the mapped TS diagnostics are reported in. Information (`info`) becomes
     * a suggestion, which `getSuggestionDiagnostics` answers with.
     */
    function convertMacroDiagnostics(
      transformDiags: TransformDiagnostic[],
      fileName: string
    ): ts.Diagnostic[] {
      const program = oldLS.getProgram();
      let sourceFile = program?.getSourceFile(fileName);

      if (!sourceFile) {
        // Try normalized path variants — the program may store files
        // under a different path format (e.g., with or without symlink resolution)
        const normalized = path.normalize(fileName);
        for (const sf of program?.getSourceFiles() ?? []) {
          if (path.normalize(sf.fileName) === normalized) {
            sourceFile = sf;
            break;
          }
        }
      }

      if (!sourceFile) {
        log(`convertMacroDiagnostics: sourceFile not found for ${fileName}`);
      } else {
        log(`convertMacroDiagnostics: sourceFile.fileName = ${sourceFile.fileName}`);
      }

      const tsDiags: ts.Diagnostic[] = [];
      const suggestions: StoredSuggestion[] = [];

      for (const diag of transformDiags) {
        // Only include diagnostics for this file
        if (path.normalize(diag.file) !== path.normalize(fileName)) continue;

        const code = diag.code ?? extractErrorCode(diag.message);

        // TS server filters semantic diagnostics by d.file.fileName === requestedFile.
        // If the sourceFile path doesn't match exactly, the diagnostic is dropped.
        // We pass the sourceFile when available so that positions can be computed,
        // but fall back to undefined (passes the !d.file filter) if there's a
        // risk of path mismatch.
        tsDiags.push({
          file: sourceFile,
          start: diag.start,
          length: diag.length,
          messageText: diag.message,
          category:
            diag.severity === "error"
              ? tsModule.DiagnosticCategory.Error
              : diag.severity === "info"
                ? tsModule.DiagnosticCategory.Suggestion
                : tsModule.DiagnosticCategory.Warning,
          code,
          source: "typesugar",
        });

        if (diag.suggestion) {
          suggestions.push(diag.suggestion);
        }
      }

      // Cache suggestions for Quick Fix lookup
      if (suggestions.length > 0) {
        suggestionCache.set(path.normalize(fileName), suggestions);
      } else {
        suggestionCache.delete(path.normalize(fileName));
      }

      return tsDiags;
    }

    /**
     * Transform a file and cache the result
     */
    function getTransformResult(fileName: string): EditorResult | null {
      const normalizedFileName = path.normalize(fileName);

      // Check if we should transform this file
      const p = getPipeline();
      if (!p.shouldTransform(normalizedFileName)) {
        return null;
      }

      // Check cache validity using original version
      const currentVersion = boundGetScriptVersion(normalizedFileName);
      const cached = transformCache.get(normalizedFileName);
      let isCurrent = cached?.version === currentVersion;

      if (cached && isCurrent) {
        for (const [dep, version] of cached.depVersions) {
          if (dependencyVersion(dep, version.startsWith("file:")) !== version) {
            // Each time: a file that changed while a macro read it has no version to compare (`stampAfterRead`).
            if (version.startsWith("file:")) p.invalidate(dep);
            else reportEdit(dep);
            isCurrent = false;
          }
        }
        if (
          isCurrent &&
          cached.changesForAll === changesForAll &&
          cached.otherEnds === endedOtherwise(cached.result.failed)
        ) {
          return cached.result;
        }
      }

      // Invalidate stale cache entry and clear associated diagnostic caches
      if (!isCurrent) {
        if (cached && cached.version !== currentVersion) reportEdit(normalizedFileName);
        rawMacroDiagnosticCache.delete(normalizedFileName);
        suggestionCache.delete(normalizedFileName);
      }

      try {
        // The comptime switch is process-global; set it from THIS project's
        // opt-in each time, since another project's plugin may have set it.
        setComptimeEvaluationEnabled(comptimeEnabled());
        const started = Date.now();
        const from = p.transform(normalizedFileName);
        // Tried again already, in this state of the project.
        if (cached && isCurrent && cached.from === from) {
          cached.otherEnds = endedOtherwise(from.failed);
          cached.changesForAll = changesForAll;
          return cached.result;
        }
        const result = editorView(from);
        suggestionCache.delete(normalizedFileName);

        if (result.diagnostics.length > 0) {
          log(`Pipeline diagnostics for ${normalizedFileName}: ${result.diagnostics.length}`);
          for (const d of result.diagnostics) {
            log(`  [${d.severity}] ${d.message} (at ${d.start})`);
          }
        }

        // Cache raw diagnostics — they'll be converted to ts.Diagnostic lazily
        // in getSemanticDiagnostics when the program/sourceFile is available
        if (result.diagnostics.length > 0) {
          rawMacroDiagnosticCache.set(normalizedFileName, result.diagnostics);
          log(
            `Cached ${result.diagnostics.length} raw macro diagnostics for ${path.basename(normalizedFileName)}`
          );
        } else {
          rawMacroDiagnosticCache.delete(normalizedFileName);
        }

        const depVersions = new Map<string, string>();
        for (const dep of result.dependencies ?? []) {
          const readByMacro = result.readFiles?.has(dep) ?? false;
          depVersions.set(
            dep,
            readByMacro ? stampAfterRead(dep, started) : dependencyVersion(dep, false)
          );
        }
        // Cache unchanged results too, so we don't re-transform on every
        // getSemanticDiagnostics call.
        transforms++;
        if (from.failed !== undefined) {
          failures.set(from.failed, (failures.get(from.failed) ?? 0) + 1);
        }
        transformCache.set(normalizedFileName, {
          result,
          from,
          otherEnds: endedOtherwise(from.failed),
          changesForAll,
          version: currentVersion,
          depVersions,
        });
        syncReadFileWatchers();
        if (result.changed) {
          log(`Transformed ${normalizedFileName} (changed, ${result.code.length} chars)`);
        }

        return result;
      } catch (error) {
        log(`Transform error for ${normalizedFileName}: ${error}`);
        transformCache.delete(normalizedFileName);
        return null;
      }
    }

    /**
     * The mapper for a position the editor sends. A file the transform left
     * unchanged is served to TypeScript as written, so its positions map by
     * identity (whatever source map the pipeline produced is not for the text
     * TS sees). For a position TypeScript returned, use `programMapper`.
     */
    function getMapper(fileName: string): PositionMapper {
      const result = getTransformResult(fileName);
      return result?.changed ? result.mapper : new IdentityPositionMapper();
    }

    /** The transform result for a file TypeScript sees in expanded form, else null. */
    function expandedResult(fileName: string): EditorResult | null {
      const result = getTransformResult(path.normalize(fileName));
      return result?.changed ? result : null;
    }

    /**
     * The expansion whose text TypeScript was last given, else null: what a span
     * it returned is a position in. A newer one can already be in the cache, if
     * a file a macro reads was saved while TypeScript worked.
     */
    function programResult(fileName: string): EditorResult | null {
      const result = programTransform(fileName);
      return result?.changed ? result : null;
    }

    /** The mapper for a position TypeScript returned (see `programResult`). */
    function programMapper(fileName: string): PositionMapper {
      return programResult(fileName)?.mapper ?? new IdentityPositionMapper();
    }

    /** As `programResult`, also for a file whose transform changed nothing. */
    function programTransform(fileName: string): EditorResult | null {
      const normalizedFileName = path.normalize(fileName);
      const last = lastServed.get(normalizedFileName);
      return last && last.version === boundGetScriptVersion(normalizedFileName)
        ? last.result
        : getTransformResult(normalizedFileName);
    }

    /**
     * Map a span TypeScript returned in `fileName` that must be the user's own
     * text (a rename location, a reference, an edit's range) to the source.
     * Null when it is in macro-generated code (see mapSourceSpanToOriginal):
     * the caller drops it, by design.
     */
    function toSourceSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
      const result = programResult(fileName);
      if (!result) return span;
      const { original, code } = result;
      const mapped = mapSourceSpanToOriginal(span, result.mapper, { original, transformed: code });
      // Generated code can map onto a part of a word that happens to match it.
      return mapped &&
        isWord(code.slice(span.start, span.start + span.length)) &&
        isInsideWord(original, mapped.start, mapped.length) &&
        !isInsideWord(code, span.start, span.length)
        ? null
        : mapped;
    }

    /**
     * Map edits TypeScript computed on the expanded code back to the source.
     * Null when any edit touches macro-generated code: applying part of a fix
     * or refactor would leave the user's file inconsistent.
     */
    function toSourceEdits(
      changes: readonly ts.FileTextChanges[],
      what: string
    ): ts.FileTextChanges[] | null {
      const mapped: ts.FileTextChanges[] = [];
      for (const fileChange of changes) {
        const textChanges: ts.TextChange[] = [];
        for (const change of fileChange.textChanges) {
          const span =
            toSourceSpan(fileChange.fileName, change.span) ??
            toSourceInsertionPoint(fileChange.fileName, change.span);
          if (!span) {
            log(
              `${what} edits macro-generated code in ${path.basename(fileChange.fileName)} ` +
                `(${change.span.start}+${change.span.length}); not offered`
            );
            return null;
          }
          textChanges.push({ ...change, span });
        }
        mapped.push({ ...fileChange, textChanges });
      }
      return mapped;
    }

    /**
     * An edit's insertion point (an empty span) that toSourceSpan rejected,
     * placed by the user's text that follows it. "Add missing import" inserts
     * before the first statement after the imports; when the transform
     * removed the import before it (a macro import), that statement often
     * starts with a comment or JSDoc, which has no mapping of its own, so the
     * fix was dropped. The text from the insertion point up to the next
     * position that maps onto the same character in the source must also be
     * the text just before that position in the source (whitespace aside);
     * the insertion goes before it there. Generated text in between is not in
     * the source, so an insertion next to generated code is still rejected.
     */
    function toSourceInsertionPoint(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
      if (span.length !== 0) return null;
      const result = programResult(fileName);
      if (!result) return null;
      const { original, code, mapper } = result;
      const limit = Math.min(code.length, span.start + 2000);
      let anchor = -1;
      let anchorOriginal = -1;
      for (let p = span.start; p < limit; p++) {
        if (/\s/.test(code[p])) continue;
        const o = mapper.toOriginal(p);
        if (o !== null && original[o] === code[p]) {
          anchor = p;
          anchorOriginal = o;
          break;
        }
      }
      if (anchor < 0) return null;
      // Walk back from the anchor in both texts over the in-between text.
      let o = anchorOriginal;
      for (let p = anchor - 1; p >= span.start; p--) {
        if (/\s/.test(code[p])) continue;
        while (o > 0 && /\s/.test(original[o - 1])) o--;
        if (o === 0 || original[o - 1] !== code[p]) return null;
        o--;
      }
      // TypeScript inserts at a line start: keep the source's indentation
      // after the insertion, not before it.
      if (span.start === 0 || code[span.start - 1] === "\n") {
        while (o > 0 && (original[o - 1] === " " || original[o - 1] === "\t")) o--;
      }
      return { start: o, length: 0 };
    }

    /**
     * A request's source span as a range of the expanded code (see
     * mapTextSpanToTransformed): its ends may fall in comments, which have no
     * mapping of their own.
     */
    function toTransformedRange(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
      const result = expandedResult(fileName);
      if (!result) return span;
      return mapTextSpanToTransformed(span, result.mapper, {
        original: result.original.length,
        transformed: result.code.length,
      });
    }

    /** Line starts of the source text, for toLineColumnOffset (cached per transform). */
    const sourceLineStarts = new WeakMap<EditorResult, number[]>();
    /** Call ends of the source text, for expansion inlay hints (cached per transform). */
    const sourceCallEndsCache = new WeakMap<EditorResult, Map<number, number>>();

    // ---------------------------------------------------------------------------
    // Register diagnostic suppression rules
    // ---------------------------------------------------------------------------

    // Register all built-in diagnostic suppression rules via the unified registration function
    // (PEP-034 Wave 1). This prevents drift between IDE paths.
    const positionMapFn: PositionMapFn = (
      fileName: string,
      transformedPos: number
    ): number | null => {
      return programMapper(fileName).toOriginal(transformedPos);
    };
    {
      // The TypeRewriteAssignment rule finds @opaque/@adt types through the
      // type-rewrite index, whose providers may not be registered yet when the
      // editor asks for diagnostics before any file has been transformed.
      ensureTypeRewriteProviders();
      const registered = registerAllDiagnosticSuppressionRules({ positionMapFn });
      for (const name of registered) {
        log(`Registered ${name} diagnostic suppression rule`);
      }
    }

    if (isDiagnosticSuppressionAuditEnabled()) {
      log("Diagnostic suppression audit mode enabled (TYPESUGAR_SHOW_SUPPRESSED_DIAGNOSTICS=1)");
    }

    // ---------------------------------------------------------------------------
    // Intercept the original host to serve transformed content.
    // oldLS re-reads from the host when the version string changes.
    // ---------------------------------------------------------------------------

    // What each file was served as since the program last began to sync.
    // TypeScript asks for a file's text and its version in separate calls. If a
    // file a macro reads is saved between them, a transform for each call would
    // pair the old text with the new version, and the program would keep that
    // text for good. So both calls get the same transform until the next sync,
    // which sees that the read file changed.
    const served = new Map<string, Served>();
    let pinServed = false;
    const servedResult = (normalizedFileName: string): EditorResult | null => {
      if (!pinServed) return getTransformResult(normalizedFileName);
      const version = boundGetScriptVersion(normalizedFileName);
      const pinned = served.get(normalizedFileName);
      // Not `pinned?.version`: the version of a deleted file is undefined.
      if (pinned && pinned.version === version) return pinned.result;
      const result = getTransformResult(normalizedFileName);
      const pin = { version, result };
      served.set(normalizedFileName, pin);
      lastServed.set(normalizedFileName, pin);
      return result;
    };

    const wrappedGetScriptSnapshot = (fileName: string): ts.IScriptSnapshot | undefined => {
      const normalizedFileName = path.normalize(fileName);

      // Try pipeline transformation first
      const result = servedResult(normalizedFileName);
      if (result && result.changed) {
        return tsModule.ScriptSnapshot.fromString(result.code);
      }

      return boundGetScriptSnapshot(fileName);
    };

    const wrappedGetScriptVersion = (fileName: string): string => {
      const normalizedFileName = path.normalize(fileName);
      const baseVersion = boundGetScriptVersion(normalizedFileName);
      const result = servedResult(normalizedFileName);
      if (result?.changed) {
        // Hash, not length: a re-transform (e.g. after a dependency edit)
        // that produces different code of the same length must still make
        // TS re-read the snapshot.
        return `${baseVersion}-ts-${hashContent(result.code)}`;
      }

      return baseVersion;
    };

    // Modify the original host (for the existing LS)
    originalHost.getScriptSnapshot = wrappedGetScriptSnapshot;
    originalHost.getScriptVersion = wrappedGetScriptVersion;
    // TypeScript asks this each time it makes a program, before it asks for any file: the first of
    // them may rest on an edit of the last.
    originalHost.getScriptFileNames = (): string[] => {
      const fileNames = boundGetScriptFileNames();
      if (pipeline) {
        for (const fileName of fileNames) reportEdit(path.normalize(fileName));
        const isOtherList = pipeline.setRootFiles(fileNames);
        const key = pipeline.getCacheKey();
        if (isOtherList || key !== keyForAll) changesForAll++;
        keyForAll = key;
      }
      return fileNames;
    };

    // The language service re-syncs its program only when the project changed,
    // and saving a file only a macro reads doesn't change it. How it asks
    // depends on the host:
    //
    // - tsserver's project updates only if it is marked dirty, and is asked
    //   through `updateFromProject` before each request. The watcher marks it,
    //   but a request can arrive before the watcher does.
    // - Any other host is asked for its project version, so the read files'
    //   stamps are added to that.
    //
    // Either way the next request re-expands the files that read them.
    const syncingHost = originalHost as { updateFromProject?: () => void };
    if (syncingHost.updateFromProject) {
      pinServed = true;
      const boundUpdateFromProject = syncingHost.updateFromProject.bind(originalHost);
      syncingHost.updateFromProject = (): void => {
        served.clear();
        // A file transformed since the last update (for its macro diagnostics,
        // say) has a fresh cache entry that the program hasn't seen.
        if (forgetChangedReads() || transforms !== syncedTransforms) {
          (info.project as { markAsDirty?: () => void }).markAsDirty?.();
        }
        boundUpdateFromProject();
        syncedTransforms = transforms;
      };
    }
    if (originalHost.getProjectVersion) {
      const boundGetProjectVersion = originalHost.getProjectVersion.bind(originalHost);
      const syncsByVersion = !syncingHost.updateFromProject;
      if (syncsByVersion) pinServed = true;
      originalHost.getProjectVersion = (): string => {
        if (syncsByVersion) served.clear();
        const base = boundGetProjectVersion();
        if (readFileWatchers.size === 0) return base;
        return `${base}-reads-${hashContent(readFileStamps())}`;
      };
    }

    // ---------------------------------------------------------------------------
    // Create proxy for the LanguageService
    // The original host is already modified above, so oldLS will re-read
    // transformed content when the version string changes.
    // ---------------------------------------------------------------------------
    const proxy = Object.create(null) as ts.LanguageService;
    const oldLS = info.languageService;

    // Every method; the overrides below replace those they map.
    const sourceContext: SourceMethodsContext = {
      tsModule,
      expanded: oldLS,
      sourceHost: sourceHostOf(originalHost, {
        getScriptSnapshot: boundGetScriptSnapshot,
        getScriptVersion: boundGetScriptVersion,
      }),
      expandedResult,
      programResult,
      expandWith,
      macrosFailed: (fileName) =>
        getPipeline().shouldTransform(path.normalize(fileName)) &&
        getTransformResult(fileName)?.diagnostics.every((d) => d.severity === "info") !== true,
      hasExpandedFile: () => info.project.getFileNames().some((f) => expandedResult(f) !== null),
      toSourceSpan,
      toExpandedSpan: toTransformedRange,
    };
    installSourceMethods(proxy, sourceContext);
    const inSource = sourceAnswers(sourceContext);

    // ---------------------------------------------------------------------------
    // Override: Diagnostic methods (map positions back to original)
    // ---------------------------------------------------------------------------

    /** Where an error or warning on a file's expanded text goes in its source. */
    const placements = new WeakMap<EditorResult, ReturnType<typeof placementInSource>>();
    function placementOf(result: EditorResult, fileName: string) {
      let place = placements.get(result);
      if (!place) {
        place = placementInSource(fileName, result.code, result.sourceMap, result.original);
        placements.set(result, place);
      }
      return place;
    }

    /**
     * Map a single diagnostic's positions back to original source. An error or
     * warning (`attribute`) goes where the CLI's expanded check puts it
     * (`placementInSource`), also from generated code: an `@impl` instance's
     * missing member is TS1360 at the generated `satisfies`, and dropping it
     * hid the error the instance has. Null for a suggestion about generated
     * code: nothing the user can act on.
     */
    function mapDiagnostic(
      diag: ts.Diagnostic,
      mapper: PositionMapper,
      fileName: string,
      attribute: boolean
    ): ts.Diagnostic | null {
      if (diag.start === undefined) return diag;
      if (
        attribute &&
        (diag.category === tsModule.DiagnosticCategory.Error ||
          diag.category === tsModule.DiagnosticCategory.Warning)
      ) {
        const result = programResult(fileName);
        const sf = diag.file ?? oldLS.getProgram()?.getSourceFile(fileName);
        if (result && sf?.text === result.code) {
          return { ...diag, ...placementOf(result, fileName)(diag.start, diag.length ?? 0) };
        }
      }

      const originalStart = mapper.toOriginal(diag.start);
      if (originalStart === null) return null;

      // Map the length as well
      let originalLength = diag.length;
      if (diag.length !== undefined) {
        const originalEnd = mapper.toOriginal(diag.start + diag.length);
        if (originalEnd !== null) {
          originalLength = Math.max(1, originalEnd - originalStart);
        }
      }

      return {
        ...diag,
        start: originalStart,
        length: originalLength,
      };
    }

    /**
     * Map an array of diagnostics. One placed at a source node from generated
     * code (see mapDiagnostic) is left out when the same error is already
     * reported there.
     */
    function mapDiagnostics<T extends ts.Diagnostic>(
      diagnostics: readonly T[],
      fileName: string,
      attribute = true
    ): T[] {
      const mapper = programMapper(fileName);
      const mapped: T[] = [];
      const seen = new Set<string>();
      const key = (d: ts.Diagnostic) =>
        `${d.start}\0${d.code}\0${tsModule.flattenDiagnosticMessageText(d.messageText, "\n")}`;

      for (const diag of diagnostics) {
        const mappedDiag = mapDiagnostic(diag, mapper, fileName, attribute);
        if (mappedDiag === null) continue;
        const k = key(mappedDiag);
        if (seen.has(k)) continue;
        seen.add(k);
        mapped.push(inSource.relatedInformation(mappedDiag) as T);
      }

      return mapped;
    }

    /**
     * Is `d` TypeScript's "unused directive" error (TS2578) about a
     * `// @ts-expect-error` that accepted a macro's error? In an expanded file
     * it is the directive above the same code as written.
     */
    function isAboutUsedDirective(d: ts.Diagnostic, fileName: string): boolean {
      if (d.code !== UNUSED_EXPECT_ERROR || !d.file || d.start === undefined) return false;
      const result = programTransform(fileName);
      const expected = result?.expectedErrors;
      if (!result || !expected) return false;
      if (!result.changed) return expected.includes(d.start);
      const covered = lineCoveredBy(d.file.text, d.start + (d.length ?? 0));
      const at = covered === undefined ? null : result.mapper.toOriginal(covered);
      if (at === null) return false;
      const file = getPipeline().getProgram(fileName).getSourceFile(fileName);
      if (!file) return false;
      const written = parseAsWritten(file, result.original);
      return expected.includes(directiveAbove(written, at)?.range.pos ?? -1);
    }

    /**
     * What `erasableSyntaxOnly` rejects in an expanded file as written (TS1294). TypeScript's own
     * answer is about the expansion, which has the namespaces of generated companions too.
     */
    function unerasableAsWritten(
      program: ts.Program | undefined,
      fileName: string
    ): ts.Diagnostic[] | undefined {
      const result = programTransform(fileName);
      if (!result?.changed) return undefined;
      return result.unerasable?.map((span) => notErasable(program?.getSourceFile(fileName), span));
    }

    /**
     * TS9228, the reads of an erased type that are still in the JavaScript, and
     * TS9230, its values used as a structural type. In a file with nothing
     * expanded as well: what its imports declare can be erased elsewhere.
     * `answered`: the unused `@ts-expect-error`s that are for one of them.
     */
    function missedErasures(
      program: ts.Program | undefined,
      fileName: string,
      reported: readonly ts.Diagnostic[],
      answered: Set<ts.Diagnostic>
    ): ts.Diagnostic[] {
      if (!program) return [];
      return survivingMemberDiagnostics({
        A: getPipeline().getProgram(fileName),
        B: program,
        inScope: (f) => path.normalize(f) === fileName,
        reported,
        erasedReads: (f) => programResult(f)?.checked?.erasedReads,
        answered,
      });
    }

    proxy.getSemanticDiagnostics = (fileName: string): ts.Diagnostic[] => {
      const normalizedFileName = path.normalize(fileName);

      // Ensure transformation has run (populates rawMacroDiagnosticCache)
      getTransformResult(normalizedFileName);

      // Get TypeScript's own diagnostics (positions in transformed code)
      const diagnostics = oldLS
        .getSemanticDiagnostics(fileName)
        .filter((d) => !isAboutUsedDirective(d, normalizedFileName));

      // Apply diagnostic suppression filtering before position mapping — this runs all
      // registered rules (including MacroGenerated) to suppress diagnostics
      // that typesugar's rewrite system handles.
      const program = oldLS.getProgram();
      let suppressionFiltered: readonly ts.Diagnostic[];
      if (program && getDiagnosticSuppressionRules().length > 0) {
        const checker = program.getTypeChecker();
        suppressionFiltered = filterDiagnostics(
          diagnostics,
          checker,
          (fn) => program.getSourceFile(fn),
          // This project's program + position map: without it the
          // OperatorOverload rule suppresses nothing and MacroGenerated uses
          // whichever project registered last.
          { program, positionMapFn }
        );
      } else {
        suppressionFiltered = diagnostics;
      }

      // Map remaining diagnostics back to original positions
      const answered = new Set<ts.Diagnostic>();
      const missed = missedErasures(program, normalizedFileName, diagnostics, answered);
      const unerasable = unerasableAsWritten(program, normalizedFileName);
      const kept = suppressionFiltered.filter(
        (d) => !answered.has(d) && !(unerasable && d.code === NOT_ERASABLE)
      );
      const mapped = [...mapDiagnostics([...kept, ...missed], fileName), ...(unerasable ?? [])];

      // Convert raw macro diagnostics to ts.Diagnostic[] now that the program is available
      const rawDiags = rawMacroDiagnosticCache.get(normalizedFileName) ?? [];
      const macroDiags = convertMacroDiagnostics(rawDiags, normalizedFileName).filter(
        (d) => d.category !== tsModule.DiagnosticCategory.Suggestion
      );
      // The macros can have reported a member that wasn't erased already.
      const isReported = (d: ts.Diagnostic): boolean =>
        d.code === TS9228.code && macroDiags.some((m) => m.code === d.code && m.start === d.start);
      const combined = [...mapped.filter((d) => !isReported(d)), ...macroDiags];

      if (combined.length > 0 || suppressionFiltered.length < diagnostics.length) {
        const suppressedCount = diagnostics.length - suppressionFiltered.length;
        log(
          `Semantic diagnostics for ${path.basename(fileName)}: ` +
            `${diagnostics.length} TS raw → ${suppressionFiltered.length} after diagnostic suppression (${suppressedCount} suppressed) → ` +
            `${mapped.length} mapped + ${macroDiags.length} macro = ${combined.length} total`
        );
      }
      return combined;
    };

    proxy.getSyntacticDiagnostics = (fileName: string): ts.DiagnosticWithLocation[] => {
      const diagnostics = oldLS.getSyntacticDiagnostics(fileName);
      return mapDiagnostics(diagnostics, fileName);
    };

    proxy.getSuggestionDiagnostics = (fileName: string): ts.DiagnosticWithLocation[] => {
      const diagnostics = oldLS.getSuggestionDiagnostics(fileName);

      // Apply diagnostic suppression filtering to suggestion diagnostics
      const program = oldLS.getProgram();
      let suppressionFiltered: readonly ts.DiagnosticWithLocation[];
      if (program && getDiagnosticSuppressionRules().length > 0) {
        const checker = program.getTypeChecker();
        suppressionFiltered = filterDiagnostics(
          diagnostics,
          checker,
          (fn) => program.getSourceFile(fn),
          // This project's program + position map: without it the
          // OperatorOverload rule suppresses nothing and MacroGenerated uses
          // whichever project registered last.
          { program, positionMapFn }
        ) as ts.DiagnosticWithLocation[];
      } else {
        suppressionFiltered = diagnostics;
      }

      // What macros report as information. The transform is the one the
      // semantic diagnostics read, from the cache.
      const normalizedFileName = path.normalize(fileName);
      const macroDiags = getTransformResult(normalizedFileName)?.diagnostics ?? [];
      const information = convertMacroDiagnostics(macroDiags, normalizedFileName).filter(
        (d) => d.category === tsModule.DiagnosticCategory.Suggestion
      ) as ts.DiagnosticWithLocation[];

      return [...mapDiagnostics(suppressionFiltered, fileName, false), ...information];
    };

    // ---------------------------------------------------------------------------
    // Override: Code fixes for macro diagnostics (Quick Fix menu)
    // ---------------------------------------------------------------------------

    /** The macro diagnostics with one of `codes` that touch `start`-`end`. */
    function macroDiagnosticsAt(
      fileName: string,
      start: number,
      end: number,
      codes: readonly number[]
    ) {
      return (rawMacroDiagnosticCache.get(fileName) ?? []).filter(
        (d) =>
          path.normalize(d.file) === fileName &&
          codes.includes(d.code ?? 0) &&
          d.start <= end &&
          d.start + d.length >= start
      );
    }

    function typesugarFixes(
      fileName: string,
      start: number,
      end: number,
      errorCodes: readonly number[]
    ): ts.CodeFixAction[] {
      const found: DiagnosticFix[] = macroDiagnosticsAt(fileName, start, end, errorCodes).flatMap(
        (d) => d.data?.fixes ?? []
      );
      const tsCodes = errorCodes.filter((c) => FIXABLE_TS_CODES.has(c));
      const text = tsCodes.length > 0 ? readOriginalFile(fileName) : undefined;
      if (text !== undefined) {
        // The pipeline's program: it holds the project's own files as this
        // package's TypeScript, not the editor's, parsed them.
        const program = getPipeline().getProgram();
        const written = parseWritten(fileName, text);
        for (const code of tsCodes) found.push(...tsErrorFixes(code, start, written, program));
      }
      // A macro's hand-written suggestion is offered below.
      const listed = new Set(suggestionCache.get(fileName)?.map((s) => s.description));
      const fixes = found.filter((fix) => !listed.has(fix.description));
      return fixes.map((fix) => {
        const files = [...new Set(fix.edits.map((e) => e.file))];
        return {
          fixName: "typesugar-fix",
          description: fix.description,
          changes: files.map((file) => ({
            fileName: file,
            textChanges: fix.edits
              .filter((e) => e.file === file)
              .map((e) => ({
                span: { start: e.start, length: e.end - e.start },
                newText: e.newText,
              })),
          })),
        };
      });
    }

    proxy.getCodeFixesAtPosition = (
      fileName: string,
      start: number,
      end: number,
      errorCodes: readonly number[],
      formatOptions: ts.FormatCodeSettings,
      preferences: ts.UserPreferences
    ): readonly ts.CodeFixAction[] => {
      const normalizedFileName = path.normalize(fileName);

      // TypeScript's own fixes: it finds the error in the EXPANDED code, so
      // the span goes in mapped, and the fixes' edits come back mapped (a fix
      // that would edit macro-generated code is not offered).
      const original: ts.CodeFixAction[] = [];
      // Not for a macro's code: TypeScript has unrelated errors with some of the
      // same numbers (TS9009), and its fix for one can crash on other code.
      const macroCodes = new Set(
        macroDiagnosticsAt(normalizedFileName, start, end, errorCodes).map((d) => d.code)
      );
      const tsOwnCodes = errorCodes.filter((c) => !macroCodes.has(c));
      const range = toTransformedRange(normalizedFileName, { start, length: end - start });
      if (range && tsOwnCodes.length > 0) {
        const tsFixes = oldLS.getCodeFixesAtPosition(
          fileName,
          range.start,
          range.start + range.length,
          tsOwnCodes,
          formatOptions,
          preferences
        );
        for (const fix of tsFixes) {
          const changes = toSourceEdits(fix.changes, `Code fix ${fix.fixName}`);
          if (changes) original.push({ ...fix, changes });
        }
      } else if (!range) {
        log(`getCodeFixesAtPosition: could not map ${start}-${end} in ${fileName}`);
      }

      // The fixes `typesugar fix` has, from the same data: a macro
      // diagnostic's own, and typesugar's for TypeScript's errors.
      original.push(...typesugarFixes(normalizedFileName, start, end, errorCodes));

      // Check if any of the error codes are in the typesugar range (9001-9999)
      const hasTypesugarCodes = errorCodes.some((c) => c >= 9001 && c <= 9999);
      if (!hasTypesugarCodes) {
        return original;
      }

      // Look for typesugar diagnostics with suggestions at this position
      const fileSuggestions = suggestionCache.get(normalizedFileName);
      if (!fileSuggestions || fileSuggestions.length === 0) {
        return original;
      }

      const fixes: ts.CodeFixAction[] = [];
      for (const suggestion of fileSuggestions) {
        // Check if the suggestion overlaps with the requested range
        const suggestionEnd = suggestion.start + suggestion.length;
        if (suggestion.start <= end && suggestionEnd >= start) {
          fixes.push({
            fixName: "typesugar-fix",
            description: suggestion.description,
            changes: [
              {
                fileName: normalizedFileName,
                textChanges: [
                  {
                    span: { start: suggestion.start, length: suggestion.length },
                    newText: suggestion.replacement,
                  },
                ],
              },
            ],
            fixId: "typesugar-fix",
            fixAllDescription: suggestion.description,
          });
        }
      }

      if (fixes.length > 0) {
        log(`Providing ${fixes.length} typesugar Quick Fix(es) for ${path.basename(fileName)}`);
      }

      return [...original, ...fixes];
    };

    proxy.getCombinedCodeFix = (
      scope: ts.CombinedCodeFixScope,
      fixId: {},
      formatOptions: ts.FormatCodeSettings,
      preferences: ts.UserPreferences
    ): ts.CombinedCodeActions => {
      // "Fix all in file": TypeScript computes the edits on the expanded code.
      const combined = oldLS.getCombinedCodeFix(scope, fixId, formatOptions, preferences);
      const changes = toSourceEdits(combined.changes, `Combined code fix ${String(fixId)}`);
      return { ...combined, changes: changes ?? [] };
    };

    // ---------------------------------------------------------------------------
    // Override: Position-based IDE features (map positions bidirectionally)
    // ---------------------------------------------------------------------------

    /**
     * Check if a function's first parameter type is compatible with a target type
     */
    function isFirstParamCompatible(
      checker: ts.TypeChecker,
      fnSymbol: ts.Symbol,
      targetType: ts.Type
    ): boolean {
      const decl = fnSymbol.getDeclarations()?.[0];
      if (
        !decl ||
        (!tsModule.isFunctionDeclaration(decl) &&
          !tsModule.isArrowFunction(decl) &&
          !tsModule.isFunctionExpression(decl) &&
          !tsModule.isMethodDeclaration(decl))
      ) {
        return false;
      }

      const signature = checker.getSignatureFromDeclaration(decl as ts.SignatureDeclaration);
      if (!signature) return false;

      const params = signature.getParameters();
      if (params.length === 0) return false;

      const firstParam = params[0];
      const firstParamDecl = firstParam.getDeclarations()?.[0];
      if (!firstParamDecl || !tsModule.isParameter(firstParamDecl)) return false;

      const firstParamType = checker.getTypeAtLocation(firstParamDecl);

      // Check if targetType is assignable to firstParamType
      return checker.isTypeAssignableTo(targetType, firstParamType);
    }

    /**
     * Get extension method completions for a given receiver type
     */
    function getExtensionCompletions(
      sourceFile: ts.SourceFile,
      receiverType: ts.Type,
      checker: ts.TypeChecker
    ): ts.CompletionEntry[] {
      const extensions: ts.CompletionEntry[] = [];
      const seen = new Set<string>();

      // Scan import declarations for potential extension functions
      for (const stmt of sourceFile.statements) {
        if (!tsModule.isImportDeclaration(stmt)) continue;

        const clause = stmt.importClause;
        if (!clause) continue;

        // Handle named imports: import { foo, bar } from "module"
        if (clause.namedBindings && tsModule.isNamedImports(clause.namedBindings)) {
          for (const spec of clause.namedBindings.elements) {
            const name = spec.name.text;
            if (seen.has(name)) continue;

            const symbol = checker.getSymbolAtLocation(spec.name);
            if (!symbol) continue;

            // Resolve alias if necessary
            const resolved = checker.getAliasedSymbol(symbol);
            const targetSymbol = resolved ?? symbol;

            if (isFirstParamCompatible(checker, targetSymbol, receiverType)) {
              seen.add(name);
              extensions.push({
                name,
                kind: tsModule.ScriptElementKind.functionElement,
                sortText: "1" + name, // Sort after native methods
                insertText: `${name}()`,
                labelDetails: {
                  description: "(extension)",
                },
              });
            }
          }
        }

        // Handle namespace imports: import * as Ext from "module"
        if (clause.namedBindings && tsModule.isNamespaceImport(clause.namedBindings)) {
          const namespaceSymbol = checker.getSymbolAtLocation(clause.namedBindings.name);
          if (!namespaceSymbol) continue;

          const exports = checker.getExportsOfModule(namespaceSymbol);
          for (const exp of exports) {
            const name = exp.getName();
            if (seen.has(name)) continue;

            if (isFirstParamCompatible(checker, exp, receiverType)) {
              seen.add(name);
              extensions.push({
                name,
                kind: tsModule.ScriptElementKind.functionElement,
                sortText: "1" + name,
                insertText: `${name}()`,
                labelDetails: {
                  description: `(extension from ${clause.namedBindings.name.text})`,
                },
              });
            }
          }
        }
      }

      return extensions;
    }

    /**
     * Detect if we're in a property access context (after a dot)
     */
    function getReceiverTypeAtPosition(
      sourceFile: ts.SourceFile,
      position: number,
      checker: ts.TypeChecker
    ): ts.Type | null {
      // Find the node at this position
      function findNodeAtPosition(node: ts.Node): ts.Node | undefined {
        if (position >= node.getStart() && position <= node.getEnd()) {
          return tsModule.forEachChild(node, findNodeAtPosition) || node;
        }
        return undefined;
      }

      const node = findNodeAtPosition(sourceFile);
      if (!node) return null;

      // Check if we're in a property access expression
      let current: ts.Node | undefined = node;
      while (current) {
        if (tsModule.isPropertyAccessExpression(current)) {
          // Get the type of the expression being accessed
          return checker.getTypeAtLocation(current.expression);
        }
        // Check if cursor is right after a dot by looking at parent
        if (current.parent && tsModule.isPropertyAccessExpression(current.parent)) {
          if (
            current === current.parent.name ||
            (position > current.parent.expression.getEnd() &&
              position <= current.parent.name.getEnd())
          ) {
            return checker.getTypeAtLocation(current.parent.expression);
          }
        }
        current = current.parent;
      }

      return null;
    }

    proxy.getCompletionsAtPosition = (
      fileName: string,
      position: number,
      options: ts.GetCompletionsAtPositionOptions | undefined,
      ...rest: []
    ): ts.WithMetadata<ts.CompletionInfo> | undefined => {
      const mapper = getMapper(fileName);
      const transformedPosition = mapper.toTransformed(position);

      if (transformedPosition === null) {
        log(`getCompletionsAtPosition: could not map position ${position} in ${fileName}`);
        return undefined;
      }

      const result = oldLS.getCompletionsAtPosition(
        fileName,
        transformedPosition,
        options,
        ...rest
      );

      // Accepting an entry replaces its span, so one that isn't the user's own
      // text can't be offered.
      const mappedEntries = inSource
        .completionEntries(fileName, result?.entries ?? [])
        .flatMap((entry) => {
          if (!entry.replacementSpan) return [entry];
          // An import statement being typed is replaced as a whole.
          const replacementSpan =
            toSourceSpan(fileName, entry.replacementSpan) ??
            inSource.declarationSpan(fileName, entry.replacementSpan);
          return replacementSpan ? [{ ...entry, replacementSpan }] : [];
        });
      const optionalReplacementSpan =
        result?.optionalReplacementSpan && toSourceSpan(fileName, result.optionalReplacementSpan);

      // Try to add extension method completions
      try {
        const program = oldLS.getProgram();
        if (program) {
          const checker = program.getTypeChecker();
          const sourceFile = program.getSourceFile(fileName);

          if (sourceFile) {
            const receiverType = getReceiverTypeAtPosition(
              sourceFile,
              transformedPosition,
              checker
            );

            if (receiverType) {
              const extensionCompletions = getExtensionCompletions(
                sourceFile,
                receiverType,
                checker
              );

              if (extensionCompletions.length > 0) {
                log(
                  `Adding ${extensionCompletions.length} extension completions for ${checker.typeToString(receiverType)}`
                );

                // Filter out extensions that duplicate existing entries
                const existingNames = new Set(mappedEntries.map((e) => e.name));
                const newExtensions = extensionCompletions.filter(
                  (e) => !existingNames.has(e.name)
                );

                mappedEntries.push(...newExtensions);
              }
            }
          }
        }
      } catch (error) {
        log(`Error getting extension completions: ${error}`);
      }

      if (mappedEntries.length === 0 && !result) {
        return undefined;
      }

      return {
        ...result,
        isGlobalCompletion: result?.isGlobalCompletion ?? false,
        isMemberCompletion: result?.isMemberCompletion ?? true,
        isNewIdentifierLocation: result?.isNewIdentifierLocation ?? false,
        optionalReplacementSpan: optionalReplacementSpan ?? undefined,
        entries: mappedEntries,
      } as ts.WithMetadata<ts.CompletionInfo>;
    };

    // `...rest: []`: tsserver passes arguments the public signature doesn't have.
    proxy.getQuickInfoAtPosition = (
      fileName: string,
      position: number,
      ...rest: []
    ): ts.QuickInfo | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        log(`getQuickInfoAtPosition: could not map position ${position} in ${fileName}`);
        return undefined;
      }

      const result = oldLS.getQuickInfoAtPosition(fileName, transformedPosition, ...rest);

      if (!result) return result;

      // Map the textSpan back to original coordinates
      const mappedSpan = mapTextSpanToOriginal(result.textSpan, programMapper(fileName));
      if (!mappedSpan) return undefined;

      return {
        ...inSource.documentation(result),
        textSpan: mappedSpan,
      };
    };

    proxy.getDefinitionAtPosition = (
      fileName: string,
      position: number,
      ...rest: []
    ): readonly ts.DefinitionInfo[] | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        log(`getDefinitionAtPosition: could not map position ${position} in ${fileName}`);
        return undefined;
      }

      const definitions = oldLS.getDefinitionAtPosition(fileName, transformedPosition, ...rest);

      if (!definitions) return definitions;

      return definitions.flatMap((def) => {
        const targetMapper = programMapper(def.fileName);
        const mappedSpan = mapTextSpanToOriginal(def.textSpan, targetMapper);

        if (!mappedSpan) {
          log(`Definition in macro-generated code of ${path.basename(def.fileName)}; dropped`);
          return [];
        }

        let mappedContextSpan = def.contextSpan;
        if (def.contextSpan) {
          mappedContextSpan = inSource.declarationSpan(def.fileName, def.contextSpan) ?? undefined;
        }

        return {
          ...def,
          textSpan: mappedSpan,
          contextSpan: mappedContextSpan,
        };
      });
    };

    proxy.getDefinitionAndBoundSpan = (
      fileName: string,
      position: number
    ): ts.DefinitionInfoAndBoundSpan | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        log(`getDefinitionAndBoundSpan: could not map position ${position} in ${fileName}`);
        return undefined;
      }

      const result = oldLS.getDefinitionAndBoundSpan(fileName, transformedPosition);

      if (!result) return result;

      const mappedTextSpan = mapTextSpanToOriginal(result.textSpan, programMapper(fileName));
      if (!mappedTextSpan) return undefined;

      const mappedDefinitions = result.definitions?.flatMap((def) => {
        const targetMapper = programMapper(def.fileName);
        const mappedDefSpan = mapTextSpanToOriginal(def.textSpan, targetMapper);

        if (!mappedDefSpan) {
          log(`Definition in macro-generated code of ${path.basename(def.fileName)}; dropped`);
          return [];
        }

        let mappedContextSpan = def.contextSpan;
        if (def.contextSpan) {
          mappedContextSpan = inSource.declarationSpan(def.fileName, def.contextSpan) ?? undefined;
        }

        return {
          ...def,
          textSpan: mappedDefSpan,
          contextSpan: mappedContextSpan,
        };
      });

      return {
        textSpan: mappedTextSpan,
        definitions: mappedDefinitions,
      };
    };

    /**
     * tsserver turns the offsets of definitions (and implementations) into
     * line/column with this, on whatever text the language service has, which
     * is the EXPANDED code. Our results are already source offsets, so convert
     * them on the source text, or a jump after a @derive companion lands lines
     * off (PEP-060 item 5).
     */
    if (typeof oldLS.toLineColumnOffset === "function") {
      proxy.toLineColumnOffset = (fileName: string, position: number): ts.LineAndCharacter => {
        const result = programResult(fileName);
        if (!result) return oldLS.toLineColumnOffset!(fileName, position);
        let lineStarts = sourceLineStarts.get(result);
        if (!lineStarts) {
          lineStarts = computeLineStarts(result.original);
          sourceLineStarts.set(result, lineStarts);
        }
        return lineAndCharacterOf(lineStarts, position);
      };
    }

    proxy.getTypeDefinitionAtPosition = (
      fileName: string,
      position: number
    ): readonly ts.DefinitionInfo[] | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        return undefined;
      }

      const definitions = oldLS.getTypeDefinitionAtPosition(fileName, transformedPosition);

      if (!definitions) return definitions;

      return definitions.flatMap((def) => {
        const targetMapper = programMapper(def.fileName);
        const mappedSpan = mapTextSpanToOriginal(def.textSpan, targetMapper);

        if (!mappedSpan) {
          log(`Type definition in macro-generated code of ${path.basename(def.fileName)}; dropped`);
          return [];
        }

        let mappedContextSpan = def.contextSpan;
        if (def.contextSpan) {
          mappedContextSpan = inSource.declarationSpan(def.fileName, def.contextSpan) ?? undefined;
        }

        return {
          ...def,
          textSpan: mappedSpan,
          contextSpan: mappedContextSpan,
        };
      });
    };

    proxy.getImplementationAtPosition = (
      fileName: string,
      position: number
    ): readonly ts.ImplementationLocation[] | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);
      if (transformedPosition === null) return undefined;

      const implementations = oldLS.getImplementationAtPosition(fileName, transformedPosition);
      if (!implementations) return implementations;

      return implementations.flatMap((impl) => {
        const targetMapper = programMapper(impl.fileName);
        const textSpan = mapTextSpanToOriginal(impl.textSpan, targetMapper);
        if (!textSpan) {
          log(`Implementation in macro-generated code of ${path.basename(impl.fileName)}; dropped`);
          return [];
        }
        const contextSpan = impl.contextSpan
          ? (inSource.declarationSpan(impl.fileName, impl.contextSpan) ?? undefined)
          : undefined;
        return [{ ...impl, textSpan, contextSpan }];
      });
    };

    proxy.getReferencesAtPosition = (
      fileName: string,
      position: number
    ): ts.ReferenceEntry[] | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        return undefined;
      }

      const references = oldLS.getReferencesAtPosition(fileName, transformedPosition);

      if (!references) return references;

      const mapped: ts.ReferenceEntry[] = [];
      for (const ref of references) {
        // A reference must be the user's own text: one in generated code
        // (attributed to the macro call by the source map) is dropped.
        const mappedSpan = inSource.nameSpan(ref.fileName, ref.textSpan);

        if (!mappedSpan) continue;

        const result: ts.ReferenceEntry = {
          ...ref,
          textSpan: mappedSpan,
        };

        if (ref.contextSpan) {
          result.contextSpan = inSource.declarationSpan(ref.fileName, ref.contextSpan) ?? undefined;
        }

        mapped.push(result);
      }

      return inSource.withoutRepeats(mapped);
    };

    proxy.findReferences = (
      fileName: string,
      position: number
    ): ts.ReferencedSymbol[] | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        return undefined;
      }

      const symbols = oldLS.findReferences(fileName, transformedPosition);

      if (!symbols) return symbols;

      return symbols.flatMap((symbol) => {
        const defMapper = programMapper(symbol.definition.fileName);
        const mappedDefSpan = mapTextSpanToOriginal(symbol.definition.textSpan, defMapper);

        const mappedReferences: ts.ReferencedSymbolEntry[] = [];
        for (const ref of symbol.references) {
          const mappedRefSpan = inSource.nameSpan(ref.fileName, ref.textSpan);

          if (!mappedRefSpan) continue;

          const mappedRef: ts.ReferencedSymbolEntry = {
            ...ref,
            textSpan: mappedRefSpan,
          };

          if (ref.contextSpan) {
            mappedRef.contextSpan =
              inSource.declarationSpan(ref.fileName, ref.contextSpan) ?? undefined;
          }

          mappedReferences.push(mappedRef);
        }

        // One that a macro generated is shown at the first reference to it.
        const definedAt = mappedDefSpan
          ? { fileName: symbol.definition.fileName, textSpan: mappedDefSpan }
          : mappedReferences[0];
        if (!definedAt) return [];
        const contextSpan =
          mappedDefSpan && symbol.definition.contextSpan
            ? inSource.declarationSpan(symbol.definition.fileName, symbol.definition.contextSpan)
            : null;

        return [
          {
            definition: {
              ...symbol.definition,
              fileName: definedAt.fileName,
              textSpan: definedAt.textSpan,
              contextSpan: contextSpan ?? undefined,
            },
            references: inSource.withoutRepeats(mappedReferences),
          },
        ];
      });
    };

    proxy.getSignatureHelpItems = (
      fileName: string,
      position: number,
      options: ts.SignatureHelpItemsOptions | undefined
    ): ts.SignatureHelpItems | undefined => {
      const mapper = getMapper(fileName);
      const transformedPosition = mapper.toTransformed(position);

      if (transformedPosition === null) {
        return undefined;
      }

      const result = oldLS.getSignatureHelpItems(fileName, transformedPosition, options);

      if (!result) return result;

      const mappedApplicableSpan = mapTextSpanToOriginal(
        result.applicableSpan,
        programMapper(fileName)
      );

      return {
        ...result,
        items: result.items.map((item) => ({
          ...inSource.documentation(item),
          parameters: item.parameters.map(inSource.documentation),
        })),
        applicableSpan: mappedApplicableSpan ?? { start: position, length: 0 },
      };
    };

    proxy.getRenameInfo = (
      fileName: string,
      position: number,
      options?: ts.RenameInfoOptions
    ): ts.RenameInfo => inSource.renameInfo(fileName, position, options);

    proxy.findRenameLocations = (
      fileName: string,
      position: number,
      findInStrings: boolean,
      findInComments: boolean,
      preferences?: boolean | ts.UserPreferences
    ): readonly ts.RenameLocation[] | undefined =>
      inSource.renameLocations(fileName, position, (service, file, at) =>
        service.findRenameLocations(
          file,
          at,
          findInStrings,
          findInComments,
          preferences as ts.UserPreferences
        )
      );

    proxy.getDocumentHighlights = (
      fileName: string,
      position: number,
      filesToSearch: string[]
    ): ts.DocumentHighlights[] | undefined => {
      const transformedPosition = inSource.toExpandedName(fileName, position);

      if (transformedPosition === null) {
        return undefined;
      }

      const highlights = oldLS.getDocumentHighlights(fileName, transformedPosition, filesToSearch);

      if (!highlights) return highlights;

      return highlights.map((docHighlight) => {
        const mappedSpans: ts.HighlightSpan[] = [];
        for (const span of docHighlight.highlightSpans) {
          const mappedTextSpan = inSource.nameSpan(docHighlight.fileName, span.textSpan);
          if (!mappedTextSpan) continue;

          const result: ts.HighlightSpan = {
            ...span,
            textSpan: mappedTextSpan,
          };

          if (span.contextSpan) {
            result.contextSpan =
              inSource.declarationSpan(docHighlight.fileName, span.contextSpan) ?? undefined;
          }

          mappedSpans.push(result);
        }

        return {
          fileName: docHighlight.fileName,
          highlightSpans: inSource.withoutRepeats(mappedSpans),
        };
      });
    };

    log("Language service proxy created with transform-first architecture");

    // ---------------------------------------------------------------------------
    // CRITICAL: Force the TS server to re-read files through our modified host
    // The tsserver may have cached file content before our plugin loaded.
    // We need to trigger a re-sync of all project files.
    // ---------------------------------------------------------------------------

    // Mark the project as needing a program update
    // This is a workaround for the fact that the TS server caches content
    // ---------------------------------------------------------------------------
    // Macro code actions via refactoring API (PEP-034 Wave 2B)
    // ---------------------------------------------------------------------------

    /**
     * Lazily load the macro manifest from typesugar.manifest.json.
     * Returns null if no manifest is found (macro code actions won't be offered).
     */
    let cachedManifest: MacroManifest | null | undefined;
    function getMacroManifest(): MacroManifest | null {
      if (cachedManifest !== undefined) return cachedManifest;

      try {
        const projectDir = info.project.getCurrentDirectory();
        const manifestPath = path.join(projectDir, "typesugar.manifest.json");
        if (fs.existsSync(manifestPath)) {
          const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
          cachedManifest = {
            expressionMacroNames: new Set(Object.keys(raw.macros?.expression ?? {})),
            taggedTemplateMacroNames: new Set(Object.keys(raw.macros?.taggedTemplate ?? {})),
            decoratorMacroNames: new Set(Object.keys(raw.macros?.decorator ?? {})),
          };
          log(
            `Loaded macro manifest: ${cachedManifest.expressionMacroNames.size} expression, ${cachedManifest.decoratorMacroNames.size} decorator macros`
          );
        } else {
          cachedManifest = null;
        }
      } catch {
        cachedManifest = null;
      }
      return cachedManifest;
    }

    const TYPESUGAR_REFACTOR_NAME = "typesugar-macro";

    /**
     * Macro actions that can actually be applied as an edit. "Expand …" and
     * "Add @derive(...)" have no edit a refactor can return (TS refactors
     * can't run an editor command), so offering them left a menu entry that
     * did nothing; macro expansion is the editor's "Expand Macro at Cursor"
     * command (the `_typesugar.expandMacro` request) instead.
     */
    function applicableMacroActions(
      fileName: string,
      positionOrRange: number | ts.TextRange
    ): ReturnType<typeof computeMacroCodeActions> {
      const manifest = getMacroManifest();
      if (!manifest) return [];
      const originalText = readOriginalFile(fileName);
      if (!originalText) return [];
      const start = typeof positionOrRange === "number" ? positionOrRange : positionOrRange.pos;
      const end = typeof positionOrRange === "number" ? positionOrRange : positionOrRange.end;
      return computeMacroCodeActions(originalText, fileName, manifest, start, end).filter(
        (ma) => ma.kind === "wrap-comptime" && ma.edit !== undefined
      );
    }

    /**
     * Original-source position/range → the transformed program's, or null if
     * unmappable. A range is mapped as a range (toTransformedRange), as for
     * code fixes: a selection's end is often on a position with no mapping of
     * its own (a block's closing brace, the end of the file, a comment), and
     * mapping both ends exactly offered no refactor there. The edits a
     * refactor returns are still checked against the user's text
     * (toSourceEdits).
     */
    function toTransformedPositionOrRange(
      fileName: string,
      positionOrRange: number | ts.TextRange
    ): number | ts.TextRange | null {
      if (typeof positionOrRange === "number") {
        return getMapper(fileName).toTransformed(positionOrRange);
      }
      const range = toTransformedRange(fileName, {
        start: positionOrRange.pos,
        length: positionOrRange.end - positionOrRange.pos,
      });
      return range ? { pos: range.start, end: range.start + range.length } : null;
    }

    proxy.getApplicableRefactors = (
      fileName: string,
      positionOrRange: number | ts.TextRange,
      preferences: ts.UserPreferences | undefined,
      triggerReason?: ts.RefactorTriggerReason,
      kind?: string,
      ...rest: []
    ): ts.ApplicableRefactorInfo[] => {
      const normalizedFileName = path.normalize(fileName);

      // TypeScript's own refactors run on the TRANSFORMED program, so the
      // position has to be mapped in (an unmapped original offset can land in
      // the middle of generated code and crash TS's refactor providers).
      let original: ts.ApplicableRefactorInfo[] = [];
      const transformed = toTransformedPositionOrRange(normalizedFileName, positionOrRange);
      if (transformed !== null) {
        try {
          original = inSource.refactors(
            fileName,
            oldLS.getApplicableRefactors(
              fileName,
              transformed,
              preferences,
              triggerReason,
              kind,
              ...rest
            )
          );
        } catch (error) {
          log(`getApplicableRefactors failed in ${path.basename(fileName)}: ${error}`);
        }
      }

      const macroActions = applicableMacroActions(normalizedFileName, positionOrRange);
      if (macroActions.length === 0) return original;

      const actions: ts.RefactorActionInfo[] = macroActions.map((ma, i) => ({
        name: `${TYPESUGAR_REFACTOR_NAME}-${i}`,
        description: ma.title,
        kind: "refactor.rewrite",
      }));

      return [
        ...original,
        {
          name: TYPESUGAR_REFACTOR_NAME,
          description: "typesugar",
          actions,
        },
      ];
    };

    proxy.getEditsForRefactor = (
      fileName: string,
      formatOptions: ts.FormatCodeSettings,
      positionOrRange: number | ts.TextRange,
      refactorName: string,
      actionName: string,
      preferences: ts.UserPreferences | undefined,
      ...rest: []
    ): ts.RefactorEditInfo | undefined => {
      const normalizedFileName = path.normalize(fileName);

      if (refactorName !== TYPESUGAR_REFACTOR_NAME) {
        const transformed = toTransformedPositionOrRange(normalizedFileName, positionOrRange);
        if (transformed === null) return undefined;
        const result = oldLS.getEditsForRefactor(
          fileName,
          formatOptions,
          transformed,
          refactorName,
          actionName,
          preferences,
          ...rest
        );
        if (!result) return result;
        // Map the edits back to original-source coordinates; a refactor that
        // would edit macro-generated text can't be applied to the user's file.
        const edits = toSourceEdits(result.edits, `Refactor ${refactorName}`);
        if (!edits) return undefined;
        const renameLocation =
          result.renameFilename !== undefined && result.renameLocation !== undefined
            ? (programMapper(result.renameFilename).toOriginal(result.renameLocation) ?? undefined)
            : result.renameLocation;
        return { ...result, edits, renameLocation };
      }

      const idx = parseInt(actionName.replace(`${TYPESUGAR_REFACTOR_NAME}-`, ""), 10);
      const action = applicableMacroActions(normalizedFileName, positionOrRange)[idx];
      if (!action?.edit) return undefined;

      return {
        edits: [
          {
            fileName: normalizedFileName,
            textChanges: [
              {
                span: { start: action.edit.start, length: action.edit.length },
                newText: action.edit.newText,
              },
            ],
          },
        ],
      };
    };

    // ---------------------------------------------------------------------------
    // Override: getCompletionEntryDetails (PEP-034 Wave 2C)
    // Map positions to transformed coordinates before resolving completion details.
    // ---------------------------------------------------------------------------

    proxy.getCompletionEntryDetails = (
      fileName: string,
      position: number,
      entryName: string,
      formatOptions: ts.FormatCodeOptions | ts.FormatCodeSettings | undefined,
      source: string | undefined,
      preferences: ts.UserPreferences | undefined,
      data: ts.CompletionEntryData | undefined
    ): ts.CompletionEntryDetails | undefined => {
      const mapper = getMapper(fileName);
      const transformedPosition = mapper.toTransformed(position);

      if (transformedPosition === null) {
        return undefined;
      }

      const details = oldLS.getCompletionEntryDetails(
        fileName,
        transformedPosition,
        entryName,
        formatOptions,
        source,
        preferences,
        data
      );
      if (!details) return undefined;
      // The edits that come with the entry, such as its import.
      const actions = inSource.isImported(fileName, entryName, data) ? [] : details.codeActions;
      const codeActions = actions?.flatMap((action) => {
        const changes = toSourceEdits(action.changes, `Completion ${entryName}`);
        return changes ? [{ ...action, changes }] : [];
      });
      return { ...inSource.documentation(details), codeActions };
    };

    // ---------------------------------------------------------------------------
    // Override: inlay hints — TypeScript's own hints mapped back to original
    // positions, plus a preview of each expression macro's expansion
    // (`fieldNames<User>()  = ["id", "name"]`). The editor decides whether to
    // ask at all (VS Code: only when some `typescript.inlayHints.*` is on).
    // ---------------------------------------------------------------------------

    if (typeof oldLS.provideInlayHints === "function") {
      proxy.provideInlayHints = (
        fileName: string,
        span: ts.TextSpan,
        preferences: ts.UserPreferences | undefined
      ): ts.InlayHint[] => {
        const normalizedFileName = path.normalize(fileName);
        const result = getTransformResult(normalizedFileName);
        if (!result?.changed) return oldLS.provideInlayHints(fileName, span, preferences);

        // TypeScript's own hints. The span is mapped as a range: an editor
        // asks for the whole file or the visible lines, whose ends are often
        // in a comment (no mapping of their own), and mapping only exact ends
        // dropped every hint.
        const hints: ts.InlayHint[] = [];
        const range = toTransformedRange(normalizedFileName, span);
        const spanEnd = span.start + span.length;
        if (range) {
          try {
            for (const hint of oldLS.provideInlayHints(fileName, range, preferences)) {
              // A hint must sit in the user's code: one in generated code
              // (e.g. after a @derive companion's name, attributed to the tag)
              // is dropped, and the range may reach a little past the span.
              const at = toSourceSpan(normalizedFileName, { start: hint.position, length: 0 });
              if (!at || at.start < span.start || at.start > spanEnd) continue;
              hints.push({
                ...hint,
                position: at.start,
                displayParts: hint.displayParts?.map((part) => mapDisplayPart(part)),
              });
            }
          } catch (error) {
            log(`provideInlayHints failed in ${path.basename(fileName)}: ${error}`);
          }
        }

        hints.push(...expansionHints(result, normalizedFileName, span));
        return hints.sort((a, b) => a.position - b.position);
      };
    }

    /** An interactive inlay hint part links to a declaration: map its span too. */
    function mapDisplayPart(part: ts.InlayHintDisplayPart): ts.InlayHintDisplayPart {
      if (!part.span || !part.file) return part;
      const span = mapTextSpanToOriginal(part.span, programMapper(part.file));
      if (span) return { ...part, span };
      const { span: _generated, file: _file, ...rest } = part;
      return rest;
    }

    /**
     * Where each call / tagged template in the source ends, by its start.
     * Expansion records carry the macro call's offsets; only show a hint
     * where the original text really has a call / tagged template there
     * (decorator and block macros would be noise as an inline hint). Parsed
     * once per transform: the editor asks for hints on every scroll.
     */
    function sourceCallEnds(result: EditorResult, fileName: string): Map<number, number> {
      const cached = sourceCallEndsCache.get(result);
      if (cached) return cached;
      const sf = tsModule.createSourceFile(
        fileName,
        result.original,
        tsModule.ScriptTarget.Latest,
        true,
        fileName.endsWith("x") ? tsModule.ScriptKind.TSX : tsModule.ScriptKind.TS
      );
      const callEnds = new Map<number, number>();
      const visit = (node: ts.Node): void => {
        if (tsModule.isCallExpression(node) || tsModule.isTaggedTemplateExpression(node)) {
          callEnds.set(node.getStart(sf), node.getEnd());
        }
        tsModule.forEachChild(node, visit);
      };
      visit(sf);
      sourceCallEndsCache.set(result, callEnds);
      return callEnds;
    }

    function expansionHints(
      result: EditorResult,
      fileName: string,
      span: ts.TextSpan
    ): ts.InlayHint[] {
      if (!result.expansions?.length) return [];
      const callEnds = sourceCallEnds(result, fileName);

      const spanEnd = span.start + span.length;
      const hints: ts.InlayHint[] = [];
      for (const exp of result.expansions) {
        const end = callEnds.get(exp.originalStart);
        if (end === undefined || end < span.start || end > spanEnd) continue;
        const flat = exp.expandedText.replace(/\s+/g, " ").trim();
        hints.push({
          text: `= ${flat.length <= 60 ? flat : flat.slice(0, 59) + "…"}`,
          position: end,
          kind: tsModule.InlayHintKind.Type,
          whitespaceBefore: true,
        });
      }
      return hints;
    }

    // ---------------------------------------------------------------------------
    // This project's instance: answers the custom tsserver requests and takes
    // editor configuration (see PluginInstance).
    // ---------------------------------------------------------------------------

    function findExpansionAt(fileName: string, position: number): ExpandMacroResponse | null {
      const expansions = getTransformResult(path.normalize(fileName))?.expansions;
      if (!expansions) return null;
      // The innermost expansion the cursor is in (a macro call inside a
      // labeled block, an extension call's macro argument): the records are
      // in no particular nesting order, so the first match can be the outer one.
      let inside: (typeof expansions)[number] | undefined;
      for (const exp of expansions) {
        if (position < exp.originalStart || position > exp.originalEnd) continue;
        if (
          !inside ||
          exp.originalEnd - exp.originalStart < inside.originalEnd - inside.originalStart
        ) {
          inside = exp;
        }
      }
      if (inside) return { macroName: inside.macroName, expandedText: inside.expandedText };
      let best: ExpandMacroResponse | null = null;
      let bestDist = Infinity;
      for (const exp of expansions) {
        const dist = Math.min(
          Math.abs(position - exp.originalStart),
          Math.abs(position - exp.originalEnd)
        );
        if (dist < bestDist) {
          bestDist = dist;
          best = { macroName: exp.macroName, expandedText: exp.expandedText };
        }
      }
      // Same tolerance the LSP's expandMacro used: a cursor just next to a call.
      return bestDist < 200 ? best : null;
    }

    const instance: PluginInstance = {
      hasFile(fileName: string): boolean {
        const toNormalizedPath = tsModule.server?.toNormalizedPath;
        if (typeof info.project.containsFile === "function" && toNormalizedPath) {
          return info.project.containsFile(toNormalizedPath(fileName));
        }
        const wanted = path.normalize(fileName);
        return info.project.getFileNames().some((f) => path.normalize(f) === wanted);
      },
      showTransformed(fileName: string): ShowTransformedResponse | null {
        const normalizedFileName = path.normalize(fileName);
        const result = getTransformResult(normalizedFileName);
        if (result) {
          const { original, emitted, changed } = result;
          return { original, transformed: emitted, changed };
        }
        const text = readOriginalFile(normalizedFileName);
        return text === undefined ? null : { original: text, transformed: text, changed: false };
      },
      expandMacroAt: findExpansionAt,
      applyEditorConfig(config: unknown): void {
        const next = (config as { comptimeInEditor?: unknown } | null)?.comptimeInEditor === true;
        if (next === editorComptimeOptIn) return;
        editorComptimeOptIn = next;
        log(`comptime evaluation in the editor ${next ? "enabled" : "disabled"} by the editor`);
        // Every cached expansion was made under the old setting.
        transformCache.clear();
        closeReadFileWatchers();
        rawMacroDiagnosticCache.clear();
        suggestionCache.clear();
        pipeline = null;
        const project = info.project as { markAsDirty?: () => void };
        project.markAsDirty?.();
      },
    };
    hostMarks[ACTIVE_INSTANCE] = instance;
    configTarget = instance;

    const session = (info as { session?: ProtocolSession }).session;
    const sessionInstances =
      session && typeof session.addProtocolHandler === "function"
        ? registerSessionHandlers(session, log)
        : undefined;
    sessionInstances?.add(instance);

    proxy.dispose = (): void => {
      sessionInstances?.delete(instance);
      if (hostMarks[ACTIVE_INSTANCE] === instance) delete hostMarks[ACTIVE_INSTANCE];
      closeReadFileWatchers();
      oldLS.dispose();
    };

    // before plugins have a chance to modify the host.
    try {
      const project = info.project as unknown as Record<string, unknown>;
      if (project && typeof project.markAsDirty === "function") {
        log("Marking project as dirty to force re-read of files");
        (project.markAsDirty as () => void)();
      }

      // Also try to update the project graph if available
      if (project && typeof project.updateGraph === "function") {
        log("Requesting project graph update");
        (project.updateGraph as () => void)();
      }
    } catch (error) {
      log(`Error forcing project refresh: ${error}`);
    }
    syncedTransforms = transforms;

    return proxy;
  }

  return {
    create,
    /** tsserver `configurePlugin` (VS Code: the extension's settings). */
    onConfigurationChanged(config: unknown): void {
      configTarget?.applyEditorConfig(config);
    },
  };
}

export default init;
