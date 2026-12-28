/**
 * VirtualCompilerHost - A ts.CompilerHost that serves preprocessed content
 *
 * This enables TypeScript to build a Program from valid TypeScript even when
 * the original source uses HKT type-parameter syntax (`F<A>` for a type
 * parameter `F`), which is rewritten to `Kind<F, A>` before the type checker
 * sees it.
 *
 * Key responsibilities:
 * 1. Rewrite HKT type references in .ts/.tsx files (serve valid TypeScript to
 *    the type checker)
 * 2. Share the parsed `.d.ts` files between every host in the process
 */

import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import { importModeOf, settledFileStamp, type RawSourceMap } from "@typesugar/core";
import { copyCompilerOptions, type WrittenFile } from "@typesugar/transformer-core";
import { hasHKTPatterns, isHKTSource, rewriteHKTTypeReferences } from "./hkt-rewriter.js";
import { createProjectHost } from "./project-typescript.js";

/**
 * Cached preprocessed file content
 */
export interface PreprocessedFile {
  /** The preprocessed code (valid TypeScript) */
  code: string;
  /** Source map from preprocessing */
  map: RawSourceMap | null;
  /** Original source content */
  original: string;
  /** Hash of original content for cache invalidation */
  hash: string;
}

/**
 * Options for creating a VirtualCompilerHost
 */
export interface VirtualCompilerHostOptions {
  /** The compiler options of the programs built with this host */
  compilerOptions: ts.CompilerOptions;
  /** Base compiler host to delegate to (created if not provided) */
  baseHost?: ts.CompilerHost;
  /** Custom file reader (defaults to ts.sys.readFile) */
  readFile?: (fileName: string) => string | undefined;
  /** File existence checker (defaults to ts.sys.fileExists) */
  fileExists?: (fileName: string) => boolean;
}

/**
 * Simple hash function for cache invalidation
 */
function hashContent(content: string): string {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return hash.toString(36);
}

/** The extension a name may have, and that of the file TypeScript looks for first. */
const SOURCE_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ...["", ".js", ".ts", ".d.ts"].map((ext) => [ext, ".ts"] as const),
  ...[".jsx", ".tsx"].map((ext) => [ext, ".tsx"] as const),
  ...[".mjs", ".mts", ".d.mts"].map((ext) => [ext, ".mts"] as const),
  ...[".cjs", ".cts", ".d.cts"].map((ext) => [ext, ".cts"] as const),
]);

/**
 * The file a relative import of `target` leads to whenever it exists: the first
 * that TypeScript tries. Undefined where the name alone doesn't say.
 */
export function firstCandidate(target: string, options: ts.CompilerOptions): string | undefined {
  if (options.moduleSuffixes?.length || /[\\/]$/.test(target)) return undefined;
  const extension = /(?:\.d)?\.[^.\\/]*$/.exec(target)?.[0] ?? "";
  const source = SOURCE_EXTENSIONS.get(extension);
  return source && target.slice(0, target.length - extension.length) + source;
}

/**
 * Parsed `.d.ts` files, shared by every host in the process, as TypeScript's
 * own `DocumentRegistry` shares them between language services. TypeScript's
 * library and `@types` are most of what a small program parses and binds, and
 * a new pipeline would otherwise do it all again.
 *
 * The least recently used go when the texts together pass `maxChars`; a
 * program keeps the files it already has.
 */
export class SharedDeclarationFiles {
  private readonly files = new Map<string, { text: string; sf: ts.SourceFile }>();
  private chars = 0;

  constructor(private readonly maxChars: number) {}

  /** The total length of the texts held. */
  get size(): number {
    return this.chars;
  }

