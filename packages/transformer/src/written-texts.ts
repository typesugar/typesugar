/**
 * The way back from the text a CLI program has of a file to the text as written: through
 * the label rewrite (label-expression-gate.ts), then the `F<A>` one (hkt-rewriter.ts).
 */

import * as ts from "typescript";
import { attachDiagnosticData, startsWithLabelValueTag } from "@typesugar/core";
import { diagnosticAsWritten, type WrittenText } from "@typesugar/transformer-core";
import type { ProgramLabelRewrite } from "./label-expression-gate.js";
import { rewriteHKTTypeReferences } from "./hkt-rewriter.js";
import { createPositionMapper } from "./position-mapper.js";

/** One rewrite of a file's text, read backwards. */
export interface TextLayer {
  readonly from: string;
  readonly to: string;
  toOriginal(pos: number): number | null;
}

export interface LayeredText extends WrittenText {
  /** From the program's text to the one as written. */
  readonly layers: readonly TextLayer[];
}

export class WrittenTexts {
  private readonly texts = new Map<
    string,
    { labels?: ProgramLabelRewrite; source?: string; text?: LayeredText }
  >();
  private readonly files = new Map<string, ts.SourceFile>();

  /**
   * `labels` are the label rewrites, and `kinds` the text as written of the files whose
   * `F<A>` is rewritten, by `key` of the file's name. Both are read anew each time: `watch`
   * changes them.
   */
  constructor(
    private readonly labels: ReadonlyMap<string, ProgramLabelRewrite>,
    private readonly kinds: ReadonlyMap<string, string>,
    private readonly key: (fileName: string) => string
  ) {}

  /** Undefined when the program has the file as written. */
  of(fileName: string): LayeredText | undefined {
    const key = this.key(fileName);
    const labels = this.labels.get(key);
    const source = this.kinds.get(key);
    let known = this.texts.get(key);
    if (!known || known.labels !== labels || known.source !== source) {
      const layers = [...labelLayer(labels), ...kindLayer(fileName, source)];
      const text = layers.at(-1)?.to;
      known = { labels, source, text: text === undefined ? undefined : { text, layers } };
      this.texts.set(key, known);
    }
    return known.text;
  }

  /**
   * A diagnostic of the program where it was written. Undefined for one on the label
   * rewrite's own `__labelvalue_N`, which the transformer replaces.
   */
  readonly diagnostic = (d: ts.Diagnostic): ts.Diagnostic | undefined => {
    if (d.file && d.start !== undefined) {
      const labels = this.labels.get(this.key(d.file.fileName));
      if (labels && startsWithLabelValueTag(labels.source, d.start)) return undefined;
    }
    const moved = this.moved(d);
    if (!d.relatedInformation) return moved;
    return { ...moved, relatedInformation: d.relatedInformation.map((r) => this.moved(r)) };
  };

  readonly diagnostics = (ds: readonly ts.Diagnostic[]): ts.Diagnostic[] =>
    ds.flatMap((d) => this.diagnostic(d) ?? []);

  /** The label rewrite's own diagnostics (TS9223, TS9224) of `rewrites`. */
  labelDiagnostics(
    rewrites: ReadonlyMap<string, ProgramLabelRewrite>,
    program: ts.Program
  ): ts.Diagnostic[] {
    const out: ts.Diagnostic[] = [];
    for (const { fileName } of program.getSourceFiles()) {
      const key = this.key(fileName);
      const rw = rewrites.get(key);
      if (!rw || rw.diagnostics.length === 0) continue;
      const layers = kindLayer(fileName, this.kinds.get(key));
      const written = { text: layers[0]?.to ?? rw.original, layers };
      const file = this.file(fileName, written.text);
      for (const { code, message, severity, start, length, data } of rw.diagnostics) {
        const { Error, Warning } = ts.DiagnosticCategory;
        const category = severity === "error" ? Error : Warning;
        const d = { file, start, length, messageText: message, category, code };
        out.push(diagnosticAsWritten(d, written, file));
        if (data) attachDiagnosticData(out[out.length - 1], data);
      }
    }
    return out;
  }

  private moved<D extends ts.DiagnosticRelatedInformation>(d: D): D {
    if (!d.file) return d;
    const { fileName } = d.file;
    const written = this.of(fileName);
    return written ? diagnosticAsWritten(d, written, this.file(fileName, written.text)) : d;
  }

  private file(fileName: string, text: string): ts.SourceFile {
    let file = this.files.get(fileName);
    if (file?.text !== text) {
      file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
      this.files.set(fileName, file);
    }
    return file;
  }
}

function labelLayer(rw: ProgramLabelRewrite | undefined): TextLayer[] {
  if (!rw || rw.source === rw.original) return [];
  return [{ from: rw.source, to: rw.original, toOriginal: (pos) => rw.mapper.toOriginal(pos) }];
}

function kindLayer(fileName: string, source: string | undefined): TextLayer[] {
  if (source === undefined) return [];
  const { changed, map, code } = rewriteHKTTypeReferences(source, fileName);
  if (!changed || !map) return [];
  const mapper = createPositionMapper(map, source, code);
  return [{ from: code, to: source, toOriginal: (pos) => mapper.toOriginal(pos) }];
}
