/**
 * Program B (transformer-core's `expanded-check.ts`) by the project's own TypeScript 7.1:
 * the project's files, with the expanded text of those that macros changed. Its errors are
 * the project's `tsc`'s. They come as TypeScript 6's objects, on that version's SourceFiles,
 * so that the check reads them like its own.
 */

import * as path from "node:path";
import * as ts from "typescript";
import { commentDirectives } from "@typesugar/core";
import type {
  ErrorsIfOptional,
  ExpandedProgram,
  ExpandedProgramRequest,
} from "@typesugar/transformer-core";
import type { Api, Sync } from "./api.js";
import { createChecker } from "./checker.js";
import type { Failures } from "./failure.js";
import { moduleSpecifiersIn } from "../module-graph.js";
import { canonical, isInstalled, readDisk } from "./open.js";

/** What 7.1 finds in the options. It gives their place in the tsconfig only for a program made from one. */
const OPTION_ERRORS = { from: 5000, to: 5999 };

/** "The 'files' list in config file is empty", "No inputs were found in config file". */
const NO_INPUTS = new Set([18002, 18003]);

export type OptionsOf7 = Sync.ParsedCommandLine["options"];

/** A file to write. */
export interface OutputOf7 {
  readonly fileName: string;
  readonly text: string;
  readonly sourceFileName: string | undefined;
}

/** An import that only the expanded text of a file has. */
interface ImportAdded {
  readonly specifier: string;
  /** Where it leads, and where it was looked for, when that was last found out. */
  to?: string;
  tried: readonly string[];
}
/** By expanded file. */
const importsAdded = new WeakMap<ts.SourceFile, readonly ImportAdded[]>();

type ByFile = Map<ts.SourceFile | undefined, ts.Diagnostic[]>;

export class ProgramOf7 implements ExpandedProgram {
  readonly program: ts.Program;
  /** Where 7 doesn't read the disk. What it was once given stays, whatever the disk has. */
  private readonly texts: Map<string, string>;
  private readonly options: OptionsOf7;
  /** The tsconfig as 7.1 reads it, and what it finds wrong there, such as an option it doesn't have. */
  private readonly config: Pick<Sync.ParsedCommandLine, "options" | "errors">;
  private readonly names: readonly string[];
  private readonly byName = new Map<string, string>();
  private readonly files = new Map<string, ts.SourceFile | undefined>();
  private readonly snapshot: Sync.Snapshot;
  private readonly seven: Sync.Program;
  private diagnostics: Record<"syntactic" | "semantic", ByFile> | undefined;
  private checker: ts.TypeChecker | undefined;

  constructor(
    readonly request: ExpandedProgramRequest,
    private readonly configFile: string,
    private readonly api: Api,
    private readonly failures: Failures,
    /** From the command line. */
    private readonly given: OptionsOf7 = {},
    /** The project's program before an edit. This one is made by changing it, which ends it. */
    last?: ProgramOf7
  ) {
    const { program: A } = request;
    const isReshaped = !last || !hasSameFiles(last.request, request) || last.isMissingAny(request);
    const config = isReshaped ? this.readConfig() : last.config;
    this.config = config;
    this.options = { ...config.options, ...given };
    this.texts = new Map(last?.texts);
    const removedPaths = [...this.texts.keys()].filter(
      (name) => !A.getSourceFile(name) && request.host.readFile(name) === undefined
    );
    for (const name of removedPaths) this.texts.delete(name);

    const before = last ? last.textOf : readDisk;
    const others = (names: Iterable<string>) =>
      [...names].flatMap((name): [string, string][] => {
        const text = this.textFor(name);
        return text === undefined || text === before(name) ? [] : [[name, text]];
      });
    let changed = others(A.getSourceFiles().map((file) => file.fileName));
    const created = { rootFiles: request.rootNames, compilerOptions: this.options };
    const fileSystem = this.api.fs.createFileSystemLayer(changed, { removedPaths });
    let snapshot = this.ask("opening the expanded program", () =>
      last
        ? last.snapshot.update({
            fileSystem,
            ensurePrograms: true,
            ...(isReshaped && {
              reconfigurePrograms: [{ id: last.seven.id as Sync.SyntheticProjectId, ...created }],
              fileNotifications: { invalidateAll: true },
            }),
          })
        : api.process.createSnapshot({ createPrograms: [created], fileSystem })
    );
    const isKnown = new Set<string>();
    for (;;) {
      for (const [name, text] of changed) this.texts.set(name, text);
      const { program } = snapshot.getProjects()[0];
      this.names = this.ask("listing the files", () => program.getSourceFileNames());
      // A macro can add an import of a file that A doesn't have.
      const added = this.names.filter((name) => !A.getSourceFile(name) && !isKnown.has(name));
      for (const name of added) isKnown.add(name);
      changed = others(added);
      if (changed.length === 0) break;
      const incomplete = snapshot;
      snapshot = this.changed(incomplete, changed);
      this.release(incomplete);
    }
    this.snapshot = snapshot;
    this.seven = snapshot.getProjects()[0].program;
    for (const name of this.names) this.byName.set(canonical(name), name);
    this.program = this.facade(last);
    if (last) this.release(last.snapshot);
  }