  /** The file parsed under `key` if its text is still `text`, else `parse()`. */
  get(key: string, text: string, parse: () => ts.SourceFile): ts.SourceFile {
    const hit = this.files.get(key);
    if (hit) this.files.delete(key);
    if (hit?.text === text) {
      this.files.set(key, hit); // now the most recently used
      return hit.sf;
    }
    if (hit) this.chars -= hit.text.length;
    const sf = parse();
    this.files.set(key, { text, sf });
    this.chars += text.length;
    for (const [oldest, { text: old }] of this.files) {
      if (this.chars <= this.maxChars) break;
      this.files.delete(oldest);
      this.chars -= old.length;
    }
    return sf;
  }
}

/**
 * The files worth sharing, and safe to share: nothing expands them, and they
 * declare no instance or typeclass. For files that may, typesugar keeps facts
 * by node or SourceFile (a warning already given, the package's name), which
 * one program must not leave behind for the next.
 */
const SHARED_FILES =
  /[\\/]node_modules[\\/](?:typescript[\\/]lib|@typescript[\\/][^\\/]+[\\/]lib|@types)[\\/](?!.*[\\/]node_modules[\\/]).*\.d\.(?:[^./\\]+\.)?[cm]?ts$/;

/**
 * Room for two programs with the DOM library and `@types/node`, about 5 million
 * characters each. A character costs up to 70 bytes of heap once checked.
 */
const sharedDeclarationFiles = new SharedDeclarationFiles(12_000_000);

/**
 * The compiler options a SourceFile's parsing and binding depend on, as a
 * string. TypeScript's own list is internal: without it, every option counts,
 * which shares less but is never wrong.
 */
function sourceFileOptionsKey(options: ts.CompilerOptions): string {
  const affecting = (
    ts as unknown as { sourceFileAffectingCompilerOptions?: readonly { name: string }[] }
  ).sourceFileAffectingCompilerOptions;
  const names = affecting
    ? affecting.map((option) => option.name)
    : Object.keys(options).filter((name) => name !== "configFile");
  return JSON.stringify(names.sort().map((name) => [name, options[name]]));
}

/**
 * `ts.createSourceFile`, except that a library or `@types` file already parsed
 * from the same text under equivalent options is returned again.
 * `compilerOptions` are those of the program the file is for.
 */
export function createSharedSourceFile(
  fileName: string,
  text: string,
  languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
  compilerOptions: ts.CompilerOptions
): ts.SourceFile {
  const parse = () => ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
  // A relative name means another file once the working directory changes.
  if (!SHARED_FILES.test(fileName) || !path.isAbsolute(fileName)) return parse();
  const { languageVersion, impliedNodeFormat, jsDocParsingMode } =
    typeof languageVersionOrOptions === "number"
      ? { languageVersion: languageVersionOrOptions }
      : languageVersionOrOptions;
  const key = JSON.stringify([
    fileName,
    languageVersion,
    impliedNodeFormat,
    jsDocParsingMode,
    sourceFileOptionsKey(compilerOptions),
  ]);
  return sharedDeclarationFiles.get(key, text, parse);
}

/**
 * `ts.resolveModuleName`, except that an import it doesn't resolve is looked up
 * as a bundler would. Under node16 and nodenext `./user`, or an alias from
 * `paths` without an extension, is an error in an ES module, but a bundler
 * builds it, and a macro that reads a type imported that way would otherwise
 * see nothing and say nothing.
 */
function resolveModule(
  name: string,
  containingFile: string,
  options: ts.CompilerOptions,
  host: ts.ModuleResolutionHost,
  redirectedReference: ts.ResolvedProjectReference | undefined,
  mode: ts.ResolutionMode
): ts.ResolvedModuleWithFailedLookupLocations {
  const resolve = (opts: ts.CompilerOptions) =>
    ts.resolveModuleName(name, containingFile, opts, host, undefined, redirectedReference, mode);
  const result = resolve(options);
  if (result.resolvedModule || options.moduleResolution === ts.ModuleResolutionKind.Bundler) {
    return result;
  }
  const asBundler = resolve(
    copyCompilerOptions(options, { moduleResolution: ts.ModuleResolutionKind.Bundler })
  );
  if (asBundler.resolvedModule) return asBundler;
  const missing = [...missingAfter(result), ...missingAfter(asBundler)];
  return { ...result, failedLookupLocations: missing } as typeof result;
}

