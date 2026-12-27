/**
 * The rewrites of a text that a program has to be made with, for the CLI's `build`, `check`,
 * `watch` and `expand` and for `emitDeclarations`, which make their own programs (the
 * pipeline has its own, by its host): labeled blocks in expressions
 * (label-expression-gate.ts), and then calls of extensions as calls of functions
 * (transformer-core's function-calls.ts), which needs the types of a program with the first.
 */

import * as ts from "typescript";
import { isProjectSource, type RawSourceMap } from "@typesugar/core";
import { FunctionCalls, type WrittenFile } from "@typesugar/transformer-core";
import type { PreprocessDiagnostic } from "./arrow-comprehension-preprocess.js";
import {
  labelExpressionSyntaxOf,
  mayHaveLabelExpression,
  rewriteLabeledText,
} from "./label-expression-gate.js";
import type { LabelExpressionSyntax } from "./label-expression-gate.js";
import { loadMacroPackages } from "./macro-loader.js";
import { createPositionMapper, type PositionMapper } from "./position-mapper.js";
import { composeSourceMapChain } from "./source-map-utils.js";

/** One file's text for a program, and the way back from it. */
export interface TextRewrite {
  /** The text before (the first program's, already HKT-preprocessed). */
  readonly original: string;
  /** The text to serve to the next program. */
  readonly source: string;
  /** Rewritten → original positions, for the diagnostics of the next program. */
  readonly mapper: PositionMapper;
  /** What `mapper` is made from. */
  readonly map: RawSourceMap | null;
  /** The label rewrite's own diagnostics (TS9223), in `original`'s positions. */
  readonly diagnostics: readonly PreprocessDiagnostic[];
}

/** By resolved file name (or another key of it). */
export type TextRewrites = ReadonlyMap<string, TextRewrite>;

/** The next program, made after `old`, with the texts of `found`. */
type Rebuild = (found: TextRewrites, old: ts.Program) => ts.Program;

export interface RewrittenProgram {
  readonly program: ts.Program;
  readonly rewrites: TextRewrites;
}

const isRewritten = ({ source, original }: TextRewrite): boolean => source !== original;

/** Both rewrites of `program`'s files: the last program, and what was done to each file. */
export function rewriteProgramTexts(
  program: ts.Program,
  resolve: (fileName: string) => string,
  rebuild: Rebuild,
  verbose?: boolean
): RewrittenProgram {
  const labels = rewriteProgramLabelExpressions(program, resolve, rebuild, verbose);
  const calls = writeProgramCalls(labels.program, resolve, labels.rewrites, rebuild, verbose);
  return { program: calls.program, rewrites: new Map([...labels.rewrites, ...calls.rewrites]) };
}

/**
 * Rewrites every source file of `program` that uses a label it imports in expression
 * position. An import below a block in a template only shows in the program with the
 * rewritten text, so this goes on until none has a new file.
 */
function rewriteProgramLabelExpressions(
  program: ts.Program,
  resolve: (fileName: string) => string,
  rebuild: Rebuild,
  verbose?: boolean
): RewrittenProgram {
  const rewrites = new Map<string, TextRewrite>();
  const seen = new Set<string>();
  let isPrepared = false;
  for (;;) {
    const found = new Map<string, TextRewrite>();
    for (const sf of program.getSourceFiles()) {
      if (!isProjectSource(program, sf)) continue;
      const resolved = resolve(sf.fileName);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      if (!mayHaveLabelExpression(program, sf)) continue;
      // All of them: a label can come through a file of the project that alone imports its package.
      if (!isPrepared) loadMacroPackages(program, verbose);
      isPrepared = true;
      const syntax = labelExpressionSyntaxOf(sf, program, verbose);
      const rw = rewriteLabelExpressions(sf.text, sf.fileName, syntax);
      if (rw) found.set(resolved, rw);
    }
    for (const [resolved, rw] of found) rewrites.set(resolved, rw);
    if (![...found.values()].some(isRewritten)) return { program, rewrites };
    program = rebuild(found, program);
  }
}

/**
 * One file's rewrite for the labels of `syntax` (labelExpressionSyntaxOf),
 * or undefined when the rewrite changes nothing and reports nothing.
 */
function rewriteLabelExpressions(
  text: string,
  fileName: string,
  syntax: LabelExpressionSyntax
): TextRewrite | undefined {
  const { changed, source, sourceMap, diagnostics } = rewriteLabeledText(text, fileName, syntax);
  if (!changed && diagnostics.length === 0) return undefined;
  const mapper = createPositionMapper(sourceMap ?? null, text, source);
  return { original: text, source, mapper, map: sourceMap ?? null, diagnostics };
}

