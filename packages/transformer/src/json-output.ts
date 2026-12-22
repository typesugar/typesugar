/**
 * `typesugar check --json` and `build --json`: one JSON document on standard
 * output, described by `schema/diagnostics.schema.json`.
 *
 * Positions are in the source as written. A diagnostic carries the text it is
 * positioned in (`d.file.text`), and its data the program's text; each is one
 * of the file on disk, that text after the HKT rewrite, or after the
 * comprehension rewrite too, and is mapped back through the rewrites between.
 */

import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import {
  DIAGNOSTIC_CATALOG,
  diagnosticDataOf,
  mapDiagnosticData,
  mapUnchangedSpan,
  TS9705,
  type DiagnosticData,
  type DiagnosticFix,
} from "@typesugar/core";
import { createPositionMapper, filesToGuard } from "@typesugar/transformer-core";
import type { ProgramComprehensionRewrite } from "./comprehension-gate.js";
import { rewriteHKTTypeReferences } from "./hkt-rewriter.js";
import { FIXABLE_TS_CODES, parseWritten, tsErrorFixes, tsErrorHelp } from "./ts-error-fixes.js";

/** Raised only for a change that can break a reader of the document. */
export const JSON_SCHEMA_VERSION = 1;

/** 1-based line and column; `offset` counts UTF-16 units from 0, without a byte order mark. */
export interface JsonPosition {
  line: number;
  column: number;
  offset: number;
}

export interface JsonEdit {
  file: string;
  start: JsonPosition;
  end: JsonPosition;
  newText: string;
}

export interface JsonFix {
  id: string;
  description: string;
  preferred: boolean;
  safe: boolean;
  edits: JsonEdit[];
}

export interface JsonRelated {
  message: string;
  file: string | null;
  start: JsonPosition | null;
  end: JsonPosition | null;
}

export interface JsonDiagnostic {
  code: string | null;
  source: "typescript" | "typesugar";
  severity: "error" | "warning" | "info";
  category: string | null;
  message: string;
  notes: string[];
  help: string | null;
  file: string | null;
  start: JsonPosition | null;
  end: JsonPosition | null;
  related: JsonRelated[];
  explanation: string | null;
  documentationUrl: string | null;
  fixes: JsonFix[];
}

export interface JsonDocument {
  schemaVersion: number;
  command: string;
  project: string;
  ok: boolean;
  summary: { errors: number; warnings: number; files: number; fixable: number };
  diagnostics: JsonDiagnostic[];
  /** With `--show-suppressed-diagnostics`: TypeScript's errors typesugar hides. */
  suppressed?: JsonDiagnostic[];
}

/** What a run knows about its files, to read positions back to them. */
export interface JsonSources {
  program: ts.Program;
  comprehensions: ReadonlyMap<string, ProgramComprehensionRewrite>;
  /** Text as written of the files the HKT rewrite changed. */
  hktSources: ReadonlyMap<string, string>;
}

/** Is `fix` one that `typesugar fix` applies? */
export function isAutomatic(fix: { preferred: boolean; safe: boolean }): boolean {
  return fix.preferred && fix.safe;
}

function severityOf(d: ts.Diagnostic): JsonDiagnostic["severity"] {
  if (d.category === ts.DiagnosticCategory.Error) return "error";
  return d.category === ts.DiagnosticCategory.Warning ? "warning" : "info";
}

export const isTypesugar = (d: ts.Diagnostic): boolean =>
  d.source === "typesugar" || diagnosticDataOf(d) !== undefined;

/** A path relative to the project's directory, with `/`. */
export function projectRelative(root: string, file: string): string {
  return path.relative(root, path.resolve(root, file)).split(path.sep).join("/");
}

/** The message without the prefixes the terminal output puts before it. */
function plainMessage(d: ts.Diagnostic): string {
  let text = ts.flattenDiagnosticMessageText(d.messageText, "\n");
  for (const prefix of ["[typesugar] ", `[TS${d.code}] `]) {
    if (text.startsWith(prefix)) text = text.slice(prefix.length);
  }
  return text;
}

/** Turns `ts.Diagnostic`s into JSON ones, with positions in the text as written. */
export class DiagnosticSerializer {
  private files = new Map<string, ts.SourceFile | undefined>();

  constructor(
    private readonly root: string,
    private readonly sources?: JsonSources
  ) {}

  serialize(diagnostics: readonly ts.Diagnostic[]): JsonDiagnostic[] {
    const guarded = this.filesToGuard(diagnostics);
    return diagnostics.map((d) => {
      const json = this.one(d);
      if (d.code === TS9705.code && isTypesugar(d) && d.file && !guarded.has(d.file.fileName)) {
        // Covered once a file it loads has the import.
        json.fixes = json.fixes.map((f) => ({ ...f, preferred: false }));
      }
      return json;
    });
  }