/** The files that a resolution looked for and that aren't there. Not in TypeScript's own types. */
const missingAfter = (looked: ts.ResolvedModuleWithFailedLookupLocations): readonly string[] =>
  (looked as { failedLookupLocations?: readonly string[] }).failedLookupLocations ?? [];

/** Where an import leads. */
interface LookedUp {
  readonly module: ts.ResolvedModule | undefined;
  /**
   * What would take the place of `module`, or its place if there is none. A folder stands for all
   * the files that would be in it.
   */
  readonly missing: readonly string[];
}

/** An import that leads nowhere, as long as what was searched and read for it is unchanged. */
interface Nowhere extends LookedUp {
  /** The {@link settledFileStamp} of each folder searched and each file read, such as a `package.json`. */
  readonly stamps: ReadonlyMap<string, string | undefined>;
}

/** What the link at `file` names, whether that is there or not; undefined if it is no link. */
function linkTarget(file: string): string | undefined {
  try {
    return path.resolve(fs.realpathSync(path.dirname(file)), fs.readlinkSync(file));
  } catch {
    return undefined;
  }
}

/**
 * For each of `files`, none of which is there: the file, or the topmost folder above it that isn't
 * there either. Where that is a link, also what it names, found in the same way.
 */
function firstMissing(files: readonly string[]): string[] {
  const known = new Map<string, boolean>();
  const isThere = (folder: string): boolean => {
    let is = known.get(folder);
    if (is === undefined) known.set(folder, (is = ts.sys.directoryExists(folder)));
    return is;
  };
  const missing = new Set<string>();
  const add = (file: string): void => {
    const folder = path.dirname(file);
    if (!isThere(folder) && folder !== path.dirname(folder)) return add(folder);
    if (missing.has(file)) return;
    missing.add(file);
    const target = linkTarget(file);
    if (target !== undefined) add(target);
  };
  files.forEach(add);
  return [...missing];
}

/** An `import` and a `require` of one name in one file may lead to different ones. */
export const importKey = (specifier: string, mode: ts.ResolutionMode): string =>
  `${mode ?? ""} ${specifier}`;

/** A key for where the name of a package leads: the same for any file of a folder. */
export const packagePlace = (file: string, name: string, mode: ts.ResolutionMode): string =>
  `${path.dirname(file)}\0${importKey(name, mode)}`;

/**
 * A CompilerHost wrapper that serves preprocessed content to TypeScript.
 *
 * This is the key abstraction that enables type-aware transformation:
 * 1. When TypeScript requests a source file, we preprocess it first
 * 2. TypeScript sees valid TypeScript (no custom syntax)
 * 3. The ts.Program and TypeChecker work correctly
 * 4. We cache preprocessing results for performance
 */
export class VirtualCompilerHost implements ts.CompilerHost {
  private preprocessedFiles = new Map<string, PreprocessedFile>();
  /**
   * Full-text overrides served INSTEAD of the (HKT-preprocessed) file, set
   * by the pipeline when a later text rewrite (expression-position
   * comprehensions) must also be what the type checker sees -- otherwise
   * macros would inspect a detached SourceFile with no type information.
   */
  private contentOverrides = new Map<string, { code: string; of?: string }>();

  /**
   * Serve `code` for `fileName` (or stop, with `undefined`). With `of`, the
   * text it was made from: only while the (HKT-preprocessed) file has that text.
   */
  setContentOverride(fileName: string, code: string | undefined, of?: string): void {
    if (code === undefined) this.contentOverrides.delete(fileName);
    else this.contentOverrides.set(fileName, { code, of });
  }

  /**
   * The texts with calls of extensions written as calls of functions (function-calls.ts),
   * made from what is served without them, and only served while that is so.
   */
  private callTexts: ReadonlyMap<string, WrittenFile> = new Map();

