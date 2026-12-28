/**
 * Test helper: run source through the REAL typesugar transformer (built dist,
 * with the @typesugar/sql macros auto-loaded from the user's import), then
 * transpile and EXECUTE the output. `@typesugar/sql` imports in the output are
 * bound to this package's src runtime.
 */
import * as path from "path";
import { fileURLToPath } from "url";
import * as ts from "typescript";
import { TransformationPipeline } from "@typesugar/transformer";
import * as runtime from "../src/index.js";

export interface Expanded {
  code: string;
  errors: string[];
  warnings: string[];
}

/** A file path under this package so `@typesugar/sql` resolves to the workspace package. */
const VIRTUAL_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "__virtual_input__.ts"
);

/** One pipeline per strictness, reused: only the virtual file is re-parsed. */
const pipelines = new Map<boolean, TransformationPipeline>();
let currentCode = "";
/** Extra virtual files, by absolute path. A pipeline made for a case with some is not shared. */
type Files = Readonly<Record<string, string>>;

function pipelineFor(strict: boolean, file: string, files?: Files): TransformationPipeline {
  const extra = files ?? {};
  let p = files ? undefined : pipelines.get(strict);
  if (!p) {
    p = new TransformationPipeline(
      {
        target: ts.ScriptTarget.Latest,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        esModuleInterop: true,
        strict,
        noImplicitAny: false,
        skipLibCheck: true,
        skipDefaultLibCheck: true,
        types: ["node"],
      },
      [file],
      {
        readFile: (f) => (f === file ? currentCode : (extra[f] ?? ts.sys.readFile(f))),
        fileExists: (f) => f === file || f in extra || ts.sys.fileExists(f),
      }
    );
    if (!files) pipelines.set(strict, p);
  }
  return p;
}

/** `file` is where `code` is, for a case with `files` that isn't to be in this package. */
export function expand(
  code: string,
  opts: { strict?: boolean } & ({ files?: undefined } | { files: Files; file?: string }) = {}
): Expanded {
  currentCode = code;
  const file = (opts.files && opts.file) ?? VIRTUAL_FILE;
  const pipeline = pipelineFor(opts.strict ?? false, file, opts.files);
  pipeline.invalidate(file);
  const result = pipeline.transform(file);
  const diags = result.diagnostics ?? [];
  return {
    code: result.code,
    errors: diags.filter((d) => d.severity === "error").map((d) => d.message),
    warnings: diags.filter((d) => d.severity === "warning").map((d) => d.message),
  };
}

/**
 * Transpile expanded TS to CommonJS and evaluate it (as an async function body,
 * so top-level `await` works). `globals` are injected as free variables, and
 * `modules` are what it may import besides `@typesugar/sql`.
 * Resolves to the module's exports.
 */
export async function execute(
  tsCode: string,
  globals: Record<string, unknown> = {},
  modules: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const js = ts.transpileModule(tsCode, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const req = (id: string): unknown => {
    if (id === "@typesugar/sql") return runtime;
    if (id in modules) return modules[id];
    throw new Error(`unexpected import in expanded output: ${id}`);
  };
  const names = Object.keys(globals);
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
    ...args: string[]
  ) => (...args: unknown[]) => Promise<void>;
  const fn = new AsyncFunction("exports", "require", ...names, js);
  await fn(exports, req, ...names.map((n) => globals[n]));
  return exports;
}

/** expand + assert no errors + execute. */
export async function expandAndRun(
  code: string,
  opts: {
    strict?: boolean;
    globals?: Record<string, unknown>;
    modules?: Record<string, unknown>;
  } = {}
): Promise<{ exports: Record<string, unknown>; expanded: Expanded }> {
  const expanded = expand(code, opts);
  if (expanded.errors.length > 0) {
    throw new Error(`transform errors: ${expanded.errors.join("; ")}\n${expanded.code}`);
  }
  return { exports: await execute(expanded.code, opts.globals, opts.modules), expanded };
}

// Shared by every typecheck() call, so library files are parsed and bound once.
let lastProgram: ts.Program | undefined;
const sources = new Map<string, ts.SourceFile | undefined>();

/**
 * Type-check `code` as a module in this tests directory, against this package's
 * src, and return the diagnostics for that file only (as "TSxxxx: message" strings).
 */
export function typecheck(input: string): string[] {
  const code = input.replaceAll('"@typesugar/sql"', '"../src/index.js"');
  const file = path.join(path.dirname(VIRTUAL_FILE), "__typecheck_input__.ts");
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ["node"],
  };
  const host = ts.createCompilerHost(options);
  const origGet = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) =>
    f === file
      ? ts.createSourceFile(f, code, lang, true)
      : (sources.get(f) ?? sources.set(f, origGet(f, lang, ...rest)).get(f));
  const origExists = host.fileExists.bind(host);
  host.fileExists = (f) => f === file || origExists(f);
  const origRead = host.readFile.bind(host);
  host.readFile = (f) => (f === file ? code : origRead(f));
  const program = ts.createProgram([file], options, host, lastProgram);
  lastProgram = program;
  const sf = program.getSourceFile(file)!;
  return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map(
    (d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`
  );
}