  /**
   * The project's files that only the macros' output leads to, or would if they were there, and
   * those whose output does. A has none of the first, so who made A isn't told when one changes.
   */
  behindOutput(): { readonly files: ReadonlySet<string>; readonly importers: readonly string[] } {
    const { program: A, host } = this.request;
    const files = new Set(this.names.filter((name) => isOutside(A, name)));
    const importers: string[] = [];
    for (const file of A.getSourceFiles()) {
      const outside = this.importsAdded(file, host).filter(({ to }) => !to || isOutside(A, to));
      if (outside.length > 0) importers.push(file.fileName);
      for (const { to, tried } of outside)
        for (const name of to ? [] : tried) if (!isInstalled(name)) files.add(name);
    }
    return { files, importers };
  }

  /**
   * Has a file gone, or come, that only the macros' output leads to? 7 only looks for it again when
   * it is told to for every file.
   */
  private isMissingAny({ program: A, host }: ExpandedProgramRequest): boolean {
    const hasGone = this.names.some((n) => isOutside(A, n) && host.readFile(n) === undefined);
    // Not `some`: where every import leads now is noted for the next edit.
    const come = A.getSourceFiles().filter((file) => {
      const before = this.importsAdded(file).map(({ to }) => to);
      return this.importsAdded(file, host).some(
        ({ to }, i) => to !== before[i] && to && !this.byName.has(canonical(to))
      );
    });
    return hasGone || come.length > 0;
  }

  /** What the macros' output for a file of A imports, and the file doesn't. With `host`, looked for again. */
  private importsAdded(
    file: ts.SourceFile,
    host?: ts.ModuleResolutionHost
  ): readonly ImportAdded[] {
    const { options, program: A } = this.request;
    const expanded = this.program.getSourceFile(file.fileName);
    const inA = A.getSourceFile(file.fileName);
    if (!inA || !expanded || expanded === inA) return [];
    let imports = importsAdded.get(expanded);
    if (!imports) {
      const own = new Set(moduleSpecifiersIn(inA).map(({ text }) => text));
      const added = moduleSpecifiersIn(expanded).filter(({ text }) => !own.has(text));
      imports = added.map(({ text }) => ({ specifier: text, tried: [] }));
      importsAdded.set(expanded, imports);
    }
    for (const found of host ? imports : []) {
      if (found.to && !isOutside(A, found.to)) continue;
      const mode = inA.impliedNodeFormat;
      const { resolvedModule, failedLookupLocations = [] } = ts.resolveModuleName(
        ...([found.specifier, file.fileName, options, host!, undefined, undefined, mode] as const)
      ) as ts.ResolvedModuleWithFailedLookupLocations & { failedLookupLocations?: string[] };
      found.to = resolvedModule?.resolvedFileName;
      found.tried = failedLookupLocations;
    }
    return imports;
  }

  private ask<T>(what: string, question: () => T): T {
    return this.failures.ask(what, question);
  }

  /** After a failure there may be no process left to tell, and what failed is what the user is to read. */
  private release(snapshot: Sync.Snapshot): void {
    if (!this.failures.first) this.ask("letting go of a program", () => snapshot.dispose());
  }

  private readConfig() {
    return this.ask("reading the options", () => this.api.process.parseConfigFile(this.configFile));
  }