  setCallTexts(texts: ReadonlyMap<string, WrittenFile>): void {
    this.callTexts = texts;
  }

  getCallText(fileName: string): WrittenFile | undefined {
    const text = this.callTexts.get(fileName);
    return text && text.original === this.textBeforeCalls(fileName) ? text : undefined;
  }

  private textBeforeCalls(fileName: string): string | undefined {
    return this.getContentOverride(fileName) ?? this.textBeforeOverride(fileName);
  }

  /** The override served for `fileName` now. */
  getContentOverride(fileName: string): string | undefined {
    const override = this.contentOverrides.get(fileName);
    if (override?.of === undefined || override.of === this.textBeforeOverride(fileName)) {
      return override?.code;
    }
    return undefined;
  }

  private textBeforeOverride(fileName: string): string | undefined {
    return this.getPreprocessedFile(fileName)?.code ?? this.customReadFile(fileName);
  }
  private baseHost: ts.CompilerHost;
  private customReadFile: (fileName: string) => string | undefined;
  private customFileExists: (fileName: string) => boolean;

  constructor(private options: VirtualCompilerHostOptions) {
    this.baseHost = options.baseHost ?? createProjectHost(options.compilerOptions);
    this.customReadFile = options.readFile ?? ts.sys.readFile;
    this.customFileExists = options.fileExists ?? ts.sys.fileExists;
  }

  /**
   * Get a preprocessed file from cache or preprocess it on demand
   */
  getPreprocessedFile(fileName: string): PreprocessedFile | undefined {
    // Check cache first
    const cached = this.preprocessedFiles.get(fileName);
    if (cached) {
      // Validate cache by checking if content changed
      const currentContent = this.customReadFile(fileName);
      if (currentContent && hashContent(currentContent) === cached.hash) {
        return cached;
      }
      // Cache invalid, remove it
      this.preprocessedFiles.delete(fileName);
    }

    // Read and preprocess
    const content = this.customReadFile(fileName);
    if (!content) return undefined;

    // HKT rewrite only (F<A> → Kind<F, A>)
    const isSource = isHKTSource(fileName) && !/\.d\.[cm]?ts$/.test(fileName);
    if (isSource && hasHKTPatterns(content)) {
      const result = rewriteHKTTypeReferences(content, fileName);

      if (result.changed) {
        const preprocessed: PreprocessedFile = {
          code: result.code,
          map: result.map,
          original: content,
          hash: hashContent(content),
        };
        this.preprocessedFiles.set(fileName, preprocessed);
        return preprocessed;
      }
    }

    return undefined;
  }

  // ---------------------------------------------------------------------------
  // ts.CompilerHost implementation
  // ---------------------------------------------------------------------------

  getSourceFile(
    fileName: string,
    languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
    onError?: (message: string) => void,
    shouldCreateNewSourceFile?: boolean
  ): ts.SourceFile | undefined {
    const text = this.readFile(fileName);

    if (text !== undefined) {
      return this.cachedSourceFile(
        fileName,
        text,
        languageVersionOrOptions,
        shouldCreateNewSourceFile
      );
    }

    // Fall back to base host for real filesystem files
    return this.baseHost.getSourceFile(
      fileName,
      languageVersionOrOptions,
      onError,
      shouldCreateNewSourceFile
    );
  }

  /**
   * SourceFiles are reused while their text is unchanged. ts.createProgram's
   * `oldProgram` structural reuse only kicks in when the host hands back the
   * SAME SourceFile object for an unchanged file; creating a fresh one every
   * time re-parses (and re-binds) the whole project -- lib.d.ts included --
   * on every Program rebuild (which now happens on each invalidate()).
   */
  private sourceFileCache = new Map<string, { text: string; sf: ts.SourceFile }>();

