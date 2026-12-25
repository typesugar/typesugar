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
import { canonical, readDisk } from "./open.js";

/** What 7.1 finds in the options. It gives their place in the tsconfig only for a program made from one. */
const OPTION_ERRORS = { from: 5000, to: 5999 };

export type OptionsOf7 = Sync.ParsedCommandLine["options"];

/** A file to write. */
export interface OutputOf7 {
  readonly fileName: string;
  readonly text: string;
  readonly sourceFileName: string | undefined;
}

export class ProgramOf7 implements ExpandedProgram {
  readonly program: ts.Program;
  /** Where the text differs from the disk. */
  private readonly texts = new Map<string, string>();
  private readonly options: OptionsOf7;
  private readonly names: readonly string[];
  private readonly byName = new Map<string, string>();
  private readonly files = new Map<string, ts.SourceFile | undefined>();
  private readonly seven: Sync.Program;
  private diagnostics: Map<string, ts.Diagnostic[]> | undefined;
  private checker: ts.TypeChecker | undefined;

  constructor(
    readonly request: ExpandedProgramRequest,
    private readonly configFile: string,
    private readonly api: Api,
    private readonly failures: Failures,
    /** From the command line. */
    given: OptionsOf7 = {}
  ) {
    const { program: A } = request;
    for (const file of A.getSourceFiles()) {
      if (!file.fileName.includes("node_modules")) this.serve(file.fileName);
    }
    const { options } = this.ask("reading the options", () =>
      api.process.parseConfigFile(configFile)
    );
    this.options = { ...options, ...given };
    for (;;) {
      this.seven = this.open(this.options, this.texts);
      this.names = this.seven.getSourceFileNames();
      // A macro can add an import of a file that A doesn't have.
      const added = this.names.filter((name) => !A.getSourceFile(name) && !this.texts.has(name));
      if (added.filter((name) => this.serve(name)).length === 0) break;
    }
    for (const name of this.names) this.byName.set(canonical(name), name);
    this.program = this.facade();
  }

  private ask<T>(what: string, question: () => T): T {
    return this.failures.ask(what, question);
  }

  /** Has 7 read the text that the program is to have, unless the disk has it. Undefined if so. */
  private serve(fileName: string): string | undefined {
    const { request, texts } = this;
    const expanded = request.expandedText(fileName);
    let text = expanded ?? request.program.getSourceFile(fileName)?.text;
    text ??= fileName.includes("node_modules") ? undefined : request.host.readFile(fileName);
    if (text === undefined || (expanded === undefined && text === readDisk(fileName))) return;
    if (request.withoutDirectives(fileName)) text = withoutDirectives(this.parse(fileName, text));
    texts.set(fileName, text);
    return text;
  }

  private open(options: OptionsOf7, texts: ReadonlyMap<string, string>) {
    const { api, request } = this;
    const created = { rootFiles: request.rootNames, compilerOptions: options };
    const fileSystem = api.fs.createFileSystemLayer([...texts]);
    const snapshot = this.ask("opening the expanded program", () =>
      api.process.createSnapshot({ createPrograms: [created], fileSystem })
    );
    return snapshot.operation.createdPrograms[0] as Sync.Program;
  }

  private parse(fileName: string, text: string): ts.SourceFile {
    const { target = ts.ScriptTarget.Latest } = this.request.options;
    return ts.createSourceFile(fileName, text, target, true);
  }

  /** A's SourceFile where the text is the same. */
  private file(name: string): ts.SourceFile | undefined {
    const known = this.byName.get(canonical(name));
    if (this.files.has(known ?? name)) return this.files.get(known ?? name);
    const inA = known === undefined ? undefined : this.request.program.getSourceFile(known);
    const served = this.texts.get(known ?? name);
    const text = served ?? (inA ? undefined : readDisk(name));
    const file = text === undefined || text === inA?.text ? inA : this.parse(known ?? name, text);
    this.files.set(known ?? name, file);
    return file;
  }

