/**
 * Declaration (`.d.ts`) emit from the EXPANDED program (Turf case study, F5/F20).
 *
 * TypeScript computes declarations with the type checker, from the program it
 * was given. A `before` transformer (what `typesugar build` and ts-patch use)
 * only rewrites the JavaScript emit, so the declarations still came from the
 * unexpanded source: an exported `function area(s: Shape) { return match(s)
 * ... }` was declared `area(s: Shape): any`, and a pattern-bound name made the
 * checker fail. tsup's own `dts` step type-checks the unexpanded source too.
 *
 * Here every file is expanded first and the expanded text is served, as a
 * program of its own, to TypeScript's declaration emitter. The JS program is
 * built with declarations switched off, so it reports no declaration errors
 * about types that only exist before expansion.
 *
 * The expanded text is printed and re-parsed as whole files (as `--strict`
 * does): this is a second Program over generated source, not macro codegen.
 */

import * as ts from "typescript";
import * as path from "path";
import {
  config,
  filterDiagnostics,
  getDiagnosticSuppressionRules,
  withoutUsedDirectives,
  withKeptForms,
  isProjectSource,
} from "@typesugar/core";
import { registerAllDiagnosticSuppressionRules } from "@typesugar/macros";
import { isJSDocTagAtLineStart, TS9013, type RawSourceMap } from "@typesugar/core";
import { generateASTSourceMap, macroTransformerFactory } from "./pipeline.js";
import { hasHKTPatterns, isHKTSource, rewriteHKTTypeReferences } from "./hkt-rewriter.js";
import { annotateInlinedCallTypes } from "./declaration-annotations.js";
import { labelExpressionHints } from "./label-expression-gate.js";
import { commonDirectory } from "./macro-loader.js";
import { keepParsedFiles, rewriteProgramTexts } from "./program-texts.js";
import { createProjectHost, inProject } from "./project-typescript.js";
import { parseTsConfig, tsConfigErrorText } from "./tsconfig-utils.js";
import { WrittenTexts } from "./written-texts.js";
import {
  ensureTypeRewriteProviders,
  type ExpandedCheckFile,
  type OriginSpan,
} from "@typesugar/transformer-core";

/** Does the parsed config ask for declarations at all? */
export function wantsDeclarations(options: ts.CompilerOptions): boolean {
  return options.declaration === true || options.composite === true;
}

/**
 * Options for the program the macros run against when declarations come from
 * the expanded program instead: declaration emit (and the options that require
 * it) switched off, so the checker reports nothing about the unexpanded types.
 */
export function withoutDeclarations(
  options: ts.CompilerOptions,
  configDir: string
): ts.CompilerOptions {
  const out: ts.CompilerOptions = {
    ...options,
    declaration: false,
    declarationMap: false,
    emitDeclarationOnly: false,
    isolatedDeclarations: false,
    composite: false,
  };
  // `composite` defaults rootDir to the tsconfig's directory; keep that layout.
  if (options.composite && out.rootDir === undefined) out.rootDir = configDir;
  // Options that are errors without `declaration` (TS5069), and the
  // composite/incremental bookkeeping, belong to the real build only.
  delete out.declarationDir;
  delete out.stripInternal;
  delete out.tsBuildInfoFile;
  out.incremental = false;
  return out;
}

/**
 * A compiler host that serves `expanded` (absolute path → expanded source)
 * and delegates everything else to `base`.
 */
export function createExpandedHost(
  base: ts.CompilerHost,
  expanded: ReadonlyMap<string, { readonly text: string }>
): ts.CompilerHost {
  const lookup = (fileName: string) => expanded.get(path.resolve(fileName))?.text;
  return {
    ...base,
    fileExists: (f) => lookup(f) !== undefined || base.fileExists(f),
    readFile: (f) => lookup(f) ?? base.readFile(f),
    getSourceFile: (fileName, languageVersionOrOptions, onError, shouldCreate) => {
      const text = lookup(fileName);
      if (text !== undefined) {
        return ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
      }
      return base.getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreate);
    },
  };
}

/**
 * A `before` transformer that records the checked text of every file the
 * macro transformer changed: the expansion as printed, with what it erased as
 * it was written (core's erased-expression.ts). The type check and the
 * declarations are made from it. Put it AFTER the macro transformer; the
 * tree goes on to the emit as it is, so the JavaScript has it erased.
 *
 * Each file's source map back to the program's text (`generateASTSourceMap`,
 * from the transformed tree's source map ranges) and macro output spans are
 * made on demand, in one walk: most are never needed.
 */