  /** The text that the program is to have. Undefined for an installed file, which 7 reads. */
  private textFor(fileName: string): string | undefined {
    const { request } = this;
    const expanded = request.expandedText(fileName);
    if (expanded === undefined && isInstalled(fileName)) return undefined;
    const text =
      expanded ?? request.program.getSourceFile(fileName)?.text ?? request.host.readFile(fileName);
    return text?.includes(DIRECTIVE) && request.withoutDirectives(fileName)
      ? withoutDirectives(this.parse(fileName, text))
      : text;
  }

  /** The text that the program has. Undefined for a file that it doesn't have. */
  private readonly textOf = (fileName: string): string | undefined =>
    this.texts.get(fileName) ??
    (this.byName.has(canonical(fileName)) ? this.file(fileName)?.text : undefined);

  /** `snapshot` with other texts, and other options. */
  private changed(
    snapshot: Sync.Snapshot,
    texts: Iterable<readonly [string, string]>,
    options?: OptionsOf7
  ): Sync.Snapshot {
    const { id } = snapshot.getProjects()[0].program;
    const rootFiles = this.request.rootNames;
    return this.ask("changing the expanded program", () =>
      snapshot.update({
        fileSystem: this.api.fs.createFileSystemLayer([...texts]),
        ...(options && {
          reconfigurePrograms: [
            { id: id as Sync.SyntheticProjectId, rootFiles, compilerOptions: options },
          ],
        }),
        ensurePrograms: true,
      })
    );
  }

  /** What `use` finds in the program with other texts, and other options. */
  private inChanged<T>(
    texts: ReadonlyMap<string, string>,
    use: (program: Sync.Program) => T,
    options?: OptionsOf7
  ): T {
    const snapshot = this.changed(this.snapshot, texts, options);
    try {
      return use(snapshot.getProjects()[0].program);
    } finally {
      this.release(snapshot);
    }
  }

  private parse(fileName: string, text: string): ts.SourceFile {
    const { target = ts.ScriptTarget.Latest } = this.request.options;
    return ts.createSourceFile(fileName, text, target, true);
  }

  /** A's SourceFile, or the last program's, where the text is the same. */
  private file(name: string, last?: ProgramOf7): ts.SourceFile | undefined {
    const known = this.byName.get(canonical(name));
    if (this.files.has(known ?? name)) return this.files.get(known ?? name);
    const inA = known === undefined ? undefined : this.request.program.getSourceFile(known);
    const served = this.texts.get(known ?? name);
    const text = served ?? (inA ? undefined : readDisk(name));
    const old = last?.files.get(known ?? name);
    const file =
      text === undefined || text === inA?.text
        ? inA
        : old?.text === text
          ? old
          : this.parse(known ?? name, text);
    this.files.set(known ?? name, file);
    return file;
  }

  // Not in `facade`: what one of its functions uses, all of them keep, and the program with them.
  private filesAfter(last: ProgramOf7 | undefined): readonly ts.SourceFile[] {
    return this.names.map((name) => this.file(name, last)!);
  }

  private facade(last?: ProgramOf7): ts.Program {
    const { request, seven } = this;
    const { program: A } = request;
    const files = this.filesAfter(last);
    const library = A.getSourceFiles().find((f) => A.isSourceFileDefaultLibrary(f))?.fileName;
    const isLibrary = (file: ts.SourceFile) =>
      path.dirname(file.fileName) === path.dirname(library ?? "");
    const found = (kind: "syntactic" | "semantic") => (file?: ts.SourceFile) => {
      const byFile = this.allDiagnostics()[kind];
      const list = file ? (byFile.get(file) ?? []) : [...byFile.values()].flat();
      return list as ts.DiagnosticWithLocation[]; // `getGlobalDiagnostics` has the others.
    };
    const program: Partial<ts.Program> & {
      getSourceFileByPath(path: ts.Path): ts.SourceFile | undefined;
    } = {
      getCompilerOptions: () => request.options,
      getRootFileNames: () => request.rootNames,
      getCurrentDirectory: () => A.getCurrentDirectory(),
      getSourceFiles: () => files,
      getSourceFile: (name) => (this.byName.has(canonical(name)) ? this.file(name) : undefined),
      getSourceFileByPath: (name) =>
        this.byName.has(canonical(name)) ? this.file(name) : undefined,
      isSourceFileFromExternalLibrary: (file) => {
        const inA = A.getSourceFile(file.fileName);
        return inA ? A.isSourceFileFromExternalLibrary(inA) : this.isExternal(file.fileName);
      },
      isSourceFileDefaultLibrary: isLibrary,
      getOptionsDiagnostics: () => this.optionsDiagnostics(),
      getGlobalDiagnostics: () => {
        const placeless = this.allDiagnostics().semantic.get(undefined) ?? [];
        // It only has those that checking the files, above, has found.
        const others = this.ask("checking the expanded program", () =>
          seven.getGlobalDiagnostics()
        );
        // Those about the options too, which `getOptionsDiagnostics` has with their places.
        const options = this.programDiagnostics();
        const isOption = (d: Sync.Diagnostic) =>
          options.some((o) => o.code === d.code && o.text === d.text);
        return [...placeless, ...others.filter((d) => !isOption(d)).map(this.convert)];
      },
      getSyntacticDiagnostics: found("syntactic"),
      getSemanticDiagnostics: found("semantic"),
      getTypeChecker: () =>
        (this.checker ??= createChecker(program as ts.Program, this.api, seven, this.failures)),
    };
    return program as ts.Program;
  }