  private facade(): ts.Program {
    const { request, seven } = this;
    const { program: A } = request;
    const files = this.names.map((name) => this.file(name)!);
    const all = new Set(files);
    const isLibrary = (file: ts.SourceFile) =>
      path.dirname(file.fileName) ===
      path.dirname(A.getSourceFiles().find((f) => A.isSourceFileDefaultLibrary(f))?.fileName ?? "");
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
      isSourceFileFromExternalLibrary(file) {
        const inA = A.getSourceFile(file.fileName);
        return inA
          ? A.isSourceFileFromExternalLibrary(inA)
          : file.fileName.includes("node_modules");
      },
      isSourceFileDefaultLibrary: isLibrary,
      getOptionsDiagnostics: () => this.optionsDiagnostics(),
      // `getProgramDiagnostics` has these.
      getGlobalDiagnostics: () => [],
      getSyntacticDiagnostics: () => [],
      getSemanticDiagnostics: (file) => {
        const found = this.allDiagnostics();
        if (!file) return [...found.values()].flat();
        return all.has(file) ? (found.get(file.fileName) ?? []) : [];
      },
      getTypeChecker: () =>
        (this.checker ??= createChecker(program as ts.Program, this.api, seven, this.failures)),
    };
    return program as ts.Program;
  }

  /** By file. What `tsc` reports: with the errors in the declarations, if the project wants them. */
  private allDiagnostics(): ReadonlyMap<string, ts.Diagnostic[]> {
    if (this.diagnostics) return this.diagnostics;
    const { seven, options } = this;
    const found = this.ask("checking the expanded program", () => [
      ...seven.getSyntacticDiagnostics(),
      ...seven.getSemanticDiagnostics(),
      ...(options.declaration || options.composite ? seven.getDeclarationDiagnostics() : []),
    ]);
    this.diagnostics = new Map();
    for (const d of found.map(this.convert)) {
      const name = d.file!.fileName;
      this.diagnostics.set(name, [...(this.diagnostics.get(name) ?? []), d]);
    }
    return this.diagnostics;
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
    return this.output(
      this.ask("writing declarations", () => seven.getDeclarationEmit(this.written()))
    );
  }

  /**
   * The JavaScript, with its source maps, which lead to the text it is written from.
   * `erased` gives that text where it isn't the one that was checked.
   */
  javaScript(erased: (fileName: string) => string | undefined): OutputOf7[] {
    const texts = new Map(this.texts);
    const others = this.written().filter((name) => {
      const text = erased(name);
      if (text !== undefined) texts.set(name, text);
      return text !== undefined;
    });
    const same = this.written().filter((name) => erased(name) === undefined);
    const write = (program: Sync.Program, files: string[]) =>
      files.length === 0
        ? []
        : this.output(this.ask("writing JavaScript", () => program.getJavaScriptEmit(files)));
    return [
      ...write(this.seven, same),
      ...(others.length > 0 ? write(this.open(this.options, texts), others) : []),
    ];
  }

  private output({ outputFiles }: Sync.EmitOutput): OutputOf7[] {
    return [...outputFiles].map(([fileName, { text, sourceFileName }]) => ({
      fileName,
      text: text.replaceAll(HIDDEN, DIRECTIVE),
      sourceFileName,
    }));
  }

  private optionsDiagnostics(): ts.Diagnostic[] {
    const { seven, configFile, api } = this;
    const found = this.ask("checking the options", () => seven.getProgramDiagnostics());
    const isPlaceless = (d: Sync.Diagnostic) =>
      !d.fileName && d.code >= OPTION_ERRORS.from && d.code <= OPTION_ERRORS.to;
    if (!found.some(isPlaceless)) return found.map(this.convert);
    const snapshot = this.ask("opening the project", () =>
      api.process.createSnapshot({ openProjects: [configFile] })
    );
    const placed = snapshot.getProjects()[0].program.getProgramDiagnostics();
    return found.map((d) =>
      this.convert(
        (isPlaceless(d) && placed.find((p) => p.code === d.code && p.text === d.text)) || d
      )
    );
  }

  private readonly convert = (d: Sync.Diagnostic): ts.Diagnostic => {
    const file = d.fileName ? this.file(d.fileName) : undefined;
    return {
      file,
      start: file && d.pos,
      length: file && d.end - d.pos,
      code: d.code,
      category: d.category as number,
      messageText: chainOf(d),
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
    const texts = new Map(this.texts);
    for (const file of files) {
      if (commentDirectives(file).length > 0) texts.set(file.fileName, withoutDirectives(file));
    }
    for (const [file, list] of edits) {
      list.sort((a, b) => a.start - b.start);
      texts.set(file.fileName, edited(texts.get(file.fileName) ?? file.text, list));
    }
    const C = this.open(
      { ...this.options, strict: this.options.strict, strictNullChecks: false },
      texts
    );
    const found = this.ask("checking how erased values are used", () =>
      C.getSemanticDiagnostics(files.map((file) => file.fileName))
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
/** Nothing to TypeScript, and as long. */
const HIDDEN = "@ts~";

/** The text with directives that do nothing. */
function withoutDirectives(file: ts.SourceFile): string {
  let { text } = file;
  for (const { range } of commentDirectives(file)) {
    const comment = text.slice(range.pos, range.end).replace(DIRECTIVE, HIDDEN);
    text = text.slice(0, range.pos) + comment + text.slice(range.end);
  }
  return text;
}

/** A message with what it goes on to say. */
function chainOf(d: Sync.Diagnostic): string | ts.DiagnosticMessageChain {
  if (!d.messageChain?.length) return d.text;
  const link = (part: Sync.Diagnostic): ts.DiagnosticMessageChain => ({
    messageText: part.text,
    category: part.category as number,
    code: part.code,
    next: part.messageChain?.map(link),
  });
  return link(d);
}
