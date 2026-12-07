#!/usr/bin/env node

/**
 * typesugar CLI -- Compile TypeScript with macro expansion
 *
 * Usage:
 *   typesugar build [--project tsconfig.json] [--verbose]
 *   typesugar watch [--project tsconfig.json] [--verbose]
 *   typesugar check [--project tsconfig.json] [--verbose]
 *   typesugar expand <file> [--diff] [--ast]
 *   typesugar run <file> [--verbose]
 *   typesugar init [--verbose]
 *   typesugar doctor [--verbose]
 *   typesugar create <template> [name]
 *   typesugar approve-macros [--project tsconfig.json] [--yes]
 */

import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { rewriteHKTTypeReferences, hasHKTPatterns } from "./hkt-rewriter.js";
import {
  captureExpandedSource,
  emitExpandedDeclarations,
  expandProgramSources,
  preprocessHKTForProgram as preprocessForProgram,
  wantsDeclarations,
  withoutDeclarations,
} from "./declarations.js";
import { VirtualCompilerHost } from "./virtual-host.js";
import { keepMacroReferencedImports } from "./keep-imports.js";
import {
  captureMacroReferencedImports,
  withoutMacroReferencedImports,
} from "./unused-import-diagnostics.js";
import {
  expandedCheckRegions,
  inBlindSpot,
  mapExpandedDiagnostics,
  typecheckExpandedProgram,
} from "./strict-check.js";
import { initHasher, DiskTransformCache, hashContent } from "./cache.js";
import { UnapprovedMacroPackagesError } from "./macro-loader.js";
import {
  isComprehensionSyntaxActivatedIn,
  mapRewrittenDiagnostic,
  mayContainComprehension,
  preprocessorDiagnostics,
  rewriteComprehensions,
  rewriteProgramComprehensions,
  type ProgramComprehensionRewrite,
} from "./comprehension-gate.js";
import { readTsConfig } from "./tsconfig-utils.js";
import {
  TransformationPipeline,
  createPipeline,
  formatExpansions,
  transpileExpanded,
  macroTransformerFactory,
  saveExpansionCache,
  getExpansionCacheStats,
  TransformerState,
} from "./pipeline.js";
import { ensureTypeRewriteProviders } from "@typesugar/transformer-core";
import {
  filterDiagnostics,
  getDiagnosticSuppressionRules,
  setDiagnosticSuppressionAuditMode,
  profiler,
  PROFILING_ENABLED,
  type RawSourceMap,
  config as typesugarConfig,
  collectFileDependencies,
} from "@typesugar/core";
import { registerAllDiagnosticSuppressionRules } from "@typesugar/macros";

type Command =
  | "build"
  | "watch"
  | "check"
  | "expand"
  | "run"
  | "init"
  | "doctor"
  | "create"
  | "preprocess"
  | "approve-macros";

interface CliOptions {
  command: Command;
  project: string;
  verbose: boolean;
  file?: string;
  diff?: boolean;
  ast?: boolean;
  js?: boolean;
  createArgs?: string[];
  preprocessSources?: string[];
  outDir?: string;
  inPlace?: boolean;
  /** Enable disk-backed transform cache for faster incremental builds */
  cache?: boolean | string;
  /** Enable strict mode — typecheck expanded output */
  strict?: boolean | "incremental";
  /** Show suppressed diagnostics for debugging */
  showSuppressedDiagnostics?: boolean;
  /** build: write only `.d.ts` files (from the expanded program) */
  emitDeclarationOnly?: boolean;
  /** build: directory for `.d.ts` files (overrides the tsconfig) */
  declarationDir?: string;
  /** approve-macros: skip the confirmation prompt (for CI use) */
  yes?: boolean;
  /** init: scaffold AI-assistant context (AGENTS.md). undefined = ask. */
  ai?: boolean;
  /** init: answer the persona question up front. */
  persona?: "end-user" | "app-developer" | "extension-author";
}

function parseArgs(args: string[]): CliOptions {
  const command = (args[0] ?? "build") as Command;
  const validCommands: Command[] = [
    "build",
    "watch",
    "check",
    "expand",
    "run",
    "init",
    "doctor",
    "create",
    "preprocess",
    "approve-macros",
  ];

  if (!validCommands.includes(command)) {
    console.error(
      `Unknown command: ${command}\nUsage: typesugar <build|watch|check|expand|init|doctor|create|preprocess|approve-macros> [options]`
    );
    process.exit(1);
  }

  // For create command, pass remaining args directly
  if (command === "create") {
    const createArgs = args.slice(1);
    return { command, project: "tsconfig.json", verbose: false, createArgs };
  }

  // For preprocess command, collect sources and handle specific flags
  if (command === "preprocess") {
    const sources: string[] = [];
    let outDir: string | undefined;
    let inPlace = false;
    let verbose = false;

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--outDir" || arg === "-o") {
        outDir = args[++i];
      } else if (arg === "--inPlace" || arg === "--in-place") {
        inPlace = true;
      } else if (arg === "--verbose" || arg === "-v") {
        verbose = true;
      } else if (arg === "--help" || arg === "-h") {
        printHelp();
        process.exit(0);
      } else if (!arg.startsWith("-")) {
        sources.push(arg);
      }
    }

    if (inPlace && outDir) {
      console.error("Error: --inPlace and --outDir are mutually exclusive");
      process.exit(1);
    }

    return {
      command,
      project: "tsconfig.json",
      verbose,
      preprocessSources: sources.length > 0 ? sources : undefined,
      outDir,
      inPlace,
    };
  }

  // For approve-macros, only --project/--yes/--verbose are meaningful.
  if (command === "approve-macros") {
    let project = "tsconfig.json";
    let verbose = false;
    let yes = false;

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--project" || arg === "-p") {
        project = args[++i] ?? "tsconfig.json";
      } else if (arg === "--verbose" || arg === "-v") {
        verbose = true;
      } else if (arg === "--yes" || arg === "-y") {
        yes = true;
      } else if (arg === "--help" || arg === "-h") {
        printHelp();
        process.exit(0);
      }
    }

    return { command, project, verbose, yes };
  }

  let project = "tsconfig.json";
  let verbose = false;
  let file: string | undefined;
  let diff = false;
  let ast = false;
  let js = false;
  let cache: boolean | string | undefined;
  let strict: boolean | "incremental" = false;
  let showSuppressedDiagnostics = false;
  let ai: boolean | undefined;
  let yes = false;
  let persona: CliOptions["persona"];
  let emitDeclarationOnly = false;
  let declarationDir: string | undefined;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--project" || arg === "-p") {
      project = args[++i] ?? "tsconfig.json";
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
    } else if (arg === "--diff") {
      diff = true;
    } else if (arg === "--ast") {
      ast = true;
    } else if (arg === "--js") {
      js = true;
    } else if (arg === "--cache") {
      // Check if next arg is a path (not another flag)
      const next = args[i + 1];
      if (next && !next.startsWith("-")) {
        cache = next;
        i++;
      } else {
        cache = true;
      }
    } else if (arg === "--no-cache") {
      cache = false;
    } else if (arg === "--strict=incremental") {
      strict = "incremental";
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--show-suppressed-diagnostics") {
      showSuppressedDiagnostics = true;
    } else if (arg === "--emitDeclarationOnly" || arg === "--emit-declaration-only") {
      emitDeclarationOnly = true;
    } else if (arg === "--declarationDir" || arg === "--declaration-dir") {
      declarationDir = args[++i];
      if (!declarationDir) {
        console.error(`${arg} needs a directory`);
        process.exit(1);
      }
    } else if (arg === "--ai") {
      ai = true;
    } else if (arg === "--no-ai") {
      ai = false;
    } else if (arg === "--yes" || arg === "-y") {
      yes = true;
    } else if (arg === "--persona") {
      const value = args[++i];
      const valid = ["end-user", "app-developer", "extension-author"] as const;
      if (!valid.includes(value as (typeof valid)[number])) {
        console.error(`Invalid --persona: ${value}\nExpected one of: ${valid.join(", ")}`);
        process.exit(1);
      }
      persona = value as CliOptions["persona"];
    } else if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    } else if (!arg.startsWith("-") && !file) {
      file = arg;
    }
  }

  return {
    command,
    project,
    verbose,
    file,
    diff,
    ast,
    js,
    cache,
    strict,
    showSuppressedDiagnostics,
    emitDeclarationOnly,
    declarationDir,
    ai,
    yes,
    persona,
  };
}