  private filesToGuard(diagnostics: readonly ts.Diagnostic[]): Set<string> {
    const { program } = this.sources ?? {};
    if (!program) return new Set();
    const uncovered = new Set<ts.SourceFile>();
    for (const d of diagnostics) {
      if (d.code !== TS9705.code || !isTypesugar(d) || !d.file) continue;
      const file = program.getSourceFile(d.file.fileName);
      if (file) uncovered.add(file);
    }
    return new Set([...filesToGuard(uncovered, program)].map((f) => f.fileName));
  }

  private one(d: ts.Diagnostic): JsonDiagnostic {
    const typesugar = isTypesugar(d);
    const descriptor = typesugar ? DIAGNOSTIC_CATALOG.get(d.code) : undefined;
    const raw = diagnosticDataOf(d);
    const data = raw && this.toWritten(raw);
    const span = this.span(d);
    const at = span.start?.offset;
    const written = d.file && this.written(d.file.fileName);
    const fixes =
      data?.fixes ??
      (!typesugar && written && at !== undefined && this.sources && FIXABLE_TS_CODES.has(d.code)
        ? tsErrorFixes(d.code, at, written, this.sources.program)
        : []);
    return {
      code: d.code > 0 ? `TS${d.code}` : null,
      source: typesugar ? "typesugar" : "typescript",
      severity: severityOf(d),
      category: data?.category ?? descriptor?.category ?? null,
      message: data?.message ?? plainMessage(d),
      notes: data?.notes ?? [],
      help:
        data?.help ??
        (!typesugar && written && at !== undefined && this.sources
          ? tsErrorHelp(d.code, at, written, this.sources.program)
          : undefined) ??
        null,
      ...span,
      related: [
        ...(data?.labels ?? []).map((l) => ({
          message: l.message,
          file: projectRelative(this.root, l.file),
          start: this.position(l.file, l.start),
          end: this.position(l.file, l.end),
        })),
        ...(d.relatedInformation ?? []).map((r) => ({
          message: ts.flattenDiagnosticMessageText(r.messageText, "\n"),
          ...this.span(r),
        })),
      ],
      explanation: data?.explanation ?? descriptor?.explanation ?? null,
      documentationUrl: data?.documentationUrl ?? descriptor?.seeAlso ?? null,
      fixes: fixes.map((f) => this.fix(f)),
    };
  }

  private fix(fix: DiagnosticFix): JsonFix {
    return {
      ...fix,
      edits: fix.edits.map((e) => ({
        file: projectRelative(this.root, e.file),
        start: this.position(e.file, e.start)!,
        end: this.position(e.file, e.end)!,
        newText: e.newText,
      })),
    };
  }

  /** The file as written, parsed; undefined when it can't be read. */
  private written(fileName: string): ts.SourceFile | undefined {
    const key = path.resolve(fileName);
    if (!this.files.has(key)) {
      const text = this.sources?.hktSources.get(key) ?? ts.sys.readFile(fileName);
      this.files.set(key, text === undefined ? undefined : parseWritten(fileName, text));
    }
    return this.files.get(key);
  }

  private position(fileName: string, offset: number): JsonPosition | null {
    const sf = this.written(fileName);
    if (!sf || offset > sf.text.length) return null;
    const { line, character } = sf.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, column: character + 1, offset };
  }

  private span(d: ts.DiagnosticRelatedInformation): Pick<JsonDiagnostic, "file" | "start" | "end"> {
    if (!d.file) return { file: null, start: null, end: null };
    const file = projectRelative(this.root, d.file.fileName);
    const steps = this.stepsFrom(d.file.fileName, d.file.text);
    if (!steps || d.start === undefined) return { file, start: null, end: null };
    let start: number | null = d.start;
    let end: number | null = d.start + (d.length ?? 0);
    for (const step of steps) {
      if (start === null) break;
      const next: number | null = step.toOriginal(start);
      const nextEnd: number | null = end === null ? null : step.toOriginal(end);
      end = next !== null && nextEnd !== null && nextEnd >= next ? nextEnd : next;
      start = next;
    }
    if (start === null) return { file, start: null, end: null };
    return {
      file,
      start: this.position(d.file.fileName, start),
      end: this.position(d.file.fileName, end ?? start),
    };
  }

  /** The rewrites from `text`, some stage of the file, back to the file as written. */
  private stepsFrom(fileName: string, text: string) {
    const written = this.written(fileName)?.text;
    if (written === undefined) return undefined;
    if (text === written) return [];
    const key = path.resolve(fileName);
    const steps: Array<{ from: string; to: string; toOriginal(pos: number): number | null }> = [];
    let current = text;
    const comprehension = this.sources?.comprehensions.get(key);
    if (comprehension && comprehension.source === current) {
      steps.push({
        from: current,
        to: comprehension.original,
        toOriginal: (pos) => comprehension.mapper.toOriginal(pos),
      });
      current = comprehension.original;
    }
    if (current !== written) {
      const hkt = rewriteHKTTypeReferences(written, key);
      // The text of something generated: a declaration file, or the expansion.
      if (!hkt.changed || !hkt.map || hkt.code !== current) return undefined;
      const mapper = createPositionMapper(hkt.map, written, hkt.code);
      steps.push({ from: current, to: written, toOriginal: (pos) => mapper.toOriginal(pos) });
    }
    return steps;
  }

  /** Data is positioned in the program's text, whatever its diagnostic was mapped to. */
  private toWritten(data: DiagnosticData): DiagnosticData {
    return mapDiagnosticData(data, (file, start, end) => {
      const text = this.sources?.program.getSourceFile(file)?.text;
      const steps = text === undefined ? undefined : this.stepsFrom(file, text);
      if (!steps) return undefined;
      let span: { start: number; end: number } | undefined = { start, end };
      for (const step of steps) {
        if (!span) return undefined;
        span = mapUnchangedSpan(step.from, step.to, step.toOriginal, span.start, span.end);
      }
      return span;
    });
  }
}

