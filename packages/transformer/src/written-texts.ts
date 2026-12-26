/**
 * The way back from the text a CLI program has of a file to the text as written: through
 * the rewrites of program-texts.ts, then the `F<A>` one (hkt-rewriter.ts).
 */

import * as ts from "typescript";
import { startsWithLabelValueTag, type RawSourceMap } from "@typesugar/core";
import { diagnosticAsWritten, type WrittenText } from "@typesugar/transformer-core";
import { preprocessDiagnosticIn } from "./label-expression-gate.js";
import { rewriteHKTTypeReferences } from "./hkt-rewriter.js";
import { createPositionMapper } from "./position-mapper.js";
import type { TextRewrite, TextRewrites } from "./program-texts.js";

/** One rewrite of a file's text, read backwards. */
export interface TextLayer {
  readonly from: string;
  readonly to: string;
  toOriginal(pos: number): number | null;
  /** The same as a source map. */
  readonly map: RawSourceMap | null;
}

export interface LayeredText extends WrittenText {
  /** From the program's text to the one as written. */
  readonly layers: readonly TextLayer[];
}

export class WrittenTexts {
  private readonly texts = new Map<
    string,
    { rewrite?: TextRewrite; source?: string; text?: LayeredText }
  >();
  private readonly files = new Map<string, ts.SourceFile>();

  /**
   * `rewrites` are those of program-texts.ts, and `kinds` the text as written of the files
   * whose `F<A>` is rewritten, by `key` of the file's name. Both are read anew each time:
   * `watch` changes them.
   */
  constructor(
    private readonly rewrites: Pick<TextRewrites, "get">,
    private readonly kinds: ReadonlyMap<string, string>,
    private readonly key: (fileName: string) => string
  ) {}

  /** Undefined when the program has the file as written. */
  of(fileName: string): LayeredText | undefined {
    const key = this.key(fileName);
    const rewrite = this.rewrites.get(key);
    const source = this.kinds.get(key);
    let known = this.texts.get(key);
    if (!known || known.rewrite !== rewrite || known.source !== source) {
      const layers = [...rewriteLayer(rewrite), ...kindLayer(fileName, source)];
      const text = layers.at(-1)?.to;
      known = { rewrite, source, text: text === undefined ? undefined : { text, layers } };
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
      const rewrite = this.rewrites.get(this.key(d.file.fileName));
      if (rewrite && startsWithLabelValueTag(rewrite.source, d.start)) return undefined;
    }
    const moved = this.moved(d);
    if (!d.relatedInformation) return moved;
    return { ...moved, relatedInformation: d.relatedInformation.map((r) => this.moved(r)) };
  };

  readonly diagnostics = (ds: readonly ts.Diagnostic[]): ts.Diagnostic[] =>
    ds.flatMap((d) => this.diagnostic(d) ?? []);

  /** The label rewrite's own diagnostics (TS9223), of `program`'s files. */
  labelDiagnostics(program: ts.Program): ts.Diagnostic[] {
    const out: ts.Diagnostic[] = [];
    for (const { fileName } of program.getSourceFiles()) {
      const key = this.key(fileName);
      const rw = this.rewrites.get(key);
      if (!rw || rw.diagnostics.length === 0) continue;
      const layers = kindLayer(fileName, this.kinds.get(key));
      const written = { text: layers[0]?.to ?? rw.original, layers };
      const file = this.file(fileName, written.text);
      for (const d of rw.diagnostics) {
        out.push(diagnosticAsWritten(preprocessDiagnosticIn(file, d), written, file));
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

function rewriteLayer(rw: TextRewrite | undefined): TextLayer[] {
  if (!rw || rw.source === rw.original) return [];
  const { source: from, original: to, mapper, map } = rw;
  return [{ from, to, map, toOriginal: (pos) => mapper.toOriginal(pos) }];
}

function kindLayer(fileName: string, source: string | undefined): TextLayer[] {
  if (source === undefined) return [];
  const { changed, map, code } = rewriteHKTTypeReferences(source, fileName);
  if (!changed || !map) return [];
  const mapper = createPositionMapper(map, source, code);
  return [{ from: code, to: source, map, toOriginal: (pos) => mapper.toOriginal(pos) }];
}