export function captureExpandedSource(
  program: ts.Program,
  expanded: Map<string, ExpandedCheckFile>
): ts.TransformerFactory<ts.SourceFile> {
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  return () => (sourceFile) => {
    const original = program.getSourceFile(sourceFile.fileName);
    if (sourceFile === original) return sourceFile;
    // The source's types of declarations with an inlined call are written as
    // annotations on the printed copy (declaration-annotations.ts).
    const annotated = original
      ? annotateInlinedCallTypes(program, original, sourceFile)
      : sourceFile;
    const kept = withKeptForms(annotated);
    const printed = kept?.file ?? annotated;
    const text = printer.printFile(printed);
    let made: { map: RawSourceMap | null; origins: OriginSpan[] } | undefined;
    const make = () => {
      if (made) return made;
      const origins: OriginSpan[] = [];
      const map = original
        ? generateASTSourceMap(original.text, printed, text, original.fileName, { origins })
        : null;
      return (made = { map, origins });
    };
    expanded.set(path.resolve(sourceFile.fileName), {
      text,
      map: () => make().map,
      origins: () => make().origins,
      erasedReads: kept?.erasedReads,
    });
    return sourceFile;
  };
}

/**
 * Expand every source file of `program` (or those that `include` accepts)
 * without emitting JavaScript, and return the checked text of the files the
 * macros changed (none when `print` is false: the expansion then runs only for
 * its diagnostics). Run it only after the program's own diagnostics are
 * collected: the transform attaches synthetic nodes to the program's trees
 * (see cli.ts `check`). `after` runs on each expanded tree, after the macro
 * transformer.
 */
export function expandProgramSources(
  program: ts.Program,
  transformerFactory: ts.TransformerFactory<ts.SourceFile>,
  options: {
    print?: boolean;
    include?: (file: ts.SourceFile) => boolean;
    after?: readonly ts.TransformerFactory<ts.SourceFile>[];
  } = {}
): Map<string, ExpandedCheckFile> {
  const expanded = new Map<string, ExpandedCheckFile>();
  const transformers = [transformerFactory, ...(options.after ?? [])];
  if (options.print !== false) transformers.push(captureExpandedSource(program, expanded));
  for (const sourceFile of program.getSourceFiles()) {
    if (!isProjectSource(program, sourceFile) || options.include?.(sourceFile) === false) continue;
    ts.transform(sourceFile, transformers, program.getCompilerOptions()).dispose();
  }
  return expanded;
}

/**
 * Emit `.d.ts` files from the expanded program: `rootNames` and `host` as the
 * JS program used them, `options` the project's own options (with its
 * declaration settings), `expanded` from {@link captureExpandedSource} or
 * {@link expandProgramSources}. Diagnostics in the result refer to the
 * expanded files (their positions are in the printed text).
 *
 * Leaves the `.tsbuildinfo` of an `incremental` project to `tsc`: TypeScript
 * would replace it with one that says nothing about the files.
 */
export function emitExpandedDeclarations(params: {
  rootNames: readonly string[];
  options: ts.CompilerOptions;
  host: ts.CompilerHost;
  expanded: ReadonlyMap<string, { readonly text: string }>;
  writeFile?: ts.WriteFileCallback;
}): ts.EmitResult {
  const options: ts.CompilerOptions = {
    ...params.options,
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    // The caller decides about errors (it knows the filtered, original-source
    // diagnostics); the expanded program only emits.
    noEmitOnError: false,
    // Its default name, so that it can be told from a declaration below.
    tsBuildInfoFile: undefined,
  };
  const program = ts.createProgram(
    params.rootNames,
    options,
    createExpandedHost(params.host, params.expanded)
  );
  const dropped = options.removeComments ? droppedTags(program) : undefined;
  const result = program.emit(
    undefined,
    (fileName, ...rest) => {
      if (fileName.endsWith(".tsbuildinfo")) return;
      if (params.writeFile) params.writeFile(fileName, ...rest);
      else params.host.writeFile(fileName, ...rest);
    },
    undefined,
    true
  );
  return dropped ? { ...result, diagnostics: [...result.diagnostics, dropped] } : result;
}

/**
 * TS9013: `removeComments` also drops the comments of the `.d.ts` files, and
 * with them the `@impl` tags by which another project finds an instance. One
 * warning for the build, with the number of exported instances. Undefined if
 * there are none.
 *
 * It reads the expanded program, which has the instances that a derive wrote.
 */
