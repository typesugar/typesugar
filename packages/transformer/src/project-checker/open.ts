/**
 * Opens a program of TypeScript 6 in the project's TypeScript 7.1: the same files,
 * with the same text, and with imports that lead to the same places.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { isProjectSource, isSyntheticNode } from "@typesugar/core";
import type { Api, Sync } from "./api.js";

type Resolution = Parameters<Sync.API["createModuleResolver"]>[1] & {};
type ResolutionEntry = NonNullable<Resolution["moduleResolutions"]>["entries"][number];

/** Taken before `typesugar fix` has `ts.sys` serve its edits (`installOverlay`): 7 reads the disk. */
const readDisk = ts.sys.readFile.bind(ts.sys);

/** 7's program for the same files; the reason in words if it wouldn't be the same program. */
export function openProgram(
  program: ts.Program,
  configFile: string,
  api: Api
): Sync.Program | string {
  const { process: server } = api;
  const { options } = server.parseConfigFile(configFile);
  // What typesugar rewrote before the program was made, or is to fix, isn't what is on disk.
  const rewritten = mayBeRewritten(program).flatMap((file): [string, string][] =>
    readDisk(file.fileName) === file.text ? [] : [[file.fileName, file.text]]
  );
  const fileSystem = api.fs.createFileSystemLayer(rewritten);
  const open = (moduleResolver?: Sync.ModuleResolver, added: Iterable<ts.SourceFile> = []) => {
    const rootFiles = [...program.getRootFileNames(), ...[...added].map((file) => file.fileName)];
    const created = { rootFiles, compilerOptions: options, options: { moduleResolver } };
    const snapshot = server.createSnapshot({ createPrograms: [created], fileSystem });
    return snapshot.operation.createdPrograms[0] as Sync.Program;
  };

  let program7 = open();
  let notLoaded = notLoadedBy(program7, program);
  const entries = otherResolutions(program, program7, notLoaded, api);
  let resolver: Sync.ModuleResolver | undefined;
  if (entries.length > 0) {
    // Under node16, typesugar also finds an import without its extension, as a bundler
    // would. 7 is told where those lead, and finds the others itself.
    const moduleResolutions = { fallback: "resolve" as const, entries };
    resolver = server.createModuleResolver(options, { moduleResolutions });
    program7 = open(resolver);
    notLoaded = notLoadedBy(program7, program);
  }
  if (notLoaded.size > 0 && ![...notLoaded].some(isSecondCopy)) {
    // Typesugar has every file import the JSX runtime, 7 only those that can hold JSX. In a
    // project without one, 7 still has to know what the runtime's types declare globally.
    program7 = open(resolver, notLoaded);
    notLoaded = notLoadedBy(program7, program);
  }
  const [missing] = notLoaded;
  if (missing) return `it doesn't load ${missing.fileName}`;
  // A `types` entry or `/// <reference types>` can lead it elsewhere. What such a file
  // declares globally can change an answer that doesn't name it.
  const names = new Set(program.getSourceFiles().map((file) => canonical(file.fileName)));
  const added = program7.getSourceFileNames().find((name) => !names.has(canonical(name)));
  if (added) return `it also loads ${added}`;
  const [left] = entries.length > 0 ? otherResolutions(program, program7, notLoaded, api) : [];
  return left
    ? `it finds another module for \`${left.moduleName}\` in ${left.containingDirectory}`
    : program7;
}

const canonical = (name: string): string =>
  ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase();

function notLoadedBy(program7: Sync.Program, program: ts.Program): Set<ts.SourceFile> {
  const names = new Set<string>(program7.getSourceFileNames().map(canonical));
  return new Set(program.getSourceFiles().filter((file) => !names.has(canonical(file.fileName))));
}

/** Of a package installed twice, 7 loads one copy, and typesugar has both in its program. */
const isSecondCopy = (file: ts.SourceFile): boolean =>
  (file as unknown as { redirectInfo?: unknown }).redirectInfo !== undefined;

/** The files whose macros are expanded, and declarations outside `node_modules`: `F<A>` is rewritten there too. */
const mayBeRewritten = (program: ts.Program): ts.SourceFile[] =>
  program
    .getSourceFiles()
    .filter((f) => isProjectSource(program, f) || !f.fileName.includes("node_modules"));

/**
 * The imports that lead 7 to another file than typesugar, with where they lead typesugar.
 * Those of declaration files too: a type there can have its fields from what it imports.
 * 7 can't be asked about a file it has not loaded, so it is told where all of its imports lead.
 */
function otherResolutions(
  program: ts.Program,
  program7: Sync.Program,
  notLoaded: ReadonlySet<ts.SourceFile>,
  api: Api
): ResolutionEntry[] {
  const internal = program as unknown as {
    getResolvedModule(
      file: ts.SourceFile,
      name: string,
      mode: ts.ResolutionMode
    ): { resolvedModule?: ts.ResolvedModule } | undefined;
  };
  const imports = program.getSourceFiles().flatMap((file) =>
    moduleNamesOf(file).map((specifier) => {
      const mode = program.getModeForUsageLocation(file, specifier);
      const found = internal.getResolvedModule(file, specifier.text, mode)?.resolvedModule;
      return { file, name: specifier.text, mode, target: found?.resolvedFileName };
    })
  );
  const asked = imports.filter(({ file }) => !notLoaded.has(file));
  const answers = api.process.batch(
    ...asked.map(({ file, name, mode }) =>
      program7.getResolvedModule.gen(file.fileName, name, (mode ?? ts.ModuleKind.None) as number)
    )
  ) as readonly (Sync.ResolvedModule | undefined)[];
  const same = new Set(asked.filter(({ target }, i) => answers[i]?.resolvedFileName === target));
  // Files of one directory share where a name leads.
  const others = new Map<string, ResolutionEntry>();
  for (const found of imports) {
    if (same.has(found)) continue;
    const { file, name, mode, target } = found;
    const containingDirectory = path.posix.dirname(file.fileName);
    others.set(JSON.stringify([containingDirectory, name, mode]), {
      moduleName: name,
      containingDirectory,
      resolutionMode: mode as number as ResolutionEntry["resolutionMode"],
      result: { resolvedFileName: target },
    });
  }
  return [...others.values()];
}

/**
 * The modules a file imports, or adds declarations to (`declare module "./other"`). Without the
 * JSX runtime where the file can't hold JSX: TypeScript 6 adds that import to every module.
 */
function moduleNamesOf(file: ts.SourceFile): ts.StringLiteralLike[] {
  const { imports, moduleAugmentations } = file as unknown as {
    imports: readonly ts.StringLiteralLike[];
    moduleAugmentations: readonly (ts.StringLiteral | ts.Identifier)[];
  };
  const { languageVariant } = file as unknown as { languageVariant: ts.LanguageVariant };
  const written =
    languageVariant === ts.LanguageVariant.JSX
      ? imports
      : imports.filter((specifier) => !isSyntheticNode(specifier));
  return [...written, ...moduleAugmentations.filter(ts.isStringLiteral)];
}
