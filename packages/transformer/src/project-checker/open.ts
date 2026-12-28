/**
 * Opens a program of TypeScript 6 in the project's TypeScript 7.1: the same files,
 * with the same text, and with imports that lead to the same places.
 */

import * as path from "node:path";
import * as ts from "typescript";
import {
  collectedFrom,
  declaresForOthers,
  fileNameImported,
  isProjectSource,
  isSyntheticNode,
} from "@typesugar/core";
import type { Api, Sync } from "./api.js";
import { unreadType } from "./jsdoc-nodes.js";
import { Known } from "./known.js";
import { isJavaScript, placeOf } from "./nodes.js";
import { carryModuleGraph, type ModuleGraph, moduleGraphOf } from "../module-graph.js";
import { isInstalled } from "../result-record.js";

type Resolution = Parameters<Sync.API["createModuleResolver"]>[1] & {};
type ResolutionEntry = NonNullable<Resolution["moduleResolutions"]>["entries"][number];

/** Taken before `typesugar fix` has `ts.sys` serve its edits (`installOverlay`): 7 reads the disk. */
export const readDisk = ts.sys.readFile.bind(ts.sys);

/** 7's program, in the snapshot that it was made with. */
export interface Opened {
  readonly program: ts.Program;
  readonly program7: Sync.Program;
  readonly snapshot: Sync.Snapshot;
  /** Snapshots made from it, which end with it. */
  readonly others: Sync.Snapshot[];
  readonly known: Known;
  /** What it was made with, to make it again with other options. */
  readonly made: Pick<
    Sync.CreateSnapshotProgramParams,
    "rootFiles" | "compilerOptions" | "options"
  >;
}

/**
 * 7's program for the same files; the reason in words if it wouldn't be the same program.
 * After an edit, it is made by changing `last`, which can't be asked anything after that.
 */
export function openProgram(
  program: ts.Program,
  configFile: string,
  api: Api,
  last?: Opened
): Opened | string {
  if (!last) return openAnew(program, configFile, api);
  const texts = mayBeRewritten(program).flatMap((file): [string, string][] =>
    last.program.getSourceFile(file.fileName)?.text === file.text
      ? []
      : [[file.fileName, file.text]]
  );
  const opened =
    hasSameFiles(last.program, program) &&
    changed(program, last, api.fs.createFileSystemLayer(texts));
  for (const snapshot of [...last.others, last.snapshot]) snapshot.dispose();
  // An edit can lead a `/// <reference>` elsewhere, or turn a module into a script.
  const mayDiffer = !hasSameReferences(last.program, program);
  if (!opened || misread(program) || (mayDiffer && whatDiffers(opened.program7, program))) {
    if (opened) opened.snapshot.dispose();
    return openAnew(program, configFile, api);
  }
  opened.known.takeFrom(last.known, unaffected(last.program, program));
  return opened;
}

/** Has 7 let go of snapshots, also after a question without an answer. */
export function dispose(snapshots: Iterable<Sync.Snapshot>): void {
  for (const one of snapshots) {
    try {
      one.dispose();
    } catch {
      return; // The process has ended, and the snapshots with it.
    }
  }
}

/** Does each file still name what it named, in the same order? Then 7 loads what it loaded. */
function hasSameReferences(before: ts.Program, now: ts.Program): boolean {
  const referencesOf = (file: ts.SourceFile) => {
    const { referencedFiles, typeReferenceDirectives, libReferenceDirectives } = file;
    const directives = [referencedFiles, typeReferenceDirectives, libReferenceDirectives];
    return JSON.stringify([
      ts.isExternalModule(file),
      declaresForOthers(file),
      [...importsOf(file), ...augmentationsOf(file)].map((name) => name.text),
      directives.map((of) => of.map((to) => [to.fileName, to.resolutionMode])),
    ]);
  };
  return now.getSourceFiles().every((file) => {
    const was = before.getSourceFile(file.fileName);
    return was === file || (was && referencesOf(was) === referencesOf(file));
  });
}

/** The files that `now` has another text of than `before`, with what they were. */
export const editedFiles = (
  before: ts.Program,
  now: ts.Program
): (readonly [was: ts.SourceFile, now: ts.SourceFile])[] =>
  now.getSourceFiles().flatMap((file) => {
    const was = before.getSourceFile(file.fileName);
    return was && was !== file ? [[was, file] as const] : [];
  });