/**
 * Writes the calls of extensions that need it as calls of functions, in the files of
 * `program`, whose label rewrites are `labels`. The result has only the files with such calls,
 * each with both rewrites.
 */
export function writeProgramCalls(
  program: ts.Program,
  resolve: (fileName: string) => string,
  labels: Pick<TextRewrites, "get">,
  rebuild: Rebuild,
  verbose?: boolean
): RewrittenProgram {
  const first = program;
  const calls = new FunctionCalls(
    (file) => isProjectSource(first, file),
    () => loadMacroPackages(first, verbose)
  );
  const rewrites = new Map<string, TextRewrite>();
  for (;;) {
    const found = new Map<string, TextRewrite>();
    for (const [file, written] of calls.next(program)) {
      const resolved = resolve(file.fileName);
      found.set(resolved, after(labels.get(resolved), written));
    }
    if (found.size === 0) return { program, rewrites };
    for (const [resolved, rw] of found) rewrites.set(resolved, rw);
    program = rebuild(found, program);
  }
}

/**
 * Has `host` keep the files that it parses, so that a program made after another only has those
 * parsed that a rewrite changed. Returns what forgets some, by `key` of their names.
 */
export function keepParsedFiles(
  host: ts.CompilerHost,
  key: (fileName: string) => string
): (changed: Iterable<string>) => void {
  const kept = new Map<string, ts.SourceFile | undefined>();
  const parse = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, ...rest) => {
    const at = key(fileName);
    if (!kept.has(at)) kept.set(at, parse(fileName, ...rest));
    return kept.get(at);
  };
  return (changed) => {
    for (const file of changed) kept.delete(file);
  };
}

function after(labels: TextRewrite | undefined, written: WrittenFile): TextRewrite {
  const { source } = written;
  const original = labels?.original ?? written.original;
  const map = composeSourceMapChain([written.sourceMap, labels?.map ?? null]);
  const mapper = createPositionMapper(map, original, source);
  return { original, source, mapper, map, diagnostics: labels?.diagnostics ?? [] };
}

/** What TypeScript's own types leave out: told of a file that a program has and the next one hasn't. */
interface ReleasingHost extends ts.CompilerHost {
  onReleaseOldSourceFile?(file: ts.SourceFile, ...rest: unknown[]): void;
}

/**
 * The files with the texts of `rewriteProgramTexts`, for the programs of `watch`. The same text
 * is the same file as a cycle before, by which the next one knows that nothing changed in it.
 */
export class WrittenFiles {
  /** Of this cycle and the last, by `key`: a file can have a text with its labels and one with its calls too. */
  private files = new Map<string, ts.SourceFile[]>();
  private lastFiles = new Map<string, ts.SourceFile[]>();
  /** The host's own file, by the one that a program has in its place. */
  private readonly ownFiles = new WeakMap<ts.SourceFile, ts.SourceFile>();

  constructor(private readonly key: (fileName: string) => string) {}

  /**
   * `host` for the first program of a cycle. It stops watching a file of its own once a program
   * has gone on without it.
   */
  begin(host: ReleasingHost): ReleasingHost {
    this.lastFiles = this.files;
    this.files = new Map();
    return {
      ...host,
      onReleaseOldSourceFile: (file, ...rest) =>
        host.onReleaseOldSourceFile?.(this.ownFiles.get(file) ?? file, ...rest),
    };
  }

  /** `host`, with `texts` in place of those that it reads. */
  serving(host: ts.CompilerHost, texts: ReadonlyMap<string, string>): ts.CompilerHost {
    const written = (own: ts.SourceFile, options: Parameters<typeof host.getSourceFile>[1]) => {
      const key = this.key(own.fileName);
      const text = texts.get(key);
      if (text === undefined) return own;
      const hasText = (f: ts.SourceFile): boolean => f.text === text;
      const files = this.files.get(key) ?? [];
      let file = files.find(hasText);
      if (!file) {
        file = this.lastFiles.get(key)?.find(hasText);
        if (!file) {
          file = ts.createSourceFile(own.fileName, text, options, true);
          // By which the builder knows a file that has changed.
          Object.assign(file, { version: ts.sys.createHash?.(text) ?? text });
        }
        this.files.set(key, [...files, file]);
      }
      this.ownFiles.set(file, own);
      return file;
    };
    const { getSourceFileByPath: byPath } = host;
    return {
      ...host,
      getSourceFile: (fileName, options, ...rest) => {
        const own = host.getSourceFile(fileName, options, ...rest);
        return own && written(own, options);
      },
      // What TypeScript calls where there is one.
      getSourceFileByPath:
        byPath &&
        ((fileName, at, options, ...rest) => {
          const own = byPath.call(host, fileName, at, options, ...rest);
          return own && written(own, options);
        }),
    };
  }
}