  /** For a file that only a macro's import led to. */
  private isExternal(name: string): boolean {
    const { seven } = this;
    const file = this.ask("reading a file", () => seven.getSourceFile(name));
    return (
      !!file && this.ask("asking about a file", () => seven.isSourceFileFromExternalLibrary(file))
    );
  }

  /** By file. What `tsc` reports: with the errors in the declarations, if the project wants them. */
  private allDiagnostics(): Record<"syntactic" | "semantic", ByFile> {
    const { seven, options } = this;
    const byFile = (ask: () => readonly Sync.Diagnostic[]): ByFile => {
      const files: ByFile = new Map();
      for (const d of this.ask("checking the expanded program", ask).map(this.convert)) {
        files.set(d.file, [...(files.get(d.file) ?? []), d]);
      }
      return files;
    };
    return (this.diagnostics ??= {
      syntactic: byFile(() => seven.getSyntacticDiagnostics()),
      semantic: byFile(() => [
        ...seven.getSemanticDiagnostics(),
        ...(options.declaration || options.composite ? seven.getDeclarationDiagnostics() : []),
      ]),
    });
  }

  /** The files that `tsc` writes something for. */
  private readonly written = (): string[] =>
    this.program
      .getSourceFiles()
      .filter((f) => !f.isDeclarationFile && !this.program.isSourceFileFromExternalLibrary(f))
      .map((f) => f.fileName);

  /** The errors in them are among the program's. */
  declarations(): OutputOf7[] {
    const { seven } = this;
    const files = this.written().filter((name) => !name.endsWith(".json")); // 7 would write an empty one
    return this.writable(
      this.outputs(files, "writing declarations", (names) => seven.getDeclarationEmit(names))
    );
  }

  /**
   * The JavaScript, with its source maps, which lead to the text it is written from.
   * `erased` gives that text where it isn't the one that was checked.
   */
  javaScript(erased: (fileName: string) => string | undefined): OutputOf7[] {
    const texts = new Map<string, string>();
    const same: string[] = [];
    for (const name of this.written()) {
      const text = erased(name);
      if (text === undefined) same.push(name);
      else texts.set(name, text);
    }
    const write = (program: Sync.Program, files: string[]) =>
      this.outputs(files, "writing JavaScript", (names) => program.getJavaScriptEmit(names));
    return this.writable([
      ...write(this.seven, same),
      ...(texts.size > 0 ? this.inChanged(texts, (other) => write(other, [...texts.keys()])) : []),
    ]);
  }

  /** What `emit` makes of `files`, with every output of each. */
  private outputs(
    files: readonly string[],
    what: string,
    emit: (files: readonly string[]) => Sync.EmitOutput
  ): OutputOf7[] {
    const write = (names: readonly string[]): OutputOf7[] =>
      [...this.ask(what, () => emit(names)).outputFiles].map(
        ([fileName, { text, sourceFileName }]) => ({
          fileName,
          // With `emitBOM`, 7's source maps start with the mark too. They are JSON, which can't.
          text: (fileName.endsWith(".map") ? text.replace(/^\uFEFF/, "") : text).replaceAll(
            HIDDEN,
            DIRECTIVE
          ),
          sourceFileName,
        })
      );
    if (files.length === 0) return [];
    const outputs = write(files);
    // Where two files have the same output, the answer only has the last one's.
    const sources = new Set(outputs.map((o) => canonical(o.sourceFileName ?? "")));
    const others = files.filter((name) => !sources.has(canonical(name)));
    return [...outputs, ...others.flatMap((name) => write([name]))];
  }