function printHelp(): void {
  console.log(`
🧊 typesugar — Syntactic sugar for TypeScript with zero calories

USAGE:
  typesugar <command> [options]

COMMANDS:
  build              Compile TypeScript with macro expansion (default).
                     Emits .js/.d.ts and exits non-zero if any diagnostics are found.
  watch              Watch mode -- recompile on file changes
  check              Type-check with macro expansion, but don't emit files.
                     Exits non-zero on diagnostics — use this as your CI gate.
  expand <file>      Show macro-expanded output for a file
  run <file>         Compile and execute a file with macro expansion
  init               Interactive setup wizard for existing projects
  doctor             Diagnose configuration issues
  create [template]  Create a new project from a template
  preprocess <files|dirs>  Preprocess files (HKT syntax only, no macro expansion)
  approve-macros     Review and approve third-party macro packages (PEP-055)

OPTIONS:
  -p, --project <path>   Path to tsconfig.json (default: tsconfig.json)
  -v, --verbose          Enable verbose logging
  --cache [dir]          Enable disk cache for build/run (default: .typesugar-cache/transforms)
  --no-cache             Disable disk cache
  --strict               Also typecheck all of the expanded output [build/check]; an
                         error only in generated code is reported in the expanded code.
                         Experimental. Off by default.
  --strict=incremental   Incremental strict typecheck (only changed files) [build/check]
  --show-suppressed-diagnostics  Show suppressed diagnostics (audit mode)
  --emitDeclarationOnly  Write only .d.ts files, from the expanded program [build]
  --declarationDir <dir> Directory for .d.ts files (overrides tsconfig) [build]
  -h, --help             Show this help message

APPROVE-MACROS OPTIONS:
  -y, --yes              Skip the confirmation prompt (for CI use)

INIT OPTIONS:
  -y, --yes              Non-interactive: accept the default for every question
                         (required in CI, or when an AI assistant runs init)
  --persona <name>       end-user | app-developer | extension-author
                         (default with --yes: app-developer)
  --ai                   Write AI-assistant context (AGENTS.md) without asking,
                         and install the Claude Code skill
  --no-ai                Skip AI-assistant context entirely

EXPAND OPTIONS:
  --diff                 Show unified diff between original and expanded
  --ast                  Show expanded AST as JSON
  --js                   Show transpiled JavaScript (portable output)

PREPROCESS OPTIONS:
  --outDir <dir>         Output directory (default: .typesugar)
  --inPlace              Preprocess files in place (overwrites originals)

CREATE TEMPLATES:
  app                Vite application with comptime, derive, and sql
  library            Publishable library with typeclasses
  macro-plugin       Custom macros package

EXAMPLES:
  typesugar build
  typesugar build --cache                      # Enable disk cache
  typesugar build --project tsconfig.build.json
  typesugar build --strict                     # Typecheck expanded output (full)
  typesugar build --strict=incremental          # Incremental strict typecheck
  typesugar build --emitDeclarationOnly         # .d.ts only (after tsup/esbuild/vite)
  typesugar watch --verbose
  typesugar check --strict
  typesugar expand src/main.ts
  typesugar expand src/main.ts --diff
  typesugar run examples/showcase.ts
  typesugar run examples/showcase.ts --cache   # Cache for repeated runs
  typesugar init
  typesugar init --yes                         # non-interactive (CI / AI agent)
  typesugar init --yes --persona end-user --ai
  typesugar doctor
  typesugar create app my-app
  typesugar create library my-lib
  typesugar create macro-plugin my-macros
  typesugar preprocess src/ --outDir .typesugar
  typesugar preprocess src/index.ts src/types.ts --outDir dist
  typesugar preprocess src/ --inPlace
  typesugar approve-macros
  typesugar approve-macros --yes
`);
}

/**
 * Load the project's `typesugar.config.*` from the tsconfig's directory (not
 * the process cwd), so `typesugar build -p some/dir/tsconfig.json` honours
 * that project's config.
 */
function loadProjectConfig(tsconfigPath: string): void {
  typesugarConfig.load({ searchFrom: path.dirname(path.resolve(tsconfigPath)) });
}

/** Stable identity for de-duplicating a diagnostic reported by two passes. */
function diagnosticKey(d: ts.Diagnostic): string {
  const text = ts.flattenDiagnosticMessageText(d.messageText, "\n");
  return `${d.file?.fileName ?? ""}:${d.start ?? ""}:${d.code}:${text}`;
}