function droppedTags(program: ts.Program): ts.Diagnostic | undefined {
  const checker = program.getTypeChecker();
  const names: string[] = [];
  const collect = (container: ts.Symbol, file: ts.SourceFile, prefix: string): void => {
    for (const exported of checker.getExportsOfModule(container)) {
      // `const eqMoney = ...; export { eqMoney }` exports an alias.
      const isAlias = (exported.flags & ts.SymbolFlags.Alias) !== 0;
      const symbol = isAlias ? checker.getAliasedSymbol(exported) : exported;
      const declarations = symbol.declarations?.filter((d) => d.getSourceFile() === file) ?? [];
      const isInstance = declarations.some(
        (d) =>
          ts.isVariableDeclaration(d) &&
          ts
            .getJSDocTags(d.parent.parent)
            .some((tag) => tag.tagName.text === "impl" && isJSDocTagAtLineStart(tag))
      );
      if (isInstance) names.push(prefix + exported.name);
      if (declarations.some(ts.isModuleDeclaration))
        collect(symbol, file, `${prefix}${exported.name}.`);
    }
  };
  for (const file of program.getSourceFiles()) {
    const module = isProjectSource(program, file) ? checker.getSymbolAtLocation(file) : undefined;
    if (module) collect(module, file, "");
  }
  if (names.length === 0) return undefined;
  const count = `${names.length} exported instance${names.length === 1 ? "" : "s"}`;
  const message = TS9013.messageTemplate.replace("{count}", count).replace("{first}", names[0]);
  return {
    file: undefined,
    start: undefined,
    length: undefined,
    messageText:
      `[typesugar] [TS${TS9013.code}] ${message}\n` +
      `  = note: A project that installs this package won't find them\n` +
      `  = help: Turn removeComments off, and let the bundler or minifier remove comments from ` +
      `the JavaScript`,
    category: ts.DiagnosticCategory.Warning,
    code: TS9013.code,
    source: "typesugar",
  };
}

// ---------------------------------------------------------------------------
// One-call API (the tsup helper, scripts)
// ---------------------------------------------------------------------------

export interface EmitDeclarationsOptions {
  /** Path to tsconfig.json (default: `tsconfig.json` in `cwd`). */
  project?: string;
  /** Working directory the project path resolves against (default: `process.cwd()`). */
  cwd?: string;
  /**
   * Directory for the `.d.ts` files. Defaults to the tsconfig's
   * `declarationDir`, then its `outDir`; with neither, an error (declarations
   * next to the sources are never what a library wants).
   */
  declarationDir?: string;
  verbose?: boolean;
}

export interface EmitDeclarationsResult {
  /** Absolute paths of the `.d.ts` (and `.d.ts.map`) files written. */
  files: string[];
  /** Absolute source path → absolute path of the `.d.ts` written for it. */
  declarationsBySource: Map<string, string>;
  /** Errors and warnings: original-source (suppression-filtered), macro, and declaration emit. */
  diagnostics: ts.Diagnostic[];
  /** Number of error-category diagnostics. Nothing is written when it is > 0. */
  errorCount: number;
}

/**
 * Type-check a project the way `typesugar check` does and write its `.d.ts`
 * files from the expanded program — `typesugar build --emitDeclarationOnly`
 * as a function. Writes nothing if there are errors. Without a `rootDir`, the
 * layout starts at the folder that holds all the sources, where `build`
 * reports TS5011.
 */
export function emitDeclarations(opts: EmitDeclarationsOptions = {}): EmitDeclarationsResult {
  const cwd = opts.cwd ?? process.cwd();
  const project = path.resolve(cwd, opts.project ?? "tsconfig.json");
  return inProject(project, () => emitProjectDeclarations(project, cwd, opts));
}