  private cachedSourceFile(
    fileName: string,
    text: string,
    languageVersionOrOptions: ts.ScriptTarget | ts.CreateSourceFileOptions,
    shouldCreateNewSourceFile?: boolean
  ): ts.SourceFile {
    // The options object, not just its languageVersion: it carries the file's
    // module format (impliedNodeFormat), which decides how the file's imports
    // resolve under node16/nodenext. Dropping it made every overridden or
    // preprocessed file resolve its package imports in CommonJS mode.
    const options =
      typeof languageVersionOrOptions === "number"
        ? { languageVersion: languageVersionOrOptions }
        : languageVersionOrOptions;
    // A build has both, one after the other.
    const isWithCalls = this.callTexts.get(fileName)?.source === text;
    const format = `${options.languageVersion}:${options.impliedNodeFormat ?? ""}`;
    const key = `${format}:${isWithCalls ? "calls:" : ""}${fileName}`;
    const hit = this.sourceFileCache.get(key);
    if (hit && hit.text === text && !shouldCreateNewSourceFile) return hit.sf;
    const sf = shouldCreateNewSourceFile
      ? ts.createSourceFile(fileName, text, languageVersionOrOptions, true)
      : createSharedSourceFile(
          fileName,
          text,
          languageVersionOrOptions,
          this.options.compilerOptions
        );
    this.sourceFileCache.set(key, { text, sf });
    return sf;
  }

  getDefaultLibFileName(options: ts.CompilerOptions): string {
    return this.baseHost.getDefaultLibFileName(options);
  }

  getCurrentDirectory(): string {
    return this.baseHost.getCurrentDirectory();
  }

  getCanonicalFileName(fileName: string): string {
    return this.baseHost.getCanonicalFileName(fileName);
  }

  useCaseSensitiveFileNames(): boolean {
    return this.baseHost.useCaseSensitiveFileNames();
  }

  getNewLine(): string {
    return this.baseHost.getNewLine();
  }

  fileExists(fileName: string): boolean {
    return this.customFileExists(fileName);
  }

  /**
   * The text that TypeScript is given: override > HKT-preprocessed > custom reader content,
   * with the calls of extensions that are written in it.
   */
  readFile(fileName: string): string | undefined {
    return this.getCallText(fileName)?.source ?? this.textBeforeCalls(fileName);
  }

  // Optional methods delegated to base host
  getDirectories?(path: string): string[] {
    return this.baseHost.getDirectories?.(path) ?? [];
  }

  realpath?(path: string): string {
    return this.baseHost.realpath?.(path) ?? path;
  }

  trace?(s: string): void {
    this.baseHost.trace?.(s);
  }

  directoryExists?(directoryName: string): boolean {
    return this.baseHost.directoryExists?.(directoryName) ?? true;
  }

  getEnvironmentVariable?(name: string): string | undefined {
    return this.baseHost.getEnvironmentVariable?.(name);
  }

  // ---------------------------------------------------------------------------
  // Module resolution
  // ---------------------------------------------------------------------------

  /**
   * What TypeScript's resolver may ask. A caller with its own `fileExists` can
   * serve files in directories the disk doesn't have, so the resolver isn't
   * told that a directory is missing.
   */
  private resolutionHost(): ts.ModuleResolutionHost {
    return {
      fileExists: (f) => this.fileExists(f),
      readFile: (f) => this.readFile(f),
      directoryExists: this.options.fileExists
        ? undefined
        : (d) => this.directoryExists?.(d) ?? true,
      getCurrentDirectory: () => this.getCurrentDirectory(),
      getDirectories: (d) => this.getDirectories?.(d) ?? [],
      realpath: (f) => this.realpath?.(f) ?? f,
    };
  }