  /**
   * Without those that `tsc` doesn't write: what would replace a file of the program (TS5055),
   * and what two files would write (TS5056). 7's API gives them all.
   */
  private writable(outputs: readonly OutputOf7[]): OutputOf7[] {
    const sources = new Map<string, Set<string | undefined>>();
    for (const { fileName, sourceFileName } of outputs) {
      const name = canonical(fileName);
      sources.set(name, (sources.get(name) ?? new Set()).add(sourceFileName));
    }
    const isBlocked = (name: string) => this.byName.has(name) || (sources.get(name)?.size ?? 0) > 1;
    return outputs.filter(({ fileName }) => !isBlocked(canonical(fileName).replace(/\.map$/, "")));
  }

  private programDiagnostics(): readonly Sync.Diagnostic[] {
    const found = this.ask("checking the options", () => this.seven.getProgramDiagnostics());
    // What A was asked to check is what this program has.
    return [...this.config.errors.filter((d) => !NO_INPUTS.has(d.code)), ...found];
  }

  private optionsDiagnostics(): ts.Diagnostic[] {
    const { configFile, api, given } = this;
    const found = this.programDiagnostics();
    const isOption = (d: Sync.Diagnostic) =>
      d.code >= OPTION_ERRORS.from && d.code <= OPTION_ERRORS.to;
    const isPlaceless = (d: Sync.Diagnostic) => !d.fileName && isOption(d);
    if (!found.some(isPlaceless)) return found.map(this.convert);
    const snapshot = this.ask("opening the project", () =>
      api.process.createSnapshot({ openProjects: [configFile] })
    );
    try {
      const { program } = snapshot.getProjects()[0];
      const placed = this.ask("checking the options", () => program.getProgramDiagnostics());
      const same = (d: Sync.Diagnostic) =>
        placed.find((p) => p.code === d.code && p.text === d.text);
      const isAboutGiven = (d: Sync.Diagnostic) =>
        Object.keys(given).some((option) => d.text.includes(`'${option}'`));
      const all = found.map((d) => (isPlaceless(d) && same(d)) || d);
      // A value that 7 couldn't read (`paths: { "a": "b" }`) is another error once it is left out.
      const own = all.filter((d) => !isPlaceless(d) || same(d) || isAboutGiven(d));
      const missed = own.length < all.length ? placed.filter(isOption) : [];
      return [...own, ...missed.filter((p) => !own.includes(p))].map(this.convert);
    } finally {
      this.release(snapshot);
    }
  }

  private readonly convert = (d: Sync.Diagnostic): ts.Diagnostic => {
    const file = d.fileName ? this.file(d.fileName) : undefined;
    return {
      file,
      start: file && d.pos,
      length: file && d.end - d.pos,
      code: d.code,
      category: d.category as number,
      messageText: chainOf(d, this.configFile),
      ...(d.reportsUnnecessary ? { reportsUnnecessary: {} } : {}),
      ...(d.reportsDeprecated ? { reportsDeprecated: {} } : {}),
      ...(d.relatedInformation?.length
        ? { relatedInformation: d.relatedInformation.map(this.convert) }
        : {}),
    };
  };

  /**
   * Another program where the members have a `?`. A read of one has `undefined` in its type
   * then, which TypeScript only tells apart from other types under `strictNullChecks`: that is off.
   */
  readonly errorsIfOptional: ErrorsIfOptional = (members, files) => {
    const edits = new Map<ts.SourceFile, Edit[]>();
    for (const member of members) {
      const file = member.getSourceFile();
      edits.set(file, [...(edits.get(file) ?? []), ...editsForOptional(member)]);
    }
    const texts = new Map<string, string>();
    for (const file of files) {
      if (commentDirectives(file).length > 0) texts.set(file.fileName, withoutDirectives(file));
    }
    for (const [file, list] of edits) {
      list.sort((a, b) => a.start - b.start);
      texts.set(file.fileName, edited(texts.get(file.fileName) ?? file.text, list));
    }
    const names = files.map((file) => file.fileName);
    const found = this.inChanged(
      texts,
      (C) => this.ask("checking how erased values are used", () => C.getSemanticDiagnostics(names)),
      { ...this.options, strictNullChecks: false }
    );
    return found.map((d) => {
      const converted = this.convert(d);
      const list = converted.file && edits.get(converted.file);
      if (!list) return converted;
      const start = before(list, d.pos);
      return { ...converted, start, length: before(list, d.end) - start };
    });
  };
}

