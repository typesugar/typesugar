/**
 * typesugar unplugin integration
 *
 * Universal plugin that works with Vite, Rollup, Webpack, esbuild, and Rspack.
 * Uses the unified TransformationPipeline from @typesugar/transformer for all
 * transformation logic.
 */

import * as ts from "typescript";
import * as fs from "fs";
import * as path from "path";
import { createUnplugin, type UnpluginBuildContext, type UnpluginFactory } from "unplugin";
import { createFilter } from "@rollup/pluginutils";
import {
  createPipeline,
  isRequiredGuardModule,
  type TransformationPipeline,
  type TransformResult,
} from "@typesugar/transformer";
import { computeCacheConfigKey, hashContent } from "@typesugar/transformer/cache";
import {
  assertSupportedTypeScript,
  config as typesugarConfig,
  typeScriptParentheses,
} from "@typesugar/core";
import remapping, { type SourceMapInput } from "@ampproject/remapping";

export interface TypesugarPluginOptions {
  /** Path to tsconfig.json, relative to the project root (default: searched for upward from it) */
  tsconfig?: string;

  /**
   * Files to transform: a RegExp, a glob, or an array of either (default:
   * `/\.[cm]?[jt]sx?$/`). Globs use picomatch syntax and are matched against the
   * absolute module path; a relative glob (`"src/**\/*.ts"`) is resolved
   * against the project root (Vite's `root`, esbuild's `absWorkingDir`,
   * webpack's or Rspack's `context`, else the working directory),
   * and one starting with `**` matches anywhere.
   */
  include?: RegExp | string | Array<RegExp | string>;

  /**
   * Files to skip, in the same forms as `include`. Files under
   * `node_modules` are always skipped too, unless an `include` pattern
   * names `node_modules` explicitly.
   */
  exclude?: RegExp | string | Array<RegExp | string>;

  /** Enable verbose logging */
  verbose?: boolean;

  /** Enable disk-backed transform cache */
  diskCache?: boolean | string;

  /**
   * Enable strict mode — typecheck expanded output at build end.
   *
   * - `true`: Full typecheck of all files on every build
   * - `"incremental"`: Only typecheck files whose macro output changed
   *   (+ their dependents). All files on the first build, and when a file came or went.
   * - `false` / `undefined`: No strict typecheck
   */
  strict?: boolean | "incremental";

  /**
   * Conditions for `cfg()` / `@cfgAttr` conditional compilation, e.g.
   * `{ debug: true, platform: "node" }`. Same as the `cfgConfig` key of the
   * tsconfig transformer plugin entry.
   */
  cfgConfig?: Record<string, unknown>;
}

function findTsConfig(cwd: string, explicit?: string): string {
  if (explicit) {
    return path.resolve(cwd, explicit);
  }

  const found = ts.findConfigFile(cwd, ts.sys.fileExists, "tsconfig.json");
  if (!found) {
    throw new Error(
      `[typesugar] Could not find tsconfig.json from ${cwd}. ` +
        `Pass the tsconfig option to specify the path explicitly.`
    );
  }
  return found;
}

/** `configPath` and every tsconfig it extends. */
function configFilesOf(configPath: string): string[] {
  // The parser below throws a TypeError for a missing file; createPipeline names it.
  if (!ts.sys.fileExists(configPath)) return [configPath];
  const source = ts.readJsonConfigFile(configPath, ts.sys.readFile);
  // Resolving `extends` fills in extendedSourceFiles; the file list isn't needed.
  const host = { ...ts.sys, readDirectory: () => [] };
  ts.parseJsonSourceFileConfigFileContent(source, host, path.dirname(configPath));
  return [configPath, ...(source.extendedSourceFiles ?? [])];
}

type RollupPlugin = NonNullable<import("unplugin").UnpluginOptions["rollup"]> & { name: string };

type FilterPattern = RegExp | string | Array<RegExp | string>;

const DEFAULT_INCLUDE = /\.[cm]?[jt]sx?$/;

/**
 * Declaration files hold no code for a macro to expand. tsdown's declaration
 * plugin hands the bundler a generated one per source file; none of them is on
 * disk or in the Program, so transforming them rebuilt the Program each time.
 */
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

/** The patterns as text (JSON would turn a RegExp into `{}`). */
function patternKey(pattern: FilterPattern | undefined): string[] {
  return [pattern ?? []].flat().map(String);
}

function realPath(dir: string): string {
  return fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
}