  /**
   * How a program resolves its imports: TypeScript's own resolution, with each
   * import's own module format (it decides a package's `exports` condition).
   */
  resolveModuleNameLiterals(
    moduleLiterals: readonly ts.StringLiteralLike[],
    containingFile: string,
    redirectedReference: ts.ResolvedProjectReference | undefined,
    options: ts.CompilerOptions,
    containingSourceFile: ts.SourceFile
  ): readonly ts.ResolvedModuleWithFailedLookupLocations[] {
    const host = this.resolutionHost();
    const file = path.normalize(containingFile);
    return moduleLiterals.map((literal) => {
      const mode = ts.getModeForUsageLocation(containingSourceFile, literal, options);
      const resolved = resolveModule(
        literal.text,
        containingFile,
        options,
        host,
        redirectedReference,
        mode
      );
      // Others ask too, for a file of a Program that is already made.
      if (this.isBuilding) {
        let given = this.given.get(file);
        if (!given) this.given.set(file, (given = new Map()));
        given.set(importKey(literal.text, mode), resolved.resolvedModule);
      }
      return resolved;
    });
  }

  private isBuilding = false;

  /** `ts.createProgram`, with what it is told about imports kept for {@link resolutionGiven}. */
  createProgram(fileNames: readonly string[], oldProgram?: ts.Program): ts.Program {
    this.isBuilding = true;
    try {
      return ts.createProgram(fileNames, this.options.compilerOptions, this, oldProgram);
    } finally {
      this.isBuilding = false;
    }
  }

  /**
   * What a Program was last told each import leads to, by file and
   * {@link importKey}. One made from an older Program doesn't ask again about a
   * file whose text is the same, so this is also what the current Program holds.
   */
  private given = new Map<string, Map<string, ts.ResolvedModule | undefined>>();

  /** Where `specifier` in `file` leads in the Program, or undefined if it never asked. */
  resolutionGiven(
    file: string,
    specifier: string,
    mode: ts.ResolutionMode
  ): { readonly module: ts.ResolvedModule | undefined } | undefined {
    const given = this.given.get(file);
    const key = importKey(specifier, mode);
    return given?.has(key) ? { module: given.get(key) } : undefined;
  }

  /** Where `specifier` in `file` leads now: for the caller to know, not for a Program to hold. */
  resolveNow(
    file: string,
    specifier: string,
    mode: ts.ResolutionMode
  ): ts.ResolvedModule | undefined {
    return this.lookUp(file, specifier, mode).module;
  }

  /**
   * As {@link resolveNow}, for a caller that only a file outside `node_modules` matters to. To look in
   * those folders is most of the work for a name that isn't there, so they are left out where a host's
   * own `fileExists` keeps such an answer from being kept ({@link nowhere}).
   */
  resolveOutsidePackages(
    file: string,
    specifier: string,
    mode: ts.ResolutionMode
  ): ts.ResolvedModule | undefined {
    if (!this.options.fileExists) return this.resolveNow(file, specifier, mode);
    const host = this.resolutionHost();
    const directoryExists = (folder: string): boolean =>
      path.basename(folder) !== "node_modules" && (host.directoryExists?.(folder) ?? true);
    return resolveModule(
      specifier,
      file,
      this.options.compilerOptions,
      { ...host, directoryExists },
      undefined,
      mode
    ).resolvedModule;
  }

  /** What would take the place of what an import leads to, or its place if it leads nowhere. */
  placesBefore(file: string, specifier: string, mode: ts.ResolutionMode): readonly string[] {
    return this.lookUp(file, specifier, mode).missing;
  }

  /**
   * The imports that led nowhere when last looked up. Every file's result rests on those of the
   * installed packages, and to look one up takes a quarter of a millisecond.
   */
  private readonly nowhere = new Map<string, Nowhere>();