/**
 * With the same files: those that can't see one that has another text.
 * @param importedToo - what a file imports in another text than the program's
 * @param isOther - for a file that is another one in a way that its text doesn't tell
 */
export function unaffected(
  before: ts.Program,
  now: ts.Program,
  importedToo?: Parameters<ModuleGraph["seeing"]>[1],
  isOther: (file: ts.SourceFile) => boolean = () => false
): readonly ts.SourceFile[] {
  const files = now.getSourceFiles();
  const edited = editedFiles(before, now);
  const others = files.filter(isOther);
  if ([...edited.map(([was]) => was), ...others].some(declaresForOthers)) return [];
  if (!edited.some(([, file]) => declaresForOthers(file))) {
    carryModuleGraph(before, now, new Map(edited));
  }
  const changed = [...edited.map(([, file]) => file), ...others];
  const affected = moduleGraphOf(now).seeing(changed, importedToo);
  return files.filter((file) => !affected.has(file));
}

function changed(
  program: ts.Program,
  { snapshot, made }: Opened,
  fileSystem: ReturnType<Api["fs"]["createFileSystemLayer"]>
): Opened {
  const now = snapshot.update({ fileSystem, ensurePrograms: true });
  const { program: program7 } = now.getProjects()[0];
  return { program, program7, snapshot: now, others: [], known: new Known(), made };
}

/** A type that 7 would take for another one, in words. */
function misread(program: ts.Program): string | undefined {
  for (const file of program.getSourceFiles()) {
    const type = isJavaScript(file) ? unreadType(file) : undefined;
    if (type)
      return `it can't read the type \`${type.getText(file)}\` at ${placeOf(file, type.pos)}`;
  }
  return undefined;
}

function openAnew(program: ts.Program, configFile: string, api: Api): Opened | string {
  const unread = misread(program);
  if (unread) return unread;
  const { process: server } = api;
  const { options } = server.parseConfigFile(configFile);
  // What typesugar rewrote before the program was made, or is to fix, isn't what is on disk.
  const rewritten = mayBeRewritten(program).flatMap((file): [string, string][] =>
    readDisk(file.fileName) === file.text ? [] : [[file.fileName, file.text]]
  );
  const fileSystem = api.fs.createFileSystemLayer(rewritten);
  const rootFiles = rootsWithRuntime(program);
  const open = (moduleResolver?: Sync.ModuleResolver) => {
    const made = { rootFiles, compilerOptions: options, options: { moduleResolver } };
    const snapshot = server.createSnapshot({ createPrograms: [made], fileSystem });
    const program7 = snapshot.operation.createdPrograms[0] as Sync.Program;
    return { program, snapshot, program7, others: [], known: new Known(), made };
  };

  // Under node16, typesugar also finds an import without its extension, as a bundler
  // would. 7 is told where those lead, and finds the others itself.
  const told = withoutExtension(program);
  const openWith = (entries: readonly ResolutionEntry[]) => {
    const moduleResolutions = { fallback: "resolve" as const, entries: [...entries] };
    return open(server.createModuleResolver(options, { moduleResolutions }));
  };
  let opened = told.length > 0 ? openWith(told) : open();
  let { program7 } = opened;
  let notLoaded = notLoadedBy(program7, program);
  const entries = otherResolutions(program, program7, notLoaded, api);
  if (entries.length > 0) {
    opened.snapshot.dispose();
    opened = openWith([...told, ...entries]);
    ({ program7 } = opened);
    notLoaded = notLoadedBy(program7, program);
  }
  let other = whatDiffers(program7, program, notLoaded);
  const [left] =
    !other && entries.length > 0 ? otherResolutions(program, program7, notLoaded, api) : [];
  if (left)
    other = `it finds another module for \`${left.moduleName}\` in ${left.containingDirectory}`;
  if (other) opened.snapshot.dispose();
  return other ?? opened;
}

/** Which file is another one in 7's program, in words. */
function whatDiffers(
  program7: Sync.Program,
  program: ts.Program,
  notLoaded: ReadonlySet<ts.SourceFile> = notLoadedBy(program7, program)
): string | undefined {
  const [missing] = notLoaded;
  if (missing) return `it doesn't load ${missing.fileName}`;
  // A `types` entry or `/// <reference types>` can lead it elsewhere. What such a file
  // declares globally can change an answer that doesn't name it.
  const files = new Map(program.getSourceFiles().map((file) => [canonical(file.fileName), file]));
  const names7: readonly string[] = program7.getSourceFileNames();
  const added = names7.find((name) => !files.has(canonical(name)));
  if (added) return `it also loads ${added}`;
  // The order of an interface's members and overloads is that of the files it is declared in.
  // Not of the library: 7 has files of its own.
  const merged = [...files].filter(
    ([, file]) => !program.isSourceFileDefaultLibrary(file) && declaresForOthers(file)
  );
  const names = new Set(merged.map(([name]) => name));
  const merged7 = names7.map(canonical).filter((name) => names.has(name));
  const moved = merged.find(([name], i) => name !== merged7[i]);
  return moved && `it loads ${moved[1].fileName} in another order`;
}

