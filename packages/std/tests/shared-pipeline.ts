/**
 * One compile set-up for all the cases of a test file. Parsing the library
 * files is most of the cost of a small case, so the cases of a file reuse one
 * pipeline and only the case's own files are read again.
 */
import * as ts from "typescript";
import * as path from "node:path";
import { TransformationPipeline, type TransformResult } from "@typesugar/transformer";

/** The files of the current case, by absolute path. Everything else is read from disk. */
let served: ReadonlyMap<string, string> = new Map();
const pipelines = new Map<string, TransformationPipeline>();

/**
 * A pipeline over `files` (absolute path to text), rooted at `root`. The
 * other files are part of the program when something imports them, or when
 * they are named in `extraRoots`. Use the result before the next call: every
 * pipeline serves the latest call's files.
 */
export function sharedPipeline(
  files: ReadonlyMap<string, string>,
  root: string,
  options: ts.CompilerOptions,
  extraRoots: readonly string[] = []
): TransformationPipeline {
  const changed = new Set([...served.keys(), ...files.keys()]);
  served = files;
  for (const pipeline of pipelines.values()) {
    for (const file of changed) pipeline.invalidate(file);
  }
  const roots = [root, ...extraRoots];
  const key = JSON.stringify([roots, options]);
  let pipeline = pipelines.get(key);
  if (!pipeline) {
    pipeline = new TransformationPipeline(options, roots, {
      readFile: (f) => served.get(f) ?? ts.sys.readFile(f),
      fileExists: (f) => served.has(f) || ts.sys.fileExists(f),
    });
    pipelines.set(key, pipeline);
  }
  return pipeline;
}

/** `transformCode`'s compiler options (not strict). */
const TRANSFORM_CODE_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.Latest,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  esModuleInterop: true,
  strict: false,
  noImplicitAny: false,
  skipLibCheck: true,
  skipDefaultLibCheck: true,
};

/**
 * `transformCode` on the shared pipeline. `files`: other files by path, `rootFiles` among them.
 * `options`: compiler options that aren't as above.
 */
export function transformShared(
  code: string,
  opts: {
    fileName?: string;
    files?: Readonly<Record<string, string>>;
    extraRootFiles?: readonly string[];
    options?: ts.CompilerOptions;
  } = {}
): TransformResult {
  const fileName = path.resolve(opts.fileName ?? "__shared_case.ts");
  const files = new Map([...Object.entries(opts.files ?? {}), [fileName, code] as const]);
  const options = { ...TRANSFORM_CODE_OPTIONS, ...opts.options };
  return sharedPipeline(files, fileName, options, opts.extraRootFiles).transform(fileName);
}

/**
 * A plain TypeScript program over `files` (absolute path to text) and the
 * disk, with no transformer. Files read from disk are parsed once per set of
 * options.
 */
export function plainProgram(
  files: ReadonlyMap<string, string>,
  options: ts.CompilerOptions,
  writeFile?: ts.WriteFileCallback
): ts.Program {
  const key = JSON.stringify(options);
  let parsed = parsedFiles.get(key);
  if (!parsed) parsedFiles.set(key, (parsed = new Map()));
  const fromDisk = parsed;
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile, directoryExists } = host;
  const dirs = new Set([...files.keys()].map((f) => path.dirname(f)));
  host.getSourceFile = (f, language, ...rest) => {
    const text = files.get(f);
    if (text !== undefined) return ts.createSourceFile(f, text, language, true);
    if (!fromDisk.has(f)) fromDisk.set(f, getSourceFile.call(host, f, language, ...rest));
    return fromDisk.get(f);
  };
  host.fileExists = (f) => files.has(f) || fileExists.call(host, f);
  host.readFile = (f) => files.get(f) ?? readFile.call(host, f);
  host.directoryExists = (d) => dirs.has(d) || directoryExists!.call(host, d);
  if (writeFile) host.writeFile = writeFile;
  return ts.createProgram([...files.keys()], options, host);
}
const parsedFiles = new Map<string, Map<string, ts.SourceFile | undefined>>();