// ============================================================================
// The document
// ============================================================================

/** Write all of `text` to standard output now: the process is about to exit. */
export function writeStdout(text: string): void {
  const bytes = Buffer.from(text, "utf-8");
  let at = 0;
  while (at < bytes.length) {
    try {
      at += fs.writeSync(1, bytes, at);
    } catch (e) {
      // A full pipe whose reader is slow.
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/** The `--json` run in progress. */
export class JsonRun {
  private written = false;
  private readonly root: string;
  private lastErrors: string[] = [];
  private failures: ts.Diagnostic[] = [];

  constructor(
    private readonly command: string,
    private readonly project: string
  ) {
    this.root = path.dirname(path.resolve(project));
    // Standard output is the document's: everything else goes to stderr.
    process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
    const error = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      if (this.lastErrors.length < 50) {
        this.lastErrors.push(
          args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")
        );
      }
      error(...args);
    };
    // Whatever stops the run, there is a document.
    process.on("exit", (code) => this.stopped(code));
  }

  /** Errors that stop the run before anything is checked, such as a bad tsconfig. */
  readonly failed = (diagnostics: readonly ts.Diagnostic[]): void => {
    this.failures.push(...diagnostics);
  };

  report(
    diagnostics: readonly ts.Diagnostic[],
    sources: JsonSources,
    files: number,
    suppressed?: readonly ts.Diagnostic[]
  ): void {
    const serializer = new DiagnosticSerializer(this.root, sources);
    this.write(
      serializer.serialize(diagnostics),
      files,
      suppressed && serializer.serialize(suppressed)
    );
  }

  private stopped(exitCode: number): void {
    if (this.written) return;
    let diagnostics = new DiagnosticSerializer(this.root).serialize(this.failures);
    if (diagnostics.length === 0 && exitCode !== 0) {
      const message = this.lastErrors.join("\n").trim();
      diagnostics = [messageOnly(message || `typesugar exited with code ${exitCode}`)];
    }
    this.write(diagnostics, 0);
  }

  private write(diagnostics: JsonDiagnostic[], files: number, suppressed?: JsonDiagnostic[]): void {
    this.written = true;
    const document: JsonDocument = {
      schemaVersion: JSON_SCHEMA_VERSION,
      command: this.command,
      project: this.project,
      ...summarize(diagnostics, files),
      diagnostics,
      ...(suppressed ? { suppressed } : {}),
    };
    writeStdout(JSON.stringify(document, null, 2) + "\n");
  }
}

/** An error that is only a message, such as a bad option. */
export function messageOnly(message: string): JsonDiagnostic {
  return {
    code: null,
    source: "typesugar",
    severity: "error",
    category: null,
    message,
    notes: [],
    help: null,
    file: null,
    start: null,
    end: null,
    related: [],
    explanation: null,
    documentationUrl: null,
    fixes: [],
  };
}

export function summarize(
  diagnostics: readonly JsonDiagnostic[],
  files: number
): Pick<JsonDocument, "ok" | "summary"> {
  const count = (s: JsonDiagnostic["severity"]) =>
    diagnostics.filter((d) => d.severity === s).length;
  const errors = count("error");
  return {
    ok: errors === 0,
    summary: {
      errors,
      warnings: count("warning"),
      files,
      fixable: diagnostics.filter((d) => d.fixes.some(isAutomatic)).length,
    },
  };
}

let current: JsonRun | undefined;

/** The run's JSON output; undefined for the ordinary, human output. */
export function jsonRun(): JsonRun | undefined {
  return current;
}

/** Start JSON output when `args` (`check --json ...`) ask for it. */
export function startJsonRun(args: readonly string[]): void {
  const [command] = args;
  if (command !== "check" && command !== "build") return;
  if (!args.includes("--json") && !args.includes("--format=json")) return;
  // Help is text: a document would say that a check passed.
  if (args.includes("--help") || args.includes("-h")) return;
  current = new JsonRun(command, projectArgument(args));
}

/** The tsconfig that `args` name. */
export function projectArgument(args: readonly string[]): string {
  let project = "tsconfig.json";
  args.forEach((arg, i) => {
    if ((arg === "--project" || arg === "-p") && args[i + 1]) project = args[i + 1];
    else if (arg.startsWith("--project=")) project = arg.slice("--project=".length);
  });
  return project;
}