/**
 * Whether only the texts of the project's own files differ between the two. Otherwise an import can
 * lead somewhere else, or an installed file, which 7 reads itself, is another.
 */
export function hasSameFiles(before: ts.Program, now: ts.Program): boolean {
  const isSame = (file: ts.SourceFile) => {
    const was = before.getSourceFile(file.fileName);
    if (!was) return false;
    // With the same text, it is another file because it is read in another way.
    const isEdited = was.text !== file.text && !isInstalled(file.fileName);
    return (was === file || isEdited) && leadsOf(before, was) === leadsOf(now, file);
  };
  return (
    before.getCompilerOptions() === now.getCompilerOptions() &&
    before.getRootFileNames().join("\0") === now.getRootFileNames().join("\0") &&
    before.getSourceFiles().length === now.getSourceFiles().length &&
    now.getSourceFiles().every(isSame)
  );
}

/** Where each import of a file leads, to compare. */
function leadsOf(program: ts.Program, file: ts.SourceFile): string {
  const { forEachResolvedModule } = program as unknown as {
    forEachResolvedModule(
      each: (to: ts.ResolvedModuleWithFailedLookupLocations, name: string, mode: unknown) => void,
      file: ts.SourceFile
    ): void;
  };
  const found: unknown[] = [];
  forEachResolvedModule(({ resolvedModule }, name, mode) => {
    found.push([name, mode, resolvedModule?.resolvedFileName]);
  }, file);
  return JSON.stringify(found.sort());
}

export const canonical = (name: string): string =>
  ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase();

function notLoadedBy(program7: Sync.Program, program: ts.Program): Set<ts.SourceFile> {
  const names = new Set<string>(program7.getSourceFileNames().map(canonical));
  return new Set(program.getSourceFiles().filter((file) => !names.has(canonical(file.fileName))));
}

/**
 * The root files, with the JSX runtime where TypeScript 6 loads it: with the first module, after
 * what that refers to. It adds an import of the runtime to every module, 7 only to files that can
 * hold JSX, so 7 would load it later, or not.
 */
function rootsWithRuntime(program: ts.Program): string[] {
  const roots = [...program.getRootFileNames()];
  const implied = (file: ts.SourceFile) => importsOf(file).filter(isSyntheticNode);
  const at = roots.findIndex((name) => {
    const file = program.getSourceFile(name);
    return file && implied(file).length > 0;
  });
  const first = program.getSourceFile(roots[at] ?? "");
  if (!first || canHoldJsx(first)) return roots;
  const { getResolvedTypeReferenceDirectiveFromTypeReferenceDirective: typesOf } =
    program as unknown as {
      getResolvedTypeReferenceDirectiveFromTypeReferenceDirective(
        reference: ts.FileReference,
        file: ts.SourceFile
      ): ts.ResolvedTypeReferenceDirectiveWithFailedLookupLocations | undefined;
    };
  const loaded = [
    ...first.referencedFiles.map((r) => ts.resolveTripleslashReference(r.fileName, first.fileName)),
    ...first.typeReferenceDirectives.map(
      (r) => typesOf(r, first)?.resolvedTypeReferenceDirective?.resolvedFileName
    ),
    ...implied(first).map((specifier) => fileNameImported(program, first, specifier)),
  ].flatMap((name) => program.getSourceFile(name ?? "") ?? []);
  // Of a package installed twice, 7 loads one copy. As a root file it would be a second one.
  const added = loaded.filter((file) => !(file as { redirectInfo?: unknown }).redirectInfo);
  return [...roots.slice(0, at), ...added.map((file) => file.fileName), ...roots.slice(at)];
}

const canHoldJsx = (file: ts.SourceFile): boolean =>
  (file as unknown as { languageVariant: ts.LanguageVariant }).languageVariant ===
  ts.LanguageVariant.JSX;

