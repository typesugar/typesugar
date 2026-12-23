/**
 * TypeScript programs over in-memory files, for tests.
 *
 * Parsing the default library takes longer than most tests, so programs in one test
 * file share its parsed files. Nothing else is shared: a test's own files, and what
 * they import from disk, are read again for every program.
 *
 * The package exports TypeScript source and is never built. Tests under a package's
 * `src/` import it by name, because a relative path would leave `rootDir`.
 */
import * as path from "node:path";
import * as ts from "typescript";

/**
 * Strict, no emit, and no ambient types. TypeScript 5 otherwise loads every
 * `@types` package it finds, which TypeScript 6 doesn't; a test that needs Node's
 * globals passes `types: ["node"]`.
 */
const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};

/** TypeScript's own cache for sharing parsed files: it keeps options that parse differently apart. */
const registry = ts.createDocumentRegistry();

/** A host that reads `files` (absolute path to text) first, then the disk. */
function createTestHost(
  files: Record<string, string>,
  options: ts.CompilerOptions
): ts.CompilerHost {
  const disk = ts.createCompilerHost(options, true);
  const libDir = path.dirname(disk.getDefaultLibFileName(options));
  const memory = new Map(Object.entries(files));
  return {
    ...disk,
    fileExists: (file) => memory.has(file) || disk.fileExists(file),
    readFile: (file) => memory.get(file) ?? disk.readFile(file),
    directoryExists: (dir) =>
      [...memory.keys()].some((file) => file.startsWith(`${dir}/`)) || disk.directoryExists!(dir),
    realpath: (file) => (memory.has(file) ? file : disk.realpath!(file)),
    getSourceFile(file, languageVersionOrOptions, onError) {
      const text = memory.get(file);
      if (text !== undefined) {
        return ts.createSourceFile(file, text, languageVersionOrOptions, true);
      }
      // typescript.d.ts sits beside the default library, but isn't part of it.
      if (path.dirname(file) !== libDir || !path.basename(file).startsWith("lib.")) {
        return disk.getSourceFile(file, languageVersionOrOptions, onError);
      }
      const lib = disk.readFile(file);
      if (lib === undefined) return undefined;
      return registry.acquireDocument(
        file,
        options,
        ts.ScriptSnapshot.fromString(lib),
        ts.version,
        ts.ScriptKind.TS,
        languageVersionOrOptions
      );
    },
  };
}

export interface TestProgram {
  program: ts.Program;
  /** The first root file. */
  sourceFile: ts.SourceFile;
}

/**
 * A program over `files`, with `roots` (all of them, by default) as its root files.
 * A string is one file, `/virtual/test.ts`.
 */
export function createTestProgram(
  files: string | Record<string, string>,
  options: ts.CompilerOptions = {},
  roots?: string[]
): TestProgram {
  const all = typeof files === "string" ? { "/virtual/test.ts": files } : files;
  const rootNames = roots ?? Object.keys(all);
  const merged = { ...DEFAULT_OPTIONS, ...options };
  const program = ts.createProgram(rootNames, merged, createTestHost(all, merged));
  return { program, sourceFile: program.getSourceFile(rootNames[0])! };
}