function dedupeDiagnostics(diagnostics: readonly ts.Diagnostic[]): ts.Diagnostic[] {
  const seen = new Set<string>();
  const out: ts.Diagnostic[] = [];
  for (const d of diagnostics) {
    const key = diagnosticKey(d);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/**
 * The expanded check's diagnostics (at the positions as written) that the
 * source as written does not already report (`writtenTs`): an error is not
 * repeated at the same place, nor with the same message on the same line.
 */
function notReportedAsWritten(
  writtenTs: readonly ts.Diagnostic[],
  expanded: readonly ts.Diagnostic[]
): ts.Diagnostic[] {
  const sameError = (d: ts.Diagnostic): string[] => {
    if (!d.file || d.start === undefined) return [];
    const line = d.file.getLineAndCharacterOfPosition(d.start).line;
    const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
    return [
      `${d.file.fileName}\0@${d.start}`,
      `${d.file.fileName}\0${line}\0${d.code}\0${message}`,
    ];
  };
  const reported = new Set(writtenTs.flatMap(sameError));
  return expanded.filter((d) => !sameError(d).some((k) => reported.has(k)));
}

function reportDiagnostics(diagnostics: readonly ts.Diagnostic[]): number {
  let errorCount = 0;
  for (const diagnostic of diagnostics) {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");

    if (diagnostic.file && diagnostic.start !== undefined) {
      const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      const fileName = diagnostic.file.fileName;
      const prefix = diagnostic.category === ts.DiagnosticCategory.Error ? "error" : "warning";
      console.error(
        `${fileName}(${line + 1},${character + 1}): ${prefix} TS${diagnostic.code}: ${message}`
      );
    } else {
      console.error(message);
    }

    if (diagnostic.category === ts.DiagnosticCategory.Error) {
      errorCount++;
    }
  }
  return errorCount;
}

/**
 * Register built-in diagnostic suppression rules for the CLI pipeline.
 *
 * Uses the unified registration function (PEP-034) to ensure consistent
 * diagnostic filtering between `typesugar build` and the editor.
 * No positionMapFn is provided since CLI doesn't need MacroGenerated rule.
 */
function registerCliDiagnosticSuppressionRules(): void {
  registerAllDiagnosticSuppressionRules();
}

function build(options: CliOptions): void {
  // Fire-and-forget hasher init (fallback works if not ready)
  initHasher().catch(() => {
    /* ignore - fallback available */
  });

  // Enable diagnostic suppression audit mode if requested via --show-suppressed-diagnostics flag or env var
  if (options.showSuppressedDiagnostics) {
    setDiagnosticSuppressionAuditMode(true);
  }

  // Register built-in diagnostic suppression rules (same as language service for consistency)
  registerCliDiagnosticSuppressionRules();

  profiler.start("cli.build.total");

  profiler.start("cli.build.readTsConfig");
  const config = readTsConfig(options.project);
  loadProjectConfig(options.project);
  profiler.end("cli.build.readTsConfig");

  if (options.verbose) {
    console.log(`🧊 Using config: ${path.resolve(options.project)}`);
    console.log(`🧊 Compiling ${config.fileNames.length} files...`);
  }

  const noEmit = options.command === "check";
  const configDir = path.dirname(path.resolve(options.project));
  const projectOptions: ts.CompilerOptions = {
    ...config.options,
    ...(options.declarationDir ? { declarationDir: path.resolve(options.declarationDir) } : {}),
  };
  // Declarations come from the EXPANDED program (declarations.ts): the program
  // the macros run against is built with declaration emit switched off.
  const declarationOnly =
    !noEmit &&
    (options.emitDeclarationOnly === true || projectOptions.emitDeclarationOnly === true);
  const emitDeclarations =
    !noEmit &&
    (declarationOnly || (wantsDeclarations(projectOptions) && projectOptions.noEmit !== true));
  if (declarationOnly && !projectOptions.declarationDir && !projectOptions.outDir) {
    console.error(
      `🧊 --emitDeclarationOnly needs somewhere to write: set "declarationDir" or "outDir" in ${options.project}, or pass --declarationDir <dir>.`
    );
    process.exit(1);
  }
  const compilerOptions: ts.CompilerOptions = emitDeclarations
    ? withoutDeclarations(projectOptions, configDir)
    : { ...projectOptions, ...(noEmit ? { noEmit: true } : {}) };

  // Initialize disk cache if enabled
  const diskCache = options.cache
    ? new DiskTransformCache(
        typeof options.cache === "string" ? options.cache : ".typesugar-cache/transforms"
      )
    : null;
  const contentHashes = new Map<string, string>();

  if (diskCache && options.verbose) {
    console.log(`🧊 Disk cache enabled`);
  }

  // Stage 1: Preprocess all files (HKT F<_> type syntax)
  profiler.start("cli.build.preprocess");
  const preprocessedFiles = new Map<string, string>();
  let preprocessCount = 0;

  for (const fileName of config.fileNames) {
    // Include .ts, .tsx, .js, .jsx files
    if (/\.[jt]sx?$/.test(fileName) && !/node_modules/.test(fileName)) {
      try {
        const source = fs.readFileSync(fileName, "utf-8");

        // Track content hashes for disk cache validation
        if (diskCache) {
          const resolvedPath = path.resolve(fileName);
          contentHashes.set(resolvedPath, hashContent(source));
        }

        const rewritten = preprocessForProgram(fileName, source);
        if (rewritten !== undefined) {
          preprocessedFiles.set(path.resolve(fileName), rewritten);
          preprocessCount++;
        }
      } catch {
        // File read error - let TS handle it
      }
    }
  }
  profiler.end("cli.build.preprocess");

  if (options.verbose && preprocessCount > 0) {
    console.log(`🧊 Preprocessed HKT syntax in ${preprocessCount} files`);
  }

  // Create compiler host that serves preprocessed content
  const host = ts.createCompilerHost(compilerOptions);
  const originalReadFile = host.readFile.bind(host);
  host.readFile = (fileName) => {
    const resolved = path.resolve(fileName);
    const preprocessed = preprocessedFiles.get(resolved);
    if (preprocessed !== undefined) {
      return preprocessed;
    }
    return originalReadFile(fileName);
  };

  // Stage 2: Create program with preprocessed content and run macro transformer
  profiler.start("cli.build.createProgram");
  let program = ts.createProgram(config.fileNames, compilerOptions, host);
  profiler.end("cli.build.createProgram");

  // Stage 2b: expression-position comprehensions (`(id) => let: {...} yield:
  // ...`), the pipeline's text rewrite (comprehension-gate.ts): it needs the
  // file's activation scan, so it runs on the parsed program, and the
  // rewritten text is served through the host to a rebuilt program, whose
  // diagnostics are mapped back to the positions the user wrote.
  profiler.start("cli.build.comprehensions");
  const comprehensionRewrites = rewriteProgramComprehensions(
    program,
    (f) => path.resolve(f),
    options.verbose
  );
  if ([...comprehensionRewrites.values()].some((rw) => rw.source !== rw.original)) {
    for (const [resolved, rw] of comprehensionRewrites) preprocessedFiles.set(resolved, rw.source);
    program = ts.createProgram(config.fileNames, compilerOptions, host, program);
  }
  profiler.end("cli.build.comprehensions");
  const originalSourceFiles = new Map<string, ts.SourceFile>();
  const originalFile = (fileName: string, text: string): ts.SourceFile => {
    let sf = originalSourceFiles.get(fileName);
    if (!sf) {
      sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
      originalSourceFiles.set(fileName, sf);
    }
    return sf;
  };
  const toWrittenPositions = (ds: readonly ts.Diagnostic[]): ts.Diagnostic[] =>
    ds.flatMap(
      (d) =>
        mapRewrittenDiagnostic(d, comprehensionRewrites, (f) => path.resolve(f), originalFile) ?? []
    );

  // Macro diagnostics side channel. TypeScript drops diagnostics a `before`
  // transformer reports via context.addDiagnostic during program.emit(), so
  // without this a macro error (e.g. a throwing comptime) printed nothing and
  // the build exited 0.
  const macroDiagnostics: ts.Diagnostic[] = [];

  profiler.start("cli.build.createTransformerFactory");
  const transformerFactory = macroTransformerFactory(program, {
    verbose: options.verbose,
    onDiagnostic: (d) => macroDiagnostics.push(d),
  });
  profiler.end("cli.build.createTransformerFactory");

  // Custom write file that caches transformed output
  const customWriteFile = diskCache
    ? (
        filePath: string,
        content: string,
        writeByteOrderMark: boolean,
        onError?: (message: string) => void,
        sourceFiles?: readonly ts.SourceFile[],
        data?: ts.WriteFileCallbackData
      ) => {
        // Cache .js/.ts output files (not .d.ts)
        if (sourceFiles?.length === 1 && /\.(js|jsx|mjs|cjs)$/.test(filePath)) {
          const sourceFile = sourceFiles[0];
          const sourcePath = path.resolve(sourceFile.fileName);
          const contentHash = contentHashes.get(sourcePath);
          if (contentHash) {
            // Get dependencies from imports
            const deps: string[] = [];
            const depHashes: Record<string, string> = {};
            sourceFile.forEachChild((node) => {
              if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
                const specifier = node.moduleSpecifier.text;
                if (!specifier.startsWith(".")) return;
                const resolved = path.resolve(path.dirname(sourcePath), specifier);
                for (const ext of [".ts", ".tsx", ".js", ".jsx", ""]) {
                  const depPath = resolved + ext;
                  const depHash = contentHashes.get(depPath);
                  if (depHash) {
                    deps.push(depPath);
                    depHashes[depPath] = depHash;
                    break;
                  }
                }
              }
            });
            diskCache.set(sourcePath, contentHash, deps, depHashes, content, null);
          }
        }
        ts.sys.writeFile(filePath, content, writeByteOrderMark);
      }
    : undefined;

  // Collect pre-emit diagnostics BEFORE emit, while the checker sees only the
  // user's source. (This used to catch "start < 0" from createTextSpan: the
  // transform stripped positions off the program's own nodes, and a rebuild
  // reusing that SourceFile crashed. The transform no longer mutates program
  // nodes — audit/FABLE-AUDIT-2026-11.md F20 — so a throw here is a real bug.)
  profiler.start("cli.build.preEmitDiagnostics");
  const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);
  profiler.end("cli.build.preEmitDiagnostics");

  // TS diagnostics are suppression-filtered BEFORE the transformer touches
  // the program's own SourceFiles (check mode below), so the filter's
  // checker calls never see synthetic nodes there.
  // What the filter hid, by rule: where it hid the names a comprehension
  // (or `match()` chain, `match:` case, or `ensures:`) binds, the source-level check could not
  // check their uses, so the expansion of those constructs is type-checked
  // too (strict-check.ts `blindSpotRegions`), as are `@impl` instances,
  // checked against their typeclass only in the expansion
  // (`instanceRegions`).
  const suppressed: Array<{ diagnostic: ts.Diagnostic; rule: string }> = [];
  const filterTsDiagnostics = (raw: readonly ts.Diagnostic[]): readonly ts.Diagnostic[] => {
    if (getDiagnosticSuppressionRules().length === 0) return raw;
    // `check` filters before anything is expanded: register what the
    // TypeRewriteAssignment rule matches against first.
    ensureTypeRewriteProviders();
    // No "start < 0" catch: the transform no longer strips positions off the
    // program's own nodes (audit/FABLE-AUDIT-2026-11.md F20), so the checker
    // is safe to use after emit.
    const checker = program.getTypeChecker();
    return filterDiagnostics(
      raw,
      checker,
      (fn) => program.getSourceFile(fn),
      { program },
      (diagnostic, rule) => suppressed.push({ diagnostic, rule })
    );
  };

  let tsDiagnostics: readonly ts.Diagnostic[];
  // Expanded text of the files the macros changed, and its source map back
  // to the program's text: for the declaration emit and the expanded type
  // check (the expansion the build really made).
  const expandedSources = new Map<string, string>();
  const expandedMaps = new Map<string, () => RawSourceMap | null>();
  // Import bindings only the expansion references, whose unused-import
  // diagnostics are dropped (unused-import-diagnostics.ts).
  const macroReferenced = new Map<string, ReadonlySet<string>>();
  if (noEmit || declarationOnly) {
    // `check`: program.emit() is a no-op under noEmit, so the macro
    // transformer would never run and macro errors would go unreported.
    // Run it explicitly over every file emit would have transformed, and
    // keep the printed result.
    tsDiagnostics = filterTsDiagnostics(preEmitDiagnostics);
    profiler.start("cli.build.checkExpand");
    // Printed only when something reads it: the expanded check runs only if
    // the filter hid something, and then needs every changed file expanded
    // (a file's expansion can use what another's declares).
    const print =
      emitDeclarations ||
      Boolean(options.strict) ||
      expandedCheckRegions(suppressed, program).size > 0;
    for (const [f, text] of expandProgramSources(program, transformerFactory, expandedMaps, print, [
      captureMacroReferencedImports(program, macroReferenced),
    ])) {
      expandedSources.set(f, text);
    }
    profiler.end("cli.build.checkExpand");
    tsDiagnostics = withoutMacroReferencedImports(tsDiagnostics, macroReferenced);
  } else {
    profiler.start("cli.build.emit");
    const emitResult = program.emit(undefined, customWriteFile, undefined, false, {
      before: [
        transformerFactory,
        captureExpandedSource(program, expandedSources, expandedMaps),
        captureMacroReferencedImports(program, macroReferenced),
        keepMacroReferencedImports(program),
      ],
    });
    profiler.end("cli.build.emit");
    tsDiagnostics = withoutMacroReferencedImports(
      filterTsDiagnostics([...preEmitDiagnostics, ...emitResult.diagnostics]),
      macroReferenced
    );
  }

  // The expanded type check (strict-check.ts): the expansion as a program
  // of its own, reusing this program's SourceFiles for every unchanged file,
  // its diagnostics filtered against the expanded program itself and mapped
  // back to the source through the expansion's source map. By default, only
  // the constructs where the filter hid the names they bind, which the
  // source-level check therefore could not check the uses of (`user.nme` in
  // a comprehension, where `user` is undeclared as written), and `@impl`
  // instances (an unannotated one meets its typeclass only in the
  // expansion's `satisfies`): their files are checked, and what lies inside
  // them reported. A diagnostic in generated code is placed at the nearest
  // node around it that came from the source (the `satisfies` at the
  // instance); one whose whole statement is generated is dropped. `--strict`
  // checks and reports every file, that one in the expanded text.
  let strictDiagnostics: ts.Diagnostic[] = [];
  let expandedPositionDiagnostics: ts.Diagnostic[] = [];
  const blindSpots = expandedCheckRegions(suppressed, program);
  const expandedCheckFiles = options.strict
    ? undefined
    : new Set([...expandedSources.keys()].filter((f) => blindSpots.has(f)));
  if (!expandedCheckFiles || expandedCheckFiles.size > 0) {
    profiler.start("cli.build.strictTypecheck");
    const startedAt = performance.now();
    const { mapped, unmapped } = mapExpandedDiagnostics(
      typecheckExpandedProgram({
        rootNames: config.fileNames,
        options: compilerOptions,
        host,
        expanded: expandedSources,
        reuse: program,
        files: expandedCheckFiles,
      }),
      { program, expanded: expandedSources, maps: expandedMaps }
    );
    strictDiagnostics = options.strict ? mapped : mapped.filter((d) => inBlindSpot(d, blindSpots));
    if (options.strict) expandedPositionDiagnostics = unmapped;
    profiler.end("cli.build.strictTypecheck");
    const strictElapsed = performance.now() - startedAt;
    if (options.verbose) {
      const label = options.strict
        ? `Strict typecheck${options.strict === "incremental" ? " (incremental, first run — full)" : ""}`
        : `Expanded typecheck of ${expandedCheckFiles!.size} file(s)`;
      console.log(
        `🧊 ${label}: ${mapped.length + unmapped.length} diagnostics, ${unmapped.length} only in generated code${
          options.strict ? "" : " (dropped)"
        } (${strictElapsed.toFixed(0)}ms)`
      );
    }
  }

  // `.d.ts` from the expanded program. Its diagnostics (declaration-emit
  // errors such as isolatedDeclarations) are about the expanded code, so they
  // bypass the suppression filter too. noEmitOnError is decided here, on the
  // filtered diagnostics: the expanded program itself never blocks its emit.
  const declarationDiagnostics: ts.Diagnostic[] = [];
  if (emitDeclarations) {
    const hasErrors = [
      ...tsDiagnostics,
      ...strictDiagnostics,
      ...expandedPositionDiagnostics,
      ...macroDiagnostics,
    ].some((d) => d.category === ts.DiagnosticCategory.Error);
    if (!(projectOptions.noEmitOnError && hasErrors)) {
      profiler.start("cli.build.declarations");
      const result = emitExpandedDeclarations({
        rootNames: config.fileNames,
        options: projectOptions,
        host,
        expanded: expandedSources,
      });
      declarationDiagnostics.push(...result.diagnostics);
      profiler.end("cli.build.declarations");
    }
  }

  // Macro diagnostics are real errors, never phantom ones: they bypass the
  // suppression filter (which exists for TS errors caused by typesugar
  // rewrites — extension methods, newtype assignment, opaque types).
  // Positions in a comprehension-rewritten file are mapped back to the text
  // as written, the expanded check's through the expansion's source map
  // first; --strict's diagnostics only in generated code and the
  // declaration diagnostics are about the expanded text, which they are
  // positioned in.
  const comprehensionFileName = new Map(
    program.getSourceFiles().map((sf) => [path.resolve(sf.fileName), sf.fileName] as const)
  );
  // An error the source as written already reports is not repeated by the
  // expanded check: not at the same place, nor with the same message on the
  // same line.
  const writtenTs = toWrittenPositions(tsDiagnostics);
  const expandedDiagnostics = notReportedAsWritten(
    writtenTs,
    toWrittenPositions(strictDiagnostics)
  );
  // In the expanded text, where positions can't be compared: the same error
  // in the same file.
  const sameErrorInFile = (d: ts.Diagnostic) =>
    `${d.file?.fileName}\0${d.code}\0${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  const reportedInFile = new Set(writtenTs.map(sameErrorInFile));
  const generatedOnly = expandedPositionDiagnostics.filter(
    (d) => !reportedInFile.has(sameErrorInFile(d))
  );
  const allDiagnostics = dedupeDiagnostics([
    ...preprocessorDiagnostics(
      comprehensionRewrites,
      (resolved) => comprehensionFileName.get(resolved) ?? resolved,
      originalFile
    ),
    ...writtenTs,
    ...expandedDiagnostics,
    ...generatedOnly,
    ...toWrittenPositions(macroDiagnostics),
    ...declarationDiagnostics,
  ]);

  const errorCount = reportDiagnostics(allDiagnostics);

  profiler.end("cli.build.total");

  // Save caches to disk
  saveExpansionCache();
  if (diskCache) {
    diskCache.save();
    if (options.verbose) {
      console.log(`🧊 ${diskCache.getStatsString()}`);
    }
  }

  if (options.verbose || errorCount > 0) {
    const fileCount = config.fileNames.length;
    if (errorCount > 0) {
      console.error(
        `\n🧊 Found ${errorCount} error${errorCount === 1 ? "" : "s"} in ${fileCount} files.`
      );
    } else {
      console.log(`✨ Successfully compiled ${fileCount} files.`);
    }
  }

  // Print cache stats if verbose
  if (options.verbose) {
    const stats = getExpansionCacheStats();
    if (stats) {
      console.log(`🧊 ${stats}`);
    }
  }

  // Print profiling report if enabled
  if (PROFILING_ENABLED) {
    profiler.printReport();
  }

  process.exit(errorCount > 0 ? 1 : 0);
}

function watch(options: CliOptions): void {
  if (options.showSuppressedDiagnostics) {
    setDiagnosticSuppressionAuditMode(true);
  }
  registerCliDiagnosticSuppressionRules();

  const configPath = ts.findConfigFile(
    path.dirname(path.resolve(options.project)),
    ts.sys.fileExists,
    path.basename(options.project)
  );

  if (!configPath) {
    console.error(`Could not find ${options.project}`);
    process.exit(1);
  }

  loadProjectConfig(configPath);

  // Create shared transformer state - reused across rebuilds for efficiency
  const transformerState = new TransformerState({
    verbose: options.verbose,
  });

  // Track the current program for diagnostic suppression filtering in watch mode
  let currentProgram: ts.Program | undefined;

  // The errors printed since the last summary. TypeScript's own "Found N
  // errors" counts every diagnostic it produced, including the ones the
  // suppression filter hid and none of the macro diagnostics, so watch
  // prints its own summary from this.
  let reportedErrors = 0;
  const report = (diagnostics: readonly ts.Diagnostic[]): void => {
    reportedErrors += reportDiagnostics(diagnostics);
  };

  // The comprehension rewrite of each file as last read, so diagnostics map
  // back to the positions as written, as in `build`. Updated on every read,
  // which is how the watch program sees an edit. Keyed by canonical name:
  // on a case-insensitive file system watch re-reads a changed file by its
  // lower-cased path, while diagnostics carry the name as first read.
  const canonical = (fileName: string): string => {
    const resolved = path.resolve(fileName);
    return ts.sys.useCaseSensitiveFileNames ? resolved : resolved.toLowerCase();
  };
  const comprehensionRewrites = new Map<string, ProgramComprehensionRewrite>();
  const originalSourceFiles = new Map<string, ts.SourceFile>();
  const originalFile = (fileName: string, text: string): ts.SourceFile => {
    let sf = originalSourceFiles.get(fileName);
    if (!sf || sf.text !== text) {
      sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
      originalSourceFiles.set(fileName, sf);
    }
    return sf;
  };
  const toWrittenPosition = (d: ts.Diagnostic): ts.Diagnostic | undefined =>
    mapRewrittenDiagnostic(d, comprehensionRewrites, canonical, originalFile);

  // The expanded check `build` and `check` run (strict-check.ts), once per
  // cycle (review 8: watch skipped it, so `user.nme` in a comprehension was
  // "Found 0 errors"). Per cycle: what the suppression filter hid, and the
  // TS diagnostics printed (at the positions as written), which the check
  // doesn't repeat. Across cycles: the expanded text of each file the macros
  // changed, as last emitted -- the builder re-emits only affected files.
  let suppressed: Array<{ diagnostic: ts.Diagnostic; rule: string }> = [];
  // Import bindings only the expansion references (unused-import-diagnostics.ts).
  const macroReferenced = new Map<string, ReadonlySet<string>>();
  let printedTs: ts.Diagnostic[] = [];
  const expandedSources = new Map<string, string>();
  const expandedMaps = new Map<string, () => RawSourceMap | null>();
  /** A `before` transformer, ahead of the macros: a re-emitted file's last expansion is gone. */
  const forgetExpansion: ts.TransformerFactory<ts.SourceFile> = () => (sourceFile) => {
    const resolved = path.resolve(sourceFile.fileName);
    expandedSources.delete(resolved);
    expandedMaps.delete(resolved);
    return sourceFile;
  };
  const expandedCheck = (program: ts.Program): ts.Diagnostic[] => {
    const blindSpots = expandedCheckRegions(suppressed, program);
    // Files no longer in the program have no expansion that counts.
    const expanded = new Map([...expandedSources].filter(([f]) => program.getSourceFile(f)));
    const files = new Set([...expanded.keys()].filter((f) => blindSpots.has(f)));
    if (files.size === 0) return [];
    // Every other file as this program read it (preprocessed), so the
    // expanded program reuses its SourceFiles.
    const host = ts.createCompilerHost(program.getCompilerOptions());
    host.readFile = (f) => program.getSourceFile(f)?.text ?? watchSystem.readFile(f);
    try {
      const { mapped } = mapExpandedDiagnostics(
        typecheckExpandedProgram({
          rootNames: program.getRootFileNames(),
          options: program.getCompilerOptions(),
          host,
          expanded,
          reuse: program,
          files,
        }),
        { program, expanded, maps: expandedMaps }
      );
      const found = mapped
        .filter((d) => inBlindSpot(d, blindSpots))
        .flatMap((d) => toWrittenPosition(d) ?? []);
      return notReportedAsWritten(printedTs, found);
    } catch (e: unknown) {
      // Watch keeps running; say what this cycle didn't check.
      console.error(
        `🧊 Warning: the expanded type check was skipped this cycle — ${
          e instanceof Error ? e.message : String(e)
        }`
      );
      return [];
    }
  };

  // Files the macros read (includeStr, comptime fs, schema providers) are
  // dependencies the watch program can't see: it watches only the program's
  // own files. Per emitted file, the files its macros read are recorded; each
  // is watched, and a change to one fires the dependent source file's own
  // watcher. TypeScript then re-reads the dependent, and `readFile` serves it
  // with a trailing newline added or removed relative to the text TypeScript
  // last read, so the text differs and the builder re-emits and re-checks it
  // (PEP-067 Wave 1). Several changes before that read collapse into one
  // flip, so two read files changing together can't cancel out. The newline
  // moves no position and doesn't reach the emitted JavaScript.
  const sourceWatchers = new Map<string, ts.FileWatcherCallback>();
  const readFilesOf = new Map<string, Set<string>>();
  const watchedReadFiles = new Set<string>();
  const withNewline = new Set<string>();
  const changedSinceRead = new Set<string>();
  const onReadFileChanged = (readFile: string): void => {
    for (const [dependent, reads] of readFilesOf) {
      if (!reads.has(readFile)) continue;
      changedSinceRead.add(dependent);
      sourceWatchers.get(dependent)?.(dependent, ts.FileWatcherEventKind.Changed, new Date());
    }
  };
  // Stop polling files that no source reads any more.
  const unwatchUnreadFiles = (): void => {
    for (const readFile of watchedReadFiles) {
      if ([...readFilesOf.values()].some((r) => r.has(readFile))) continue;
      fs.unwatchFile(readFile);
      watchedReadFiles.delete(readFile);
    }
  };
  const recordReads = (fileName: string, reads: Set<string>): void => {
    const dependent = canonical(fileName);
    if (reads.size === 0) readFilesOf.delete(dependent);
    else readFilesOf.set(dependent, reads);
    unwatchUnreadFiles();
    for (const readFile of reads) {
      if (watchedReadFiles.has(readFile)) continue;
      watchedReadFiles.add(readFile);
      // Stat polling, not ts.sys.watchFile: it takes its baseline when the
      // watcher is created (here, right after the macro read the file), so a
      // change made straight after isn't lost while an event-based watcher
      // starts up. It also sees a missing file being created.
      fs.watchFile(readFile, { interval: 250 }, (curr, prev) => {
        if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) onReadFileChanged(readFile);
      });
    }
  };

  // Serve HKT-preprocessed text to the watch program, exactly as `build`
  // does — with the raw ts.sys, `F<A>` on a type parameter is TS2315 in watch.
  const watchSystem: ts.System = {
    ...ts.sys,
    watchFile: (fileName, callback, pollingInterval, options) => {
      sourceWatchers.set(canonical(fileName), callback);
      const watcher = ts.sys.watchFile!(fileName, callback, pollingInterval, options);
      return {
        close: () => {
          // The source left the program: its reads no longer count.
          sourceWatchers.delete(canonical(fileName));
          if (readFilesOf.delete(canonical(fileName))) unwatchUnreadFiles();
          watcher.close();
        },
      };
    },
    readFile: (fileName, encoding) => {
      const text = readPreprocessed(fileName, encoding);
      const key = canonical(fileName);
      if (changedSinceRead.delete(key)) {
        if (withNewline.has(key)) withNewline.delete(key);
        else withNewline.add(key);
      }
      return text !== undefined && withNewline.has(key) ? text + "\n" : text;
    },
  };
  function readPreprocessed(fileName: string, encoding?: string): string | undefined {
    const source = ts.sys.readFile(fileName, encoding);
    if (source === undefined) return undefined;
    const hkt = preprocessForProgram(fileName, source) ?? source;
    // Expression-position comprehensions, as `build` rewrites them
    // (comprehension-gate.ts).
    comprehensionRewrites.delete(canonical(fileName));
    if (!mayContainComprehension(hkt) || !/\.[jt]sx?$/.test(fileName)) return hkt;
    const scanFile = ts.createSourceFile(fileName, hkt, ts.ScriptTarget.Latest, false);
    if (!isComprehensionSyntaxActivatedIn(scanFile, undefined, options.verbose)) return hkt;
    const rewrite = rewriteComprehensions(hkt, fileName);
    if (!rewrite) return hkt;
    comprehensionRewrites.set(canonical(fileName), rewrite);
    return rewrite.source;
  }

  const host = ts.createWatchCompilerHost(
    configPath,
    {},
    watchSystem,
    ts.createEmitAndSemanticDiagnosticsBuilderProgram,
    (diagnostic) => {
      // Filter through diagnostic suppression rules before reporting. This
      // runs after emit; the transform leaves the program's own nodes intact
      // (audit/FABLE-AUDIT-2026-11.md F20 — it used to strip their positions,
      // and this caught the checker's "start < 0"), so the checker is safe.
      if (currentProgram && getDiagnosticSuppressionRules().length > 0) {
        const program = currentProgram;
        const filtered = filterDiagnostics(
          [diagnostic],
          program.getTypeChecker(),
          (fn) => program.getSourceFile(fn),
          { program },
          (hidden, rule) => suppressed.push({ diagnostic: hidden, rule })
        );
        if (filtered.length === 0) return;
      }
      // Reported after the emit, so the expansion's imports are known.
      const kept = withoutMacroReferencedImports([diagnostic], macroReferenced);
      if (kept.length === 0) return;
      for (const d of kept.slice(1)) {
        const extra = toWrittenPosition(d);
        if (extra) {
          printedTs.push(extra);
          report([extra]);
        }
      }
      diagnostic = kept[0];
      // Undefined for one on the comprehension preprocessor's own tag.
      const written = toWrittenPosition(diagnostic);
      if (written) {
        printedTs.push(written);
        report([written]);
      }
    },
    (diagnostic) => {
      // A cycle starts: "Starting compilation in watch mode..." (6031),
      // "File change detected. Starting incremental compilation..." (6032).
      if (diagnostic.code === 6031 || diagnostic.code === 6032) {
        reportedErrors = 0;
        suppressed = [];
        printedTs = [];
      }
      // TypeScript's summary, "Found N errors. Watching for file changes."
      // (6193 / 6194): replaced by the count of what was printed. It comes
      // after every diagnostic of the cycle, so the expanded check runs here.
      if (diagnostic.code === 6193 || diagnostic.code === 6194) {
        if (currentProgram) report(expandedCheck(currentProgram));
        const n = reportedErrors;
        reportedErrors = 0;
        console.log(`🧊 Found ${n} error${n === 1 ? "" : "s"}. Watching for file changes.`);
        return;
      }
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      console.log(`🧊 ${message}`);
    }
  );

  const origCreateProgram = host.createProgram;
  host.createProgram = (rootNames, opts, hostObj, oldProgram) => {
    if (options.verbose) {
      console.log("🧊 Recompiling...");
    }
    return origCreateProgram(rootNames, opts, hostObj, oldProgram);
  };

  const origAfterProgramCreate = host.afterProgramCreate;
  host.afterProgramCreate = (builderProgram) => {
    const program = builderProgram.getProgram();
    currentProgram = program;
    // Reuse transformer state across rebuilds for efficiency
    const macroFactory = macroTransformerFactory(
      program,
      {
        verbose: options.verbose,
      },
      transformerState
    );
    // The macros, recording per file what they read (see recordReads).
    const transformerFactory: ts.TransformerFactory<ts.SourceFile> = (context) => {
      const transform = macroFactory(context);
      return (sourceFile) => {
        const { result, files } = collectFileDependencies(() => transform(sourceFile));
        recordReads(sourceFile.fileName, files);
        return result;
      };
    };

    const origEmit = builderProgram.emit;
    builderProgram.emit = (
      targetSourceFile,
      writeFile,
      cancellationToken,
      emitOnlyDtsFiles,
      customTransformers
    ) => {
      const result = origEmit(targetSourceFile, writeFile, cancellationToken, emitOnlyDtsFiles, {
        ...customTransformers,
        before: [
          forgetExpansion,
          transformerFactory,
          captureExpandedSource(program, expandedSources, expandedMaps),
          captureMacroReferencedImports(program, macroReferenced),
          keepMacroReferencedImports(program),
          ...(customTransformers?.before ?? []),
        ],
      });
      // Macro diagnostics never reach `result.diagnostics` (TS drops what a
      // `before` transformer adds), so report them from the state's side
      // channel, with the comprehension preprocessor's own (TS9223) for the
      // program's rewritten files; the summary counts both.
      const rewritten = new Map(
        [...comprehensionRewrites].filter(([resolved]) => program.getSourceFile(resolved))
      );
      report(
        dedupeDiagnostics([
          ...preprocessorDiagnostics(
            rewritten,
            (resolved) => program.getSourceFile(resolved)?.fileName ?? resolved,
            originalFile
          ),
          ...transformerState.takeDiagnostics().flatMap((d) => toWrittenPosition(d) ?? []),
        ])
      );
      return result;
    };

    origAfterProgramCreate?.(builderProgram);
  };

  console.log("🧊 Starting watch mode...");
  ts.createWatchProgram(host);
}

/**
 * A syntax tree as plain JSON for `expand --ast`: each node's kind (and its
 * name), its own primitive fields (`escapedText`, `text`, operator tokens'
 * kinds, ...), and its syntactic children under the property that holds
 * them. Only children reached through `ts.forEachChild` are followed, so the
 * checker's and binder's back-pointers (`parent`, `flowNode`, `original`,
 * `symbol`, ...) are never visited: they are cyclic ("Converting circular
 * structure to JSON", review 7) and not part of the tree anyway.
 */
/** SyntaxKind names, preferring the real name over a `First*`/`Last*` range marker. */
const syntaxKindNames = (() => {
  const isMarker = (name: string) => /^(First|Last)[A-Z]/.test(name);
  const names = new Map<number, string>();
  for (const [name, value] of Object.entries(ts.SyntaxKind)) {
    if (typeof value !== "number") continue;
    const seen = names.get(value);
    if (seen === undefined || (isMarker(seen) && !isMarker(name))) names.set(value, name);
  }
  return names;
})();

function syntaxTreeToJson(node: ts.Node): unknown {
  const children = new Set<unknown>();
  ts.forEachChild(
    node,
    (child) => void children.add(child),
    (array) => void children.add(array)
  );
  const SKIP = new Set([
    "pos",
    "end",
    "flags",
    "parent",
    "id",
    "transformFlags",
    "modifierFlagsCache",
  ]);
  const out: Record<string, unknown> = {
    kind: node.kind,
    kindName: syntaxKindNames.get(node.kind) ?? ts.SyntaxKind[node.kind],
  };
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) out.text = ts.idText(node);
  // A source file's own fields are bookkeeping (and `text` is the source
  // BEFORE expansion); its name and its statements are the tree.
  if (ts.isSourceFile(node)) out.fileName = node.fileName;
  for (const [key, value] of Object.entries(node)) {
    if (SKIP.has(key)) continue;
    if (ts.isSourceFile(node) && !children.has(value)) continue;
    if (children.has(value)) {
      out[key] = Array.isArray(value)
        ? (value as readonly ts.Node[]).map(syntaxTreeToJson)
        : syntaxTreeToJson(value as ts.Node);
    } else if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      out[key] = value;
    }
  }
  return out;
}

function expand(options: CliOptions): void {
  if (!options.file) {
    console.error("Error: expand command requires a file argument");
    console.error("Usage: typesugar expand <file> [--diff] [--ast] [--js]");
    process.exit(1);
  }

  const filePath = path.resolve(options.file);

  if (!ts.sys.fileExists(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  const originalContent = ts.sys.readFile(filePath) ?? "";
  loadProjectConfig(options.project);

  // --ast option requires TypeScript AST output
  if (options.ast) {
    const config = readTsConfig(options.project);
    const compilerOptions: ts.CompilerOptions = {
      ...config.options,
      noEmit: true,
    };

    // VirtualCompilerHost preprocesses all files (including imports)
    const host = new VirtualCompilerHost({ compilerOptions });
    const program = ts.createProgram([filePath], compilerOptions, host);
    const sourceFile = program.getSourceFile(filePath);

    if (!sourceFile) {
      console.error(`Could not load source file: ${filePath}`);
      process.exit(1);
    }

    // Macro diagnostics (a macro package that could not be loaded, a macro
    // error) go to stderr; stdout stays the JSON tree.
    const macroDiagnostics: ts.Diagnostic[] = [];
    const transformerFactory = macroTransformerFactory(program, {
      verbose: options.verbose,
      onDiagnostic: (d) => macroDiagnostics.push(d),
    });

    const result = ts.transform(sourceFile, [transformerFactory]);
    const transformedSourceFile = result.transformed[0];
    reportDiagnostics(dedupeDiagnostics(macroDiagnostics));

    const ast = JSON.stringify(syntaxTreeToJson(transformedSourceFile), null, 2);
    console.log(ast);
    result.dispose();
    return;
  }

  // Use the project's tsconfig for full type resolution (needed for operator
  // rewriting, instance resolution, etc.) instead of minimal hardcoded options.
  const config = readTsConfig(options.project);
  const allFiles = [...config.fileNames];
  if (!allFiles.includes(filePath)) {
    allFiles.push(filePath);
  }

  const pipeline = new TransformationPipeline({ ...config.options, noEmit: true }, allFiles, {
    verbose: options.verbose,
    emitJs: options.js,
  });
  const result = pipeline.transform(filePath);

  // Report diagnostics
  if (result.diagnostics.length > 0) {
    for (const d of result.diagnostics) {
      const prefix = d.severity === "error" ? "error" : "warning";
      console.error(`${d.file}:${d.start}: ${prefix}: ${d.message}`);
    }
  }

  if (options.diff) {
    // Use formatExpansions for a clean focused diff
    const diffOutput = formatExpansions(result);
    console.log(diffOutput);
  } else if (options.js && result.js) {
    console.log(result.js);
  } else {
    console.log(result.code);
  }
}

/**
 * Transform a single file using the unplugin-style two-stage pipeline:
 * 1. Preprocess custom syntax (HKT F<_>, |>, ::, @instance, @typeclass)
 * 2. Run macro transformer
 *
 * Uses VirtualCompilerHost so ALL files in the program (including imports)
 * get preprocessed before the macro transformer sees them.
 */
function transformFile(
  filePath: string,
  config: ts.ParsedCommandLine,
  options: { verbose?: boolean }
): string {
  // VirtualCompilerHost preprocesses all files (including imports) on demand
  const host = new VirtualCompilerHost({
    compilerOptions: config.options,
  });

  const allFiles = [...config.fileNames];
  if (!allFiles.includes(filePath)) {
    allFiles.push(filePath);
  }

  let program = ts.createProgram(allFiles, config.options, host);
  // Expression-position comprehensions, as `build` rewrites them.
  const rewrites = rewriteProgramComprehensions(program, (f) => path.resolve(f), options.verbose);
  if ([...rewrites.values()].some((rw) => rw.source !== rw.original)) {
    for (const sf of program.getSourceFiles()) {
      const rw = rewrites.get(path.resolve(sf.fileName));
      if (rw) host.setContentOverride(sf.fileName, rw.source);
    }
    program = ts.createProgram(allFiles, config.options, host, program);
  }
  const sourceFile = program.getSourceFile(filePath);

  if (!sourceFile) {
    throw new Error(`Could not load source file: ${filePath}`);
  }

  if (options.verbose) {
    const preprocessed = host.hasPreprocessed(filePath);
    if (preprocessed) {
      console.log(`🧊 Preprocessed custom syntax in ${filePath}`);
    }
  }

  const transformerFactory = macroTransformerFactory(program, {
    verbose: options.verbose,
  });

  const result = ts.transform(sourceFile, [transformerFactory]);
  const transformedSourceFile = result.transformed[0];

  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
  const transformedCode = printer.printFile(transformedSourceFile as ts.SourceFile);

  result.dispose();

  return transformedCode;
}

async function run(options: CliOptions): Promise<void> {
  if (!options.file) {
    console.error("Error: run command requires a file argument");
    console.error("Usage: typesugar run <file>");
    process.exit(1);
  }

  const config = readTsConfig(options.project);
  const filePath = path.resolve(options.file);

  if (!ts.sys.fileExists(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  if (options.verbose) {
    console.log(`🧊 Running ${filePath}...`);
  }

  loadProjectConfig(options.project);
  if (options.cache) {
    // Initialize hasher for faster content hashing
    await initHasher();
  }

  // ONE type-aware pipeline (the project's tsconfig options, the project's
  // files plus the entry) expands the entry AND every user module it imports
  // (see the esbuild onLoad hook below) -- previously only the entry was
  // macro-expanded and imported modules shipped raw macro calls.
  const rootFiles = [...config.fileNames];
  if (!rootFiles.includes(filePath)) {
    rootFiles.push(filePath);
  }
  const pipeline = new TransformationPipeline(config.options, rootFiles, {
    verbose: options.verbose,
    ...(options.cache ? { diskCache: options.cache } : {}),
  });

  let macroErrorCount = 0;
  const expandForRun = (file: string): string => {
    const result = pipeline.transform(file);
    for (const d of result.diagnostics) {
      let loc = `${d.file}`;
      try {
        const text = result.original;
        const before = text.slice(0, d.start);
        const line = before.split("\n").length;
        const col = d.start - before.lastIndexOf("\n");
        loc = `${d.file}(${line},${col})`;
      } catch {
        // Fall back to the bare file name
      }
      const prefix = d.severity === "error" ? "error" : "warning";
      console.error(`${loc}: ${prefix}${d.code ? ` TS${d.code}` : ""}: ${d.message}`);
      if (d.severity === "error") macroErrorCount++;
    }
    return result.code;
  };

  const toJs = (file: string, code: string): string =>
    transpileExpanded(code, file, config.options, {
      sourceMap: false,
      jsx: file.endsWith(".tsx") ? ts.JsxEmit.ReactJSX : undefined,
    }).outputText;

  const jsCode = toJs(filePath, expandForRun(filePath));

  // Bundle with esbuild (handles TS transpilation and dependency resolution)
  const esbuild = await import("esbuild");
  const crypto = await import("crypto");
  const { spawn } = await import("child_process");

  const fileDir = path.dirname(filePath);
  const hash = crypto.createHash("md5").update(filePath).digest("hex").slice(0, 8);
  const tempInputFile = path.join(fileDir, `.typesugar-${hash}-input.mjs`);
  // Write bundled output inside the project tree (not os.tmpdir()) so that
  // Node's ESM resolution can find `typescript` in the project's node_modules.
  const cacheDir = path.join(fileDir, ".typesugar-cache");
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }
  const tempFile = path.join(cacheDir, `run-${hash}.mjs`);

  // Write transpiled JavaScript to temp file next to original (for import resolution)
  fs.writeFileSync(tempInputFile, jsCode);

  try {
    // Create an esbuild plugin to preprocess TypeScript files
    const preprocessPlugin = {
      name: "typesugar-preprocess",
      setup(build: {
        onLoad: (
          opts: { filter: RegExp },
          cb: (args: { path: string }) => Promise<{ contents: string; loader: "js" | "jsx" }>
        ) => void;
      }) {
        // Match .ts, .tsx files — preprocess HKT syntax then transpile to JS
        // so esbuild doesn't choke on namespaces/const enums
        build.onLoad({ filter: /\.tsx?$/ }, async (args: { path: string }) => {
          const isTsx = args.path.endsWith(".tsx");
          let code: string;
          if (pipeline.shouldTransform(args.path)) {
            // User module: full macro expansion, diagnostics reported.
            code = expandForRun(args.path);
          } else {
            // node_modules / .d.ts: HKT syntax only, as before.
            const source = await fs.promises.readFile(args.path, "utf-8");
            code = hasHKTPatterns(source)
              ? rewriteHKTTypeReferences(source, args.path).code
              : source;
          }
          return {
            contents: toJs(args.path, code),
            loader: isTsx ? ("jsx" as const) : ("js" as const),
          };
        });
      },
    };

    // Bundle with esbuild (resolves all imports relative to source location)
    await esbuild.build({
      entryPoints: [tempInputFile],
      bundle: true,
      format: "esm",
      platform: "node",
      // The bundle runs on this Node (engines: >=20), so target it: es2020
      // rejected top-level await, which an ESM entry may use.
      target: "node20",
      // A bundled CommonJS module's require() of a Node builtin goes through
      // esbuild's __require shim, which throws "Dynamic require of 'path' is
      // not supported" in an ESM bundle unless a `require` is in scope.
      banner: {
        js: 'import { createRequire as __typesugarCreateRequire } from "node:module";\nconst require = __typesugarCreateRequire(import.meta.url);',
      },
      outfile: tempFile,
      logLevel: options.verbose ? "info" : "silent",
      absWorkingDir: fileDir,
      plugins: [preprocessPlugin],
      external: ["typescript"],
    });
  } finally {
    // Clean up input file
    try {
      fs.unlinkSync(tempInputFile);
    } catch {
      // Ignore cleanup errors
    }
  }

  // Save caches for next run
  pipeline.cleanup();

  // Macro errors: do not execute code whose macros failed to expand (the
  // same rule as `build`, which exits non-zero on them).
  if (macroErrorCount > 0) {
    console.error(
      `\n🧊 Found ${macroErrorCount} macro error${macroErrorCount === 1 ? "" : "s"}; not running ${filePath}.`
    );
    try {
      fs.unlinkSync(tempFile);
    } catch {
      // Ignore cleanup errors
    }
    process.exit(1);
  }

  if (options.verbose) {
    console.log(`🧊 Wrote transpiled code to ${tempFile}`);
  }

  // Execute with node (ESM)
  const child = spawn("node", [tempFile], {
    stdio: "inherit",
    cwd: path.dirname(filePath),
  });

  child.on("close", (code, signal) => {
    // Clean up temp file
    try {
      fs.unlinkSync(tempFile);
    } catch {
      // Ignore cleanup errors
    }
    // A child killed by a signal has code === null: that is a failure, not
    // success. Use the shell convention 128 + signal number.
    if (code !== null) process.exit(code);
    const signum = signal ? os.constants.signals[signal] : undefined;
    process.exit(signum ? 128 + signum : 1);
  });

  child.on("error", (err) => {
    console.error("Failed to execute:", err);
    process.exit(1);
  });
}

/**
 * Recursively collect all .ts/.tsx files from the given sources (files or directories)
 */
function collectTypeScriptFiles(sources: string[]): string[] {
  const files: string[] = [];

  for (const source of sources) {
    const resolved = path.resolve(source);

    if (!fs.existsSync(resolved)) {
      console.error(`Warning: ${source} does not exist, skipping`);
      continue;
    }

    const stat = fs.statSync(resolved);

    if (stat.isFile()) {
      // Include .ts, .tsx, .js, .jsx files
      if (/\.[jt]sx?$/.test(resolved)) {
        files.push(resolved);
      }
    } else if (stat.isDirectory()) {
      const entries = fs.readdirSync(resolved, { withFileTypes: true });
      for (const entry of entries) {
        const entryPath = path.join(resolved, entry.name);
        if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")) {
          files.push(...collectTypeScriptFiles([entryPath]));
        } else if (entry.isFile() && /\.[jt]sx?$/.test(entry.name)) {
          files.push(entryPath);
        }
      }
    }
  }

  return files;
}

/**
 * Compute output path preserving directory structure relative to the source root
 */
function computeOutputPath(file: string, sources: string[], outDir: string): string {
  const resolvedFile = path.resolve(file);
  const resolvedOutDir = path.resolve(outDir);

  // Find which source this file belongs to
  for (const source of sources) {
    const resolvedSource = path.resolve(source);
    const sourceStat = fs.existsSync(resolvedSource) ? fs.statSync(resolvedSource) : null;

    if (sourceStat?.isDirectory()) {
      // File is under this source directory
      if (resolvedFile.startsWith(resolvedSource + path.sep)) {
        const relativePath = path.relative(resolvedSource, resolvedFile);
        return path.join(resolvedOutDir, relativePath);
      }
    } else if (sourceStat?.isFile()) {
      // Source is a file, put it directly in outDir
      if (resolvedFile === resolvedSource) {
        return path.join(resolvedOutDir, path.basename(file));
      }
    }
  }

  // Fallback: put file directly in outDir
  return path.join(resolvedOutDir, path.basename(file));
}

/**
 * Ensure directory exists (mkdir -p equivalent)
 */
function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Preprocess TypeScript files (custom syntax only, no macro expansion)
 */
function preprocessCommand(options: CliOptions): void {
  const sources = options.preprocessSources ?? ["src"];
  const outDir = options.outDir ?? ".typesugar";
  const inPlace = options.inPlace ?? false;

  const files = collectTypeScriptFiles(sources);

  if (files.length === 0) {
    console.error("No TypeScript files found in the specified sources");
    process.exit(1);
  }

  if (options.verbose) {
    console.log(`🧊 Found ${files.length} TypeScript files to preprocess`);
  }

  let processedCount = 0;
  let changedCount = 0;

  for (const file of files) {
    try {
      const source = fs.readFileSync(file, "utf-8");
      const result = hasHKTPatterns(source)
        ? rewriteHKTTypeReferences(source, file)
        : { code: source, changed: false, map: null };

      processedCount++;

      if (result.changed) {
        changedCount++;
        const outputPath = inPlace ? file : computeOutputPath(file, sources, outDir);
        ensureDir(path.dirname(outputPath));
        fs.writeFileSync(outputPath, result.code);

        // Write source map if available
        if (result.map) {
          fs.writeFileSync(outputPath + ".map", JSON.stringify(result.map));
        }

        if (options.verbose) {
          console.log(
            `  ✓ ${path.relative(process.cwd(), file)} → ${path.relative(process.cwd(), outputPath)}`
          );
        }
      } else if (!inPlace) {
        // Copy unchanged files to output directory
        const outputPath = computeOutputPath(file, sources, outDir);
        ensureDir(path.dirname(outputPath));
        fs.writeFileSync(outputPath, source);

        if (options.verbose) {
          console.log(`  → ${path.relative(process.cwd(), file)} (unchanged)`);
        }
      }
    } catch (err) {
      console.error(`Error processing ${file}:`, err);
    }
  }

  if (inPlace) {
    console.log(`✨ Preprocessed ${changedCount} of ${processedCount} files in place`);
  } else {
    console.log(`✨ Preprocessed ${processedCount} files to ${outDir} (${changedCount} changed)`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    printHelp();
    process.exit(0);
  }

  const options = parseArgs(args);

  switch (options.command) {
    case "build":
    case "check":
      build(options);
      break;
    case "watch":
      watch(options);
      break;
    case "expand":
      expand(options);
      break;
    case "run":
      await run(options);
      break;
    case "init": {
      const { runInit } = await import("./init.js");
      await runInit(options.verbose, {
        yes: options.yes,
        persona: options.persona,
        ai: options.ai,
      });
      break;
    }
    case "doctor": {
      const { runDoctor } = await import("./doctor.js");
      await runDoctor(options.verbose);
      break;
    }
    case "create": {
      const { runCreate } = await import("./create.js");
      await runCreate(options.createArgs ?? []);
      break;
    }
    case "preprocess":
      preprocessCommand(options);
      break;
    case "approve-macros": {
      const { runApproveMacros } = await import("./approve-macros.js");
      await runApproveMacros({
        project: options.project,
        yes: options.yes ?? false,
        verbose: options.verbose,
      });
      break;
    }
  }
}

main().catch((err) => {
  if (err instanceof UnapprovedMacroPackagesError) {
    console.error(err.message);
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});