function emitProjectDeclarations(
  project: string,
  cwd: string,
  opts: EmitDeclarationsOptions
): EmitDeclarationsResult {
  const configDir = path.dirname(project);

  const parsed = parseTsConfig(project);
  if (parsed.errors.length > 0) {
    throw new Error(`typesugar: ${tsConfigErrorText(project, parsed.errors)}`);
  }

  config.load({ searchFrom: configDir });
  registerAllDiagnosticSuppressionRules();

  const declarationDir = opts.declarationDir
    ? path.resolve(cwd, opts.declarationDir)
    : (parsed.options.declarationDir ?? parsed.options.outDir);
  if (!declarationDir) {
    throw new Error(
      `typesugar: no directory for declarations. Set "declarationDir" or "outDir" in ${project}, or pass declarationDir.`
    );
  }

  const jsOptions = withoutDeclarations({ ...parsed.options, noEmit: true }, configDir);
  const kinds = new Map<string, string>();
  const served = new Map<string, string>();
  const host = createPreprocessingHost(jsOptions, served, kinds);
  const key = (fileName: string): string => path.resolve(fileName);
  const forget = keepParsedFiles(host, key);
  const { program, rewrites } = rewriteProgramTexts(
    ts.createProgram(parsed.fileNames, jsOptions, host),
    key,
    (found, old) => {
      for (const [file, { source }] of found) served.set(file, source);
      forget(found.keys());
      return ts.createProgram(parsed.fileNames, jsOptions, host, old);
    },
    opts.verbose
  );
  // Everything is reported in the text as written.
  const texts = new WrittenTexts(rewrites, kinds, key);

  const macroDiagnostics: ts.Diagnostic[] = [];
  const transformerFactory = macroTransformerFactory(program, {
    verbose: opts.verbose,
    onDiagnostic: (d) => macroDiagnostics.push(d),
  });

  let sourceDiagnostics: readonly ts.Diagnostic[] = ts.getPreEmitDiagnostics(program);
  if (jsOptions.rootDir === undefined) {
    // TypeScript 6 takes the tsconfig's folder and rejects a source outside it
    // (TS6059). The layout is decided below. Don't set a `rootDir` here instead:
    // it also decides how a package's import of itself resolves.
    sourceDiagnostics = sourceDiagnostics.filter((d) => d.code !== 6059);
  }
  if (getDiagnosticSuppressionRules().length > 0) {
    // Filtered before the expansion below: register the @opaque types first.
    ensureTypeRewriteProviders();
    sourceDiagnostics = filterDiagnostics(
      sourceDiagnostics,
      program.getTypeChecker(),
      (fn) => program.getSourceFile(fn),
      { program }
    );
  }

  const expanded = expandProgramSources(program, transformerFactory);
  const diagnostics = [
    ...texts.labelDiagnostics(program),
    ...texts.diagnostics([
      ...labelExpressionHints(program, opts.verbose),
      ...withoutUsedDirectives(sourceDiagnostics),
      ...macroDiagnostics,
    ]),
  ];
  const errorsBefore = diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errorsBefore.length > 0) {
    return {
      files: [],
      declarationsBySource: new Map(),
      diagnostics,
      errorCount: errorsBefore.length,
    };
  }

  const files: string[] = [];
  const declarationsBySource = new Map<string, string>();
  const options = { ...parsed.options, declarationDir };
  if (!options.composite) {
    options.rootDir ??= commonDirectory(
      program
        .getSourceFiles()
        .filter((sf) => !sf.isDeclarationFile && !program.isSourceFileFromExternalLibrary(sf))
        .map((sf) => path.resolve(sf.fileName))
    );
  }
  const result = emitExpandedDeclarations({
    rootNames: parsed.fileNames,
    options,
    host,
    expanded,
    writeFile: (fileName, text, bom, _onError, sourceFiles) => {
      ts.sys.writeFile(fileName, text, bom);
      files.push(path.resolve(fileName));
      if (/\.d\.[cm]?ts$/.test(fileName) && sourceFiles?.length === 1) {
        declarationsBySource.set(path.resolve(sourceFiles[0].fileName), path.resolve(fileName));
      }
    },
  });
  for (const d of result.diagnostics) {
    // In a file that the macros changed, it is in the text of the expansion.
    const isExpanded = d.file && expanded.has(key(d.file.fileName));
    diagnostics.push(...(isExpanded ? [d] : texts.diagnostics([d])));
  }
  const errorCount = diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error).length;
  return { files, declarationsBySource, diagnostics, errorCount };
}

/**
 * A compiler host that applies the HKT `F<_>` preprocessing, as `typesugar build` does. The
 * text as written of a file that it changes goes to `kinds`; a text in `served` comes first.
 */
function createPreprocessingHost(
  options: ts.CompilerOptions,
  served: ReadonlyMap<string, string>,
  kinds: Map<string, string>
): ts.CompilerHost {
  const host = createProjectHost(options);
  const readFile = host.readFile.bind(host);
  host.readFile = (fileName) => {
    const file = path.resolve(fileName);
    const text = served.get(file) ?? readFile(fileName);
    if (text === undefined || served.has(file)) return text;
    const rewritten = preprocessHKTForProgram(fileName, text);
    if (rewritten !== undefined) kinds.set(file, text);
    return rewritten ?? text;
  };
  return host;
}

/**
 * HKT `F<_>` preprocessing for a file served to a ts.Program (build/watch and
 * the declaration emit). Returns the rewritten text, or `undefined` when the
 * file is left as-is.
 */
export function preprocessHKTForProgram(fileName: string, source: string): string | undefined {
  if (!isHKTSource(fileName) || !hasHKTPatterns(source)) return undefined;
  const result = rewriteHKTTypeReferences(source, fileName);
  return result.changed ? result.code : undefined;
}