/** The files whose macros are expanded, and declarations outside `node_modules`: `F<A>` is rewritten there too. */
const mayBeRewritten = (program: ts.Program): ts.SourceFile[] =>
  program.getSourceFiles().filter((f) => isProjectSource(program, f) || !isInstalled(f.fileName));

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
  const modeOf = modesIn7(program);
  const imports = program.getSourceFiles().flatMap((file) =>
    moduleNamesOf(file).map((specifier): Lead => {
      const mode = modeOf(file, specifier);
      return {
        file,
        name: specifier.text,
        mode,
        target: fileNameImported(program, file, specifier),
      };
    })
  );
  const asked = imports.filter(({ file }) => !notLoaded.has(file));
  const answers = api.process.batch(
    ...asked.map(({ file, name, mode }) =>
      program7.getResolvedModule.gen(file.fileName, name, (mode ?? ts.ModuleKind.None) as number)
    )
  ) as readonly (Sync.ResolvedModule | undefined)[];
  const same = new Set(asked.filter(({ target }, i) => answers[i]?.resolvedFileName === target));
  return entriesFor(imports.filter((found) => !same.has(found)));
}

/** An import, and the file that it leads typesugar to. */
interface Lead {
  readonly file: ts.SourceFile;
  readonly name: string;
  readonly mode: ts.ResolutionMode;
  readonly target: string | undefined;
}

/** To tell 7. Files of one directory share where a name leads. */
function entriesFor(imports: readonly Lead[]): ResolutionEntry[] {
  const entries = new Map<string, ResolutionEntry>();
  for (const { file, name, mode, target } of imports) {
    const containingDirectory = path.posix.dirname(file.fileName);
    entries.set(JSON.stringify([containingDirectory, name, mode]), {
      moduleName: name,
      containingDirectory,
      resolutionMode: mode as number as ResolutionEntry["resolutionMode"],
      result: { resolvedFileName: target },
    });
  }
  return [...entries.values()];
}

/** The imports of an ES module under node16 that leave out the extension: 7 finds nothing for them. */
function withoutExtension(program: ts.Program): ResolutionEntry[] {
  const { moduleResolution = 0 } = program.getCompilerOptions();
  const { Node16, NodeNext } = ts.ModuleResolutionKind;
  if (moduleResolution < Node16 || moduleResolution > NodeNext) return [];
  const imports = program.getSourceFiles().flatMap((file) =>
    moduleNamesOf(file).flatMap((specifier): Lead[] => {
      const { text: name } = specifier;
      if (!ts.isExternalModuleNameRelative(name) || /\.\w+$/.test(name)) return [];
      const mode = program.getModeForUsageLocation(file, specifier);
      const target =
        mode === ts.ModuleKind.ESNext ? fileNameImported(program, file, specifier) : undefined;
      return target === undefined ? [] : [{ file, name, mode, target }];
    })
  );
  return entriesFor(imports);
}

/**
 * What 7 resolves an import as: with a package's `import` or its `require` conditions. It has no
 * `node10`, and reads such a project as `bundler`, where, unlike under `node10`, that matters.
 */
function modesIn7(
  program: ts.Program
): (file: ts.SourceFile, specifier: ts.StringLiteralLike) => ts.ResolutionMode {
  const options = program.getCompilerOptions();
  const { Bundler, Classic, Node10 } = ts.ModuleResolutionKind;
  const { moduleResolution } = options;
  if (moduleResolution !== Node10 && moduleResolution !== Classic) {
    return (file, specifier) => program.getModeForUsageLocation(file, specifier);
  }
  const options7 = { ...options, moduleResolution: Bundler };
  return (file, specifier) => ts.getModeForUsageLocation(file, specifier, options7);
}

const importsOf = (file: ts.SourceFile) => collectedFrom(file).imports ?? [];

/** `declare module "./other"` and `declare global` in a module. */
const augmentationsOf = (file: ts.SourceFile) => collectedFrom(file).moduleAugmentations ?? [];

/**
 * The modules a file imports, or adds declarations to. Without the JSX runtime where the file
 * can't hold JSX (rootsWithRuntime).
 */
function moduleNamesOf(file: ts.SourceFile): ts.StringLiteralLike[] {
  const imports = canHoldJsx(file)
    ? importsOf(file)
    : importsOf(file).filter((specifier) => !isSyntheticNode(specifier));
  return [...imports, ...augmentationsOf(file).filter(ts.isStringLiteral)];
}