/** Is it a file of the project that `program` doesn't have? */
const isOutside = (program: ts.Program, name: string): boolean =>
  !isInstalled(name) && !program.getSourceFile(name);

/**
 * Whether only the texts of the project's own files differ between the two. Otherwise an import can
 * lead somewhere else, or an installed file, which 7 reads itself, is another.
 */
function hasSameFiles(before: ExpandedProgramRequest, now: ExpandedProgramRequest): boolean {
  const [old, A] = [before.program, now.program];
  const isSame = (file: ts.SourceFile) => {
    const was = old.getSourceFile(file.fileName);
    if (!was) return false;
    // With the same text, it is another file because it is read in another way.
    const isEdited = was.text !== file.text && !isInstalled(file.fileName);
    return (was === file || isEdited) && importsOf(old, was) === importsOf(A, file);
  };
  return (
    old.getCompilerOptions() === A.getCompilerOptions() &&
    before.rootNames.join("\0") === now.rootNames.join("\0") &&
    old.getSourceFiles().length === A.getSourceFiles().length &&
    A.getSourceFiles().every(isSame)
  );
}

/** Where each import of a file leads, to compare. */
function importsOf(program: ts.Program, file: ts.SourceFile): string {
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

/** `text` in place of what is from `start` to `end`. */
interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `value: T` as `value?: T`. A getter, `get value(): T`, can't have a `?`: it becomes the first. */
function editsForOptional(member: ts.TypeElement): Edit[] {
  const { name } = member;
  if (
    !name ||
    ((ts.isPropertySignature(member) || ts.isMethodSignature(member)) && member.questionToken)
  )
    return [];
  const mark = { start: name.end, end: name.end, text: "?" };
  if (!ts.isGetAccessorDeclaration(member))
    return ts.isSetAccessorDeclaration(member) ? [] : [mark];
  const [get] = member.getChildren().filter((c) => c.kind === ts.SyntaxKind.GetKeyword);
  const close = member.getChildren().find((c) => c.kind === ts.SyntaxKind.CloseParenToken);
  return get && close
    ? [
        { start: get.getStart(), end: get.end, text: "" },
        { ...mark, end: close.end },
      ]
    : [];
}

function edited(text: string, edits: readonly Edit[]): string {
  let out = "";
  let at = 0;
  for (const { start, end, text: inserted } of edits) {
    out += text.slice(at, start) + inserted;
    at = end;
  }
  return out + text.slice(at);
}

/** Where position `pos` of the edited text was before. */
function before(edits: readonly Edit[], pos: number): number {
  let shift = 0;
  for (const { start, end, text } of edits) {
    if (pos <= start + shift) break;
    shift += text.length - (end - start);
  }
  return pos - shift;
}

const DIRECTIVE = "@ts-";
/** Nothing to TypeScript, as long, and with a character that no source has (one for private use). */
const HIDDEN = "@ts\uE0A7";

/** The text with directives that do nothing. */
function withoutDirectives(file: ts.SourceFile): string {
  let { text } = file;
  for (const { range } of commentDirectives(file)) {
    const comment = text.slice(range.pos, range.end).replace(DIRECTIVE, HIDDEN);
    text = text.slice(0, range.pos) + comment + text.slice(range.end);
  }
  return text;
}

/** "File … is not listed within the file list of project '…'". */
const NOT_LISTED = 6307;

/** A message with what it goes on to say. A program that isn't made from `configFile` has no name for it. */
function chainOf(d: Sync.Diagnostic, configFile: string): string | ts.DiagnosticMessageChain {
  const text = d.code === NOT_LISTED ? d.text.replace("''", () => `'${configFile}'`) : d.text;
  if (!d.messageChain?.length) return text;
  const link = (part: Sync.Diagnostic): ts.DiagnosticMessageChain => ({
    messageText: part.text,
    category: part.category as number,
    code: part.code,
    next: part.messageChain?.map(link),
  });
  return { ...link(d), messageText: text };
}
