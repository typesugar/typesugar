/**
 * Opens a program of TypeScript 6 in the project's TypeScript 7.1: the same files,
 * with the same text, and with imports that lead to the same places.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { isProjectSource } from "@typesugar/core";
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
  const open = (moduleResolver?: Sync.ModuleResolver) => {
    const rootFiles = [...program.getRootFileNames()];
    const created = { rootFiles, compilerOptions: options, options: { moduleResolver } };
    const snapshot = server.createSnapshot({ createPrograms: [created], fileSystem });
    return snapshot.operation.createdPrograms[0] as Sync.Program;
  };

  let program7 = open();
  const entries = otherResolutions(program, program7, api);
  if (entries.length > 0) {
    // Under node16, typesugar also finds an import without its extension, as a bundler
    // would. 7 is told where those lead, and finds the others itself.
    const moduleResolutions = { fallback: "resolve" as const, entries };
    program7 = open(server.createModuleResolver(options, { moduleResolutions }));
    const [left] = otherResolutions(program, program7, api);
    if (left)
      return `it finds another module for \`${left.moduleName}\` in ${left.containingDirectory}`;
  }

  const canonical = ts.sys.useCaseSensitiveFileNames
    ? (name: string) => name
    : (name: string) => name.toLowerCase();
  const names = new Set<string>(program7.getSourceFileNames().map(canonical));
  const missing = program.getSourceFiles().find((file) => !names.has(canonical(file.fileName)));
  return missing ? `it doesn't load ${missing.fileName}` : program7;
}

/** The files whose macros are expanded, and declarations outside `node_modules`: `F<A>` is rewritten there too. */
const mayBeRewritten = (program: ts.Program): ts.SourceFile[] =>
  program
    .getSourceFiles()
    .filter((f) => isProjectSource(program, f) || !f.fileName.includes("node_modules"));

/** The files whose macros are expanded. */
const ownFiles = (program: ts.Program): ts.SourceFile[] =>
  program.getSourceFiles().filter((file) => isProjectSource(program, file));

/** The imports that lead 7 to another file than typesugar, with where they lead typesugar. */
function otherResolutions(
  program: ts.Program,
  program7: Sync.Program,
  api: Api
): ResolutionEntry[] {
  const internal = program as unknown as {
    getResolvedModule(
      file: ts.SourceFile,
      name: string,
      mode: ts.ResolutionMode
    ): { resolvedModule?: ts.ResolvedModule } | undefined;
  };
  const imports = ownFiles(program).flatMap((file) =>
    (file as unknown as { imports: readonly ts.StringLiteralLike[] }).imports.map((specifier) => {
      const mode = program.getModeForUsageLocation(file, specifier);
      const found = internal.getResolvedModule(file, specifier.text, mode)?.resolvedModule;
      return { file, name: specifier.text, mode, target: found?.resolvedFileName };
    })
  );
  const found = api.process.batch(
    ...imports.map(({ file, name, mode }) =>
      program7.getResolvedModule.gen(file.fileName, name, (mode ?? ts.ModuleKind.None) as number)
    )
  ) as readonly (Sync.ResolvedModule | undefined)[];
  // Files of one directory share where a name leads.
  const others = new Map<string, ResolutionEntry>();
  imports.forEach(({ file, name, mode, target }, i) => {
    if (found[i]?.resolvedFileName === target) return;
    const containingDirectory = path.posix.dirname(file.fileName);
    others.set(JSON.stringify([containingDirectory, name, mode]), {
      moduleName: name,
      containingDirectory,
      resolutionMode: mode as number as ResolutionEntry["resolutionMode"],
      result: { resolvedFileName: target },
    });
  });
  return [...others.values()];
}