/** Whether any include pattern names node_modules (an explicit opt-in). */
function includesNodeModules(include: FilterPattern | undefined): boolean {
  if (include === undefined) return false;
  const list = Array.isArray(include) ? include : [include];
  return list.some((p) => (p instanceof RegExp ? p.source : p).includes("node_modules"));
}

/**
 * Build the include/exclude predicate: real glob semantics for strings
 * (docs review 2026-10: they used to be substring matches, so documented
 * values like `"**\/*.ts"` matched nothing and silently turned the plugin
 * off), RegExps as before, and node_modules excluded unless explicitly
 * included -- passing an `exclude` no longer drops that default.
 */
function createTransformFilter(
  include: FilterPattern | undefined,
  exclude: FilterPattern | undefined,
  root: string
): (id: string) => boolean {
  // An explicitly empty include list matches nothing (as it did before
  // globs). createFilter alone would read `[]` as "no include filter" and
  // accept every module, CSS and JSON included.
  if (Array.isArray(include) && include.length === 0) return () => false;
  // A bundler names a file by its real path or, when it keeps symlinks, by the
  // path through the root it was given.
  const roots = new Set([root, realPath(root)]);
  const included = Array.from(roots, (resolve) =>
    createFilter(include ?? DEFAULT_INCLUDE, undefined, { resolve })
  );
  const notExcluded = Array.from(roots, (resolve) => createFilter(undefined, exclude, { resolve }));
  const keepNodeModules = includesNodeModules(include);
  return (id) => {
    const normalizedId = id.replace(/\\/g, "/");
    // `(^|/)`: a relative id (`node_modules/x.js`) is under node_modules too.
    if (!keepNodeModules && /(^|\/)node_modules\//.test(normalizedId)) return false;
    if (DECLARATION_FILE.test(normalizedId)) return false;
    return included.some((f) => f(normalizedId)) && notExcluded.every((f) => f(normalizedId));
  };
}

/**
 * Determine whether the transpile step (emitJs) is needed for the given bundler.
 *
 * Bundlers that use esbuild/swc for TS→JS need pre-transpiled JavaScript because
 * they don't support namespaces, const enums, or declaration merging.
 * Webpack with ts-loader uses tsc which handles these constructs natively.
 */
function needsEmitJs(framework: string): boolean {
  switch (framework) {
    case "esbuild":
    case "vite": // Vite uses esbuild for TS transpilation
    case "rolldown": // Rolldown uses swc/oxc
    case "farm": // Farm uses swc
      return true;
    case "webpack": // May use ts-loader (tsc) — skip transpile by default
    case "rspack": // Rspack uses swc but has better TS support
      return false;
    case "rollup": // Rollup parses JavaScript only
    default:
      // For unknown bundlers, emit JS to be safe
      return true;
  }
}

/** A TypeScript file as JavaScript, for a bundler that can't parse types. */
function toJavaScript(code: string, file: string, options: ts.CompilerOptions) {
  // Without the project's `plugins`: a ts-patched TypeScript runs each
  // `{ "transform": ... }` entry in transpileModule too.
  const { plugins: _plugins, ...compilerOptions } = options;
  // TypeScript turns the imports and exports of a `.cts` file into CommonJS
  // whatever `module` says, and Rollup and Vite read only ES modules. Under a
  // `.ts` name, `Preserve` keeps the syntax the author wrote.
  const isCts = file.endsWith(".cts");
  const result = ts.transpileModule(code, {
    fileName: isCts ? file.replace(/\.cts$/, ".ts") : file,
    transformers: { after: [typeScriptParentheses()] },
    compilerOptions: {
      ...compilerOptions,
      module: isCts ? ts.ModuleKind.Preserve : ts.ModuleKind.ESNext,
      target: compilerOptions.target ?? ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.Preserve,
      sourceMap: true,
      inlineSourceMap: false,
      declaration: false,
      declarationMap: false,
      isolatedModules: false,
      // The bundler resolves the imports, and `./a.js` isn't on disk.
      rewriteRelativeImportExtensions: false,
    },
  });
  return {
    code: result.outputText.replace(/\n\/\/# sourceMappingURL=.*$/, ""),
    map: JSON.stringify({
      ...JSON.parse(result.sourceMapText!),
      sources: [path.basename(file)],
    }),
  };
}

function parses(parse: () => unknown): boolean {
  try {
    parse();
    return true;
  } catch {
    return false;
  }
}

/** Strip a bundler query/hash suffix (`/a.ts?v=123`, `/a.vue?vue&type=script`). */
function fileOf(id: string): string {
  const q = id.search(/[?#]/);
  return q === -1 ? id : id.slice(0, q);
}

/**
 * Vite and webpack queries that ask for something other than the module's code:
 * its text, URL or a worker constructor. The text the bundler passes for such an
 * id is not the file's source. (`?worker_file`, the worker's own code, is.)
 */
const ASSET_QUERY = /[?&](?:raw|url|worker|sharedworker)(?:[&=#]|$)/;

/** 1-based line / 0-based column of `pos` in `text` (Rollup/Vite `loc` convention). */
function lineColumn(text: string, pos: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < pos && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: pos - lineStart };
}

/** A pattern naming one source file the plugin handles: a valid glob as written. */
const SOURCE_FILE_PATTERN = /(?:^|\/)[^/.][^/]*\.[cm]?[jt]sx?$/;

/** Patterns already warned about in this process (warn once, not per plugin instance). */
const warnedPlainPatterns = new Set<string>();

/**
 * The glob a substring-era pattern most likely meant: `tests` ->
 * `**\/tests/**`, `packages/core` -> `packages/core/**`, `.spec.` ->
 * `**\/*.spec.*`.
 */
function suggestGlob(pattern: string): string {
  if (pattern.includes("/")) return `${pattern.replace(/\/+$/, "")}/**`;
  if (pattern.includes(".")) return `**/*${pattern}*`;
  return `**/${pattern}/**`;
}

/**
 * include/exclude strings used to be substring matches; they are globs now,
 * so an old config like `exclude: ["tests"]` silently stops matching. Warn
 * (once per pattern) about any string with no glob metacharacters that is not
 * an absolute path, since that is almost always a substring-era pattern. A
 * source file (`src/main.ts`, `setup.ts`) is not: as a glob it matches that
 * file, and `src/main.ts/**` would match nothing. A dotted directory name
 * (`node_modules/lodash.merge`) still warns.
 */
function warnAboutPlainPatterns(...patterns: Array<FilterPattern | undefined>): void {
  for (const pattern of patterns) {
    if (pattern === undefined) continue;
    for (const p of Array.isArray(pattern) ? pattern : [pattern]) {
      if (typeof p !== "string" || p === "") continue;
      if (/[*?[\]{}!]/.test(p)) continue;
      if (path.isAbsolute(p) || path.win32.isAbsolute(p)) continue;
      if (SOURCE_FILE_PATTERN.test(p)) continue;
      if (warnedPlainPatterns.has(p)) continue;
      warnedPlainPatterns.add(p);
      console.warn(
        `[typesugar] include/exclude pattern "${p}" is now matched as a glob ` +
          `(substring matching was removed). Did you mean "${suggestGlob(p)}"?`
      );
    }
  }
}

/**
 * Re-run the transform when `file` changes. A macro can depend on a file that
 * doesn't exist yet (a config it looked for). webpack and Rspack rebuild
 * without end while a file dependency is missing, and have a separate list
 * for those.
 */
function watch(context: UnpluginBuildContext | undefined, file: string): void {
  const native = context?.getNativeBuildContext?.();
  if (native && "loaderContext" in native && native.loaderContext && !fs.existsSync(file)) {
    native.loaderContext.addMissingDependency(file);
  } else {
    context?.addWatchFile?.(file);
  }
}

/**
 * Run the loader again in every build: the result rests on something that webpack and
 * Rspack don't look at. typesugar's own cache says whether it is still the same.
 */
function neverKeep(context: UnpluginBuildContext | undefined): void {
  const native = context?.getNativeBuildContext?.();
  if (native && "loaderContext" in native) native.loaderContext?.cacheable?.(false);
}

export const unpluginFactory: UnpluginFactory<TypesugarPluginOptions | undefined> = (
  options = {},
  meta
) => {
  // Reject an unsupported TypeScript at plugin creation (config load), not
  // mid-build. Memoized.
  assertSupportedTypeScript(ts);
  warnAboutPlainPatterns(options?.include, options?.exclude);
  /**
   * One pipeline per version of the source the bundler hands us. Earlier
   * plugins in the chain may already have rewritten a file, so a pipeline
   * transforms THAT text, not the file on disk (review #20); `code` is the
   * latest text it was given per file. Usually there is one view. Several
   * builds can share this plugin instance and see different code for the same
   * file: tsdown runs its ESM and CJS builds through one instance, and with
   * `dts: { emitDtsOnly: true }` one of them gets each file's source and the
   * other a stub (`export {}`) under the same id. With one text per file, each
   * switch rebuilt the Program, and in between a file's expansion saw the
   * other build's stubs (remeda case study F4). Nothing in a transform call
   * says which build it belongs to (tsdown gives every call a new context),
   * so a file whose text differs from what a view already transformed goes to
   * another view, where it is new.
   */
  interface View {
    pipeline: TransformationPipeline;
    code: Map<string, string>;
    /** Whether any text this view holds differs from the file on disk. */
    rewritten: boolean;
  }
  const views: View[] = [];
  /** Each view holds a Program; beyond this, the last view is rebuilt instead. */
  const MAX_VIEWS = 2;
  let warnedTooManyViews = false;
  /** Error from creating the pipeline; reported (fatally) by buildStart/transform. */
  let setupError: unknown;
  /** The config files the views were created from, with the text each had. */
  const configTexts = new Map<string, string | undefined>();
  /** Whether the config files have been read before. */
  let reloading = false;
  /**
   * Vite: the last edit of each file, and the files that it may change. Vite asks for each environment,
   * and about files that are saved together in turns.
   */
  const edits = new Map<string, { timestamp: number; dependents: ReadonlySet<string> }>();
  /** Is this Vite's dev server? */
  let isDevServer = false;
  /** Rollup: the text of each TypeScript file that had nothing to expand. */
  const unexpanded = new Map<string, string>();
  /** The results of each view that still held when this build first asked. */
  let current: ReadonlyArray<ReadonlyMap<string, TransformResult>> | undefined;
  /**
   * Rollup's watch, and `vite build --watch`, keep a module whose text and watched files are the
   * same. Its result can rest on more: what other files import, or a package that wasn't there. The
   * module can also have an older result than the pipeline: after a build that failed, it is the one
   * of the last build that didn't. So a module says in its `meta` what it was given.
   */
  const shouldTransformCachedModule = (module: {
    id: string;
    meta: Record<string, unknown>;
  }): true | null => {
    if (!includes(module.id)) return null; // Null asks the next plugin.
    current ??= views.map((view) => view.pipeline.currentResults());
    const file = path.normalize(fileOf(module.id));
    return current.some((results) => hasOutput(module, results.get(file))) ? null : true;
  };
  const verbose = options?.verbose ?? false;
  const framework: string = meta?.framework ?? "unknown";
  const emitJs = needsEmitJs(framework);
  const isWebpack = framework === "webpack" || framework === "rspack";
  /** Project root: the bundler's own setting when it has one, else process.cwd(). */
  let root = process.cwd();
  /** The working directory of the esbuild builds that use this plugin object. */
  let esbuildRoot: string | undefined;
  /** include/exclude predicate, rebuilt if the root changes. */
  let transformFilter: { root: string; test: (id: string) => boolean } | undefined;

  function recordConfigFile(file: string): void {
    configTexts.set(path.normalize(file), ts.sys.readFile(file));
  }

  /** Drop every view, so that the next transform reads the config files again. */
  function reset(): void {
    for (const view of views) view.pipeline.cleanup();
    views.length = 0;
    configTexts.clear();
    setupError = undefined;
    reloading = true;
  }

  function createView(): View | undefined {
    if (setupError) return undefined;
    try {
      const configPath = findTsConfig(root, options?.tsconfig);
      // Before createPipeline: a config that doesn't load is watched as well.
      if (views.length === 0) configFilesOf(configPath).forEach(recordConfigFile);
      const code = new Map<string, string>();
      const pipeline = createPipeline(configPath, {
        verbose,
        diskCache: options?.diskCache,
        // The bundler has all of its modules too, and transforms one that isn't kept here again.
        maxCacheSize: Infinity,
        strict: options?.strict,
        emitJs,
        transformerConfig: { cfgConfig: options?.cfgConfig, warnMissingGuard: true },
        readFile: (f) => code.get(path.normalize(f)) ?? ts.sys.readFile(f),
      });
      // createPipeline loads the project's typesugar config and leaves it current.
      const loadError = typesugarConfig.getLoadError();
      const typesugarConfigPath = typesugarConfig.getConfigFilePath() ?? loadError?.filepath;
      if (views.length === 0 && typesugarConfigPath) recordConfigFile(typesugarConfigPath);
      // The defaults stand in for a config that doesn't load. In the first build a
      // warning says so; a rebuild would change its output halfway through an edit.
      if (reloading && loadError?.filepath) {
        pipeline.cleanup();
        throw new Error(`${loadError.filepath} did not load: ${loadError.message}`);
      }
      if (verbose) {
        console.log(`[typesugar] Loaded config from ${configPath}`);
        console.log(`[typesugar] Program has ${pipeline.getFileNames().length} files`);
        console.log(`[typesugar] Framework: ${framework}, emitJs: ${emitJs}`);
      }
      const view: View = { pipeline, code, rewritten: false };
      views.push(view);
      return view;
    } catch (error) {
      setupError = error;
      return undefined;
    }
  }

  function ensurePipeline(): TransformationPipeline | undefined {
    return (views[0] ?? createView())?.pipeline;
  }

  /** The view that transforms `code` for `file`, updated to read it. */
  function viewFor(file: string, code: string): View | undefined {
    // A view that already reads this text: nothing to rebuild.
    const same = views.find((v) => v.code.get(file) === code);
    if (same) return same;
    // A view that hasn't seen the file reads it from disk. On first sight,
    // code that is still what's on disk is what the pipeline already reads:
    // invalidating it would drop the Program and rebuild it once per module
    // (neverthrow case study F3).
    //
    // Among views that haven't seen the file, prefer one whose texts are
    // like this one: rewritten (a stub, another plugin's output) if this text
    // differs from disk, else one that still reads only what's on disk. That
    // keeps a build's files together when the other build sends a file first.
    // (Only once both views exist: until then there is one view to choose.)
    const onDisk = code === ts.sys.readFile(file);
    const unseen = views.filter((v) => !v.code.has(file));
    let view: View | undefined = unseen.find((v) => v.rewritten === !onDisk) ?? unseen[0];
    if (!view && views.length < MAX_VIEWS) view = createView();
    if (view) {
      view.code.set(file, code);
      if (!onDisk) {
        view.rewritten = true;
        view.pipeline.invalidate(file);
      }
      return view;
    }
    // Every view has another text for this file: an edit nothing reported,
    // or more builds than views. Rebuild the last view, as before views.
    view = views[views.length - 1];
    if (!warnedTooManyViews) {
      warnedTooManyViews = true;
      console.warn(
        `[typesugar] ${file} arrived with more than ${MAX_VIEWS} different texts without a ` +
          `file change being reported; typesugar rebuilds its TypeScript Program each time ` +
          `this happens, which slows the build.`
      );
    }
    view.code.set(file, code);
    if (code !== ts.sys.readFile(file)) view.rewritten = true;
    view.pipeline.invalidate(file);
    return view;
  }

  /** A file changed on disk: every view reads it again. */
  function fileChanged(file: string): Set<string> {
    const dependents = new Set<string>();
    if (configTexts.has(file)) {
      reset();
      return dependents;
    }
    for (const view of views) {
      view.code.delete(file);
      view.pipeline.invalidate(file);
      for (const dep of view.pipeline.getDependents(file)) dependents.add(dep);
    }
    return dependents;
  }

  /**
   * Vite: `modules`, those of a file that changed, with those that have another output now (a
   * derive/reflect macro reads the types of another file). Vite keeps the old transform of a file that
   * imports the changed one statically, unless a hook names it. One whose output is the same isn't
   * named: where nothing accepts its update, the browser loads the whole page again.
   */
  function withDependents<M extends ViteModule>(
    { file, timestamp, modules }: { file: string; timestamp: number; modules: readonly M[] },
    graph: ModuleGraph<M>
  ): M[] | undefined {
    let edit = edits.get(file);
    if (edit?.timestamp !== timestamp) {
      edit = { timestamp, dependents: fileChanged(path.normalize(file)) };
      edits.set(file, edit);
    }
    const isOutdated = (dep: string, module: M): boolean =>
      includes(module.id ?? dep) &&
      !views.some((view) => view.code.has(dep) && hasOutput(module.info, tryTransform(view, dep)));
    const outdated = [...edit.dependents].flatMap((dep) =>
      [...(graph.getModulesByFile(dep.split(path.sep).join("/")) ?? [])].filter((module) =>
        isOutdated(dep, module)
      )
    );
    return outdated.length > 0 ? [...new Set([...modules, ...outdated])] : undefined;
  }

  /** The result is kept for when the module is asked for, which also reports what goes wrong. */
  function tryTransform({ pipeline }: View, file: string): TransformResult | undefined {
    try {
      return pipeline.transform(file);
    } catch {
      return undefined;
    }
  }

  /** Handle the edits since the last build, for a bundler that doesn't report them. */
  function findChangedFiles(): void {
    const files = new Set(views.flatMap((view) => [...view.code.keys()]));
    for (const file of files) {
      const onDisk = ts.sys.readFile(file);
      if (views.some((view) => view.code.has(file) && view.code.get(file) !== onDisk)) {
        fileChanged(file);
      }
    }
  }

  /** Does the plugin transform this module? */
  function includes(id: string): boolean {
    if (transformFilter?.root !== root) {
      transformFilter = {
        root,
        test: createTransformFilter(options?.include, options?.exclude, root),
      };
    }
    return !ASSET_QUERY.test(id) && transformFilter.test(fileOf(id));
  }

  return {
    name: "typesugar",
    enforce: "pre",

    esbuild: {
      config(buildOptions) {
        const dir = buildOptions.absWorkingDir ?? process.cwd();
        // One plugin object has one root and one Program, and esbuild shares it
        // between every build that lists it.
        if (esbuildRoot !== undefined && realPath(esbuildRoot) !== realPath(dir)) {
          throw new Error(
            `[typesugar] one plugin object can't serve builds with different working directories ` +
              `(${esbuildRoot} and ${dir}). Call typesugar() once for each build.`
          );
        }
        root = esbuildRoot = dir;
      },
    },

    webpack(compiler) {
      root = compiler.context;
      // webpack's filesystem cache keeps transformed modules between runs and
      // can't see what else decides a transform's result.
      const cache = compiler.options.cache;
      if (typeof cache !== "object" || cache?.type !== "filesystem") return;
      const key = computeCacheConfigKey({
        cfgConfig: options?.cfgConfig,
        extra: {
          tsconfig: options?.tsconfig,
          include: patternKey(options?.include),
          exclude: patternKey(options?.exclude),
          // A project that doesn't load says so on its first file.
          project: ensurePipeline()?.getCacheKey(),
        },
      });
      cache.version = `${cache.version ?? ""}|typesugar:${key}`;
    },

    rollup: {
      shouldTransformCachedModule,
      // Rollup parses only JavaScript. This runs after every other plugin's
      // transform, so a TypeScript plugin still gets the types to check.
      options(inputOptions) {
        const removeTypes: RollupPlugin = {
          name: "typesugar:remove-types",
          transform: {
            order: "post",
            handler(code, id) {
              const file = path.normalize(fileOf(id));
              const written = unexpanded.get(file);
              if (written === undefined || ASSET_QUERY.test(id)) return null;
              if (code !== written && parses(() => this.parse(code))) return null;
              const compilerOptions = ensurePipeline()?.getCompilerOptions() ?? {};
              return toJavaScript(code, file, compilerOptions);
            },
          },
        };
        return { ...inputOptions, plugins: [inputOptions.plugins, removeTypes].flat() };
      },
    },

    rspack(compiler) {
      root = compiler.context;
    },

    vite: {
      shouldTransformCachedModule,
      configResolved(config) {
        if (config.root) root = config.root;
        isDevServer = config.command === "serve";
      },
      // Vitest 5 keeps transformed modules on disk, keyed by the module's own
      // text. The output also depends on the types of other files and on
      // typesugar's config, so a kept module goes stale: a derived `Eq` would
      // miss a field added in the file that declares the type. `false` keeps a
      // module out of that cache. Vitest 4 has the hook under its older name.
      ...({
        configureVitest(vitest: VitestPluginContext) {
          const define =
            vitest.defineCacheKeyGenerator ?? vitest.experimental_defineCacheKeyGenerator;
          define?.(({ id }) => (includes(id) ? false : undefined));
        },
      } as object),
      // Vite's dependency pre-scan reads each file as written, before any
      // transform, so it meets `import "typesugar/required"` in files that
      // will be transformed. Skip it there, and only there: in the build
      // itself the unresolvable import is what reports an untransformed file.
      resolveId(id, _importer, resolveOptions) {
        const scan = (resolveOptions as { scan?: boolean } | undefined)?.scan;
        return scan && isRequiredGuardModule(id) ? { id, external: true } : null;
      },
      // From Vite 6, for each environment. It is also called for a file that came or went. The types
      // here are Vite 5's.
      ...({
        hotUpdate(
          this: { environment: { moduleGraph: ModuleGraph } },
          context: { file: string; timestamp: number; modules: readonly ViteModule[] }
        ) {
          return withDependents(context, this.environment.moduleGraph);
        },
      } as object),
      // Vite 5
      handleHotUpdate(context) {
        return withDependents(context, context.server.moduleGraph);
      },
    },

    buildStart() {
      current = undefined;
      const configChanged = [...configTexts].some(([f, text]) => ts.sys.readFile(f) !== text);
      if (setupError || configChanged) reset();
      // unplugin has no watchChange for esbuild. esbuild reads each file from
      // disk, so a text that differs from disk is one that has been edited.
      if (framework === "esbuild") findChangedFiles();
      ensurePipeline();
      if (setupError) {
        // Fail the build visibly: continuing would ship raw, unexpanded
        // macro source (review #6).
        console.error(
          `[typesugar] failed to initialise: ${setupError instanceof Error ? setupError.message : String(setupError)}`
        );
        const error = setupError instanceof Error ? setupError : new Error(String(setupError));
        const native = this?.getNativeBuildContext?.();
        const inWebpack = native?.framework === "webpack" || native?.framework === "rspack";
        if (inWebpack && native.compiler.watchMode) {
          // A throw here ends webpack's watch. An error in the compilation
          // fails this build, and the next edit starts another.
          for (const configFile of configTexts.keys()) this.addWatchFile(configFile);
          native.compilation?.errors.push(error as never);
          return;
        }
        throw error;
      }
    },

    transformInclude: includes,

    transform(code, id) {
      if (typeof code !== "string") return null;
      const file = path.normalize(fileOf(id));
      const view = ensurePipeline() && viewFor(file, code);
      if (!view) {
        const msg = `[typesugar] failed to initialise: ${setupError instanceof Error ? setupError.message : String(setupError)}`;
        if (framework === "esbuild") {
          // esbuild watches the files a transform names, and not those of one
          // that throws.
          for (const configFile of configTexts.keys()) this.addWatchFile(configFile);
          this.error(msg);
          return null;
        }
        if (!isWebpack) this?.error?.(msg);
        throw new Error(msg);
      }

      for (const configFile of configTexts.keys()) this?.addWatchFile?.(configFile);
      const result = view.pipeline.transform(file);
      if (isWebpack) {
        for (const macroFile of result.macroFiles ?? []) watch(this, macroFile);
        for (const missing of view.pipeline.missingFilesOf(file)) watch(this, missing);
        if (result.restsOnMoreThanFiles) neverKeep(this);
      }

      // Re-run when anything this file's expansion depends on changes.
      for (const dep of result.dependencies ?? []) {
        watch(this, dep);
      }

      // Report macro diagnostics through the bundler (review #6): errors
      // fail the build, warnings are shown. A pipeline crash ("Transform
      // failed", including UnapprovedMacroPackagesError) is an error too --
      // it used to return unchanged code, shipping raw macro source.
      const at = (d: { start: number }) => ({
        ...lineColumn(result.original || code, d.start),
        file,
      });
      // Macro diagnostics from the pipeline already carry the prefix.
      const text = (d: { message: string }) =>
        d.message.startsWith("[typesugar]") ? d.message : `[typesugar] ${d.message}`;
      const located = (d: { start: number; message: string }) =>
        `${file}:${at(d).line}:${at(d).column + 1}: ${text(d)}`;

      for (const d of result.diagnostics) {
        if (d.severity !== "warning") continue;
        // unplugin's webpack context keeps only the message.
        const message = isWebpack ? located(d) : text(d);
        this?.warn?.({ id: file, message, loc: at(d), plugin: "typesugar" });
      }
      const errors = result.diagnostics.filter((d) => d.severity === "error");
      if (errors.length > 0 && framework === "esbuild") {
        // Here this.error() records an error and returns, and a throw would
        // replace what it recorded.
        for (const d of errors) {
          this.error({ id: file, message: text(d), loc: at(d), plugin: "typesugar" });
        }
        return null;
      }
      if (errors.length > 0) {
        if (isDevServer) {
          // Vite takes no `meta` from a transform that throws. With that of the last one that worked, the
          // edit that undoes the error would seem to change nothing.
          const info = (this as Partial<ViteContext>).getModuleInfo?.(id);
          if (info) info.meta = { ...info.meta, typesugar: outputHash(result) };
        }
        const message = errors.map(located).join("\n");
        // this.error() throws in Rollup and Vite. In webpack it records an
        // error and returns, and the throw below would report it again.
        if (!isWebpack) {
          this?.error?.({ id: file, message, loc: at(errors[0]), plugin: "typesugar" });
        }
        throw new Error(message);
      }

      const given =
        framework === "rollup" || framework === "vite"
          ? { meta: { typesugar: outputHash(result) } }
          : undefined;
      // Only return if the code actually changed
      if (!result.changed) {
        if (framework === "rollup" && /\.[cm]?tsx?$/.test(file)) unexpanded.set(file, code);
        // unplugin's type asks for `code`. Rollup and Vite take a `meta` alone.
        return (given ?? null) as null;
      }
      unexpanded.delete(file);

      if (verbose) {
        console.log(`[typesugar] Transformed ${file} (${result.code.length} chars)`);
      }

      const compilerOptions = view.pipeline.getCompilerOptions();
      const isCts = file.endsWith(".cts");
      if (emitJs && (isCts || compilerOptions.rewriteRelativeImportExtensions)) {
        const js = toJavaScript(result.code, file, compilerOptions);
        const maps = result.sourceMap ? [js.map, result.sourceMap] : [js.map];
        const map = remapping(maps as SourceMapInput[], () => null).toString();
        return { code: js.code, map, ...given };
      }
      return {
        code: result.js ?? result.code,
        map: result.jsSourceMap ?? result.sourceMap,
        ...given,
      };
    },

    // File watcher integration for cache invalidation
    watchChange(id) {
      const file = path.normalize(fileOf(id));
      fileChanged(file);
      if (verbose) {
        console.log(`[typesugar] Invalidated cache for ${file}`);
      }
    },

    // Cleanup at end of build: save caches, print profiling report, run strict typecheck
    buildEnd(buildError?: unknown) {
      const pipeline = views[0]?.pipeline;
      if (!pipeline) return;
      let strictErrors: string | undefined;
      try {
        // Strict mode: type errors in the expanded output fail the build
        // (docs review 2026-10: they used to be console.error'd only, so a CI
        // gate built on `strict: true` passed with type errors). It checks the
        // first view only: in tsdown's declaration-only step another view holds
        // stubs, and checking it would report the stubs' missing exports.
        // Rollup and Vite pass the error of a build that failed already.
        if (options?.strict && !buildError) {
          const diagnostics = pipeline
            .strictTypecheck()
            .filter((d) => d.category === ts.DiagnosticCategory.Error);
          if (diagnostics.length > 0) {
            const lines = diagnostics.map((diag) => {
              const file = diag.file?.fileName ?? "<unknown>";
              const msg = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
              const pos =
                diag.file && diag.start !== undefined
                  ? diag.file.getLineAndCharacterOfPosition(diag.start)
                  : undefined;
              const loc = pos ? `:${pos.line + 1}:${pos.character + 1}` : "";
              return `  ${file}${loc}: ${msg}`;
            });
            strictErrors =
              `[typesugar] Strict mode found ${diagnostics.length} type error(s) in expanded output:\n` +
              lines.join("\n");
          }
        }
      } finally {
        for (const view of views) view.pipeline.cleanup();
      }
      if (strictErrors) {
        // Rollup/Vite's buildEnd context has error(), which throws; other
        // bundlers fail the build on the thrown error (webpack: emit hook
        // rejection, esbuild: onEnd error).
        (this as { error?: (message: string) => void } | undefined)?.error?.(strictErrors);
        throw new Error(strictErrors);
      }
    },
  };
};

/** What a module is given for `result`: its output, or its errors. */
const outputHash = ({ js, code, diagnostics }: TransformResult): string =>
  hashContent(
    [js ?? code, ...diagnostics.filter((d) => d.severity === "error").map((d) => d.message)].join(
      "\0"
    )
  );

/** Was a module with this `meta` given what `result` would give it? */
const hasOutput = (
  info: { readonly meta: Record<string, unknown> } | undefined,
  result: TransformResult | undefined
): boolean => !!result && info?.meta.typesugar === outputHash(result);

/** The part of the context of Vite's `transform` used here. */
interface ViteContext {
  getModuleInfo(id: string): { meta: Record<string, unknown> } | null;
}

/** The part of Vite's modules used here. */
interface ViteModule {
  readonly id: string | null;
  readonly info?: { readonly meta: Record<string, unknown> };
}

/** The part of Vite's module graph used here. */
interface ModuleGraph<M extends ViteModule = ViteModule> {
  getModulesByFile(file: string): Set<M> | undefined;
}

/** The part of Vitest's `configureVitest` context used here; the plugin doesn't depend on Vitest. */
interface VitestPluginContext {
  defineCacheKeyGenerator?: DefineCacheKey;
  experimental_defineCacheKeyGenerator?: DefineCacheKey;
}
type DefineCacheKey = (key: (module: { id: string }) => string | false | undefined) => void;

export const unplugin = /*#__PURE__*/ createUnplugin(unpluginFactory);