  private lookUp(file: string, specifier: string, mode: ts.ResolutionMode): LookedUp {
    const place = packagePlace(file, specifier, mode);
    const known = this.nowhere.get(place);
    if (known && this.isStillNowhere(known)) return known;
    this.nowhere.delete(place);

    const { compilerOptions, fileExists } = this.options;
    const stamps = new Map<string, string | undefined>();
    const host = this.resolutionHost();
    const readFile = (name: string): string | undefined => {
      stamps.set(name, settledFileStamp(name));
      return host.readFile(name);
    };
    const looked = resolveModule(
      specifier,
      file,
      compilerOptions,
      { ...host, readFile },
      undefined,
      mode
    );
    const module = looked.resolvedModule;
    // A host's own `fileExists` can know files that no folder on disk shows, such as an editor's.
    if (module || fileExists) return { module, missing: missingAfter(looked) };
    const missing = firstMissing(missingAfter(looked));
    // After the search. A folder that has changed since it began has no stamp yet, so nothing is lost.
    for (const folder of new Set(missing.map((name) => path.dirname(name)))) {
      stamps.set(folder, settledFileStamp(folder));
    }
    const nowhere = { module, missing, stamps };
    this.nowhere.set(place, nowhere);
    return nowhere;
  }

  private isStillNowhere({ stamps }: Nowhere): boolean {
    return [...stamps].every(
      ([name, stamp]) => stamp !== undefined && settledFileStamp(name) === stamp
    );
  }

  /** The files of the packages that a program has without an import of them (`types`, `typeRoots`). */
  typesForAll(folder: string): string[] {
    const { compilerOptions } = this.options;
    const host = this.resolutionHost();
    const from = path.join(folder, "__inferred type names__.ts");
    return ts.getAutomaticTypeDirectiveNames(compilerOptions, host).flatMap((name) => {
      const { resolvedTypeReferenceDirective: found } = ts.resolveTypeReferenceDirective(
        name,
        from,
        compilerOptions,
        host
      );
      return found?.resolvedFileName ?? [];
    });
  }

  /**
   * Resolve module names from outside a program build, in the module format of
   * `containingSourceFile`.
   */
  resolveModuleNames(
    moduleNames: string[],
    containingFile: string,
    _reusedNames: string[] | undefined,
    redirectedReference: ts.ResolvedProjectReference | undefined,
    options: ts.CompilerOptions,
    containingSourceFile?: ts.SourceFile
  ): (ts.ResolvedModule | undefined)[] {
    const host = this.resolutionHost();
    return moduleNames.map(
      (moduleName) =>
        resolveModule(
          moduleName,
          containingFile,
          options,
          host,
          redirectedReference,
          containingSourceFile && importModeOf(containingSourceFile, options)
        ).resolvedModule
    );
  }

  writeFile(
    fileName: string,
    data: string,
    writeByteOrderMark: boolean,
    onError?: (message: string) => void,
    sourceFiles?: readonly ts.SourceFile[]
  ): void {
    this.baseHost.writeFile(fileName, data, writeByteOrderMark, onError, sourceFiles);
  }

  // ---------------------------------------------------------------------------
  // Cache management
  // ---------------------------------------------------------------------------

  /**
   * Invalidate cache for a specific file
   */
  invalidate(fileName: string): void {
    this.preprocessedFiles.delete(fileName);
    this.contentOverrides.delete(fileName);
  }

  /**
   * Invalidate all cached files
   */
  invalidateAll(): void {
    this.preprocessedFiles.clear();
    this.contentOverrides.clear();
    this.callTexts = new Map();
  }

  /**
   * Get all currently cached file names
   */
  getCachedFileNames(): string[] {
    return Array.from(this.preprocessedFiles.keys());
  }

  /**
   * Check if a file has been preprocessed
   */
  hasPreprocessed(fileName: string): boolean {
    return this.preprocessedFiles.has(fileName);
  }

  /**
   * Get the original content for a preprocessed file
   */
  getOriginalContent(fileName: string): string | undefined {
    return this.preprocessedFiles.get(fileName)?.original;
  }

  /**
   * Get the source map for a preprocessed file
   */
  getSourceMap(fileName: string): RawSourceMap | null | undefined {
    return this.preprocessedFiles.get(fileName)?.map;
  }
}
