/**
 * Expression-position labeled blocks (`const f = (id) => let: {...} yield:
 * ...`, `const r = sum: {...}`; PEP-066): which labels the text rewrite
 * applies to, and the rewrite itself, shared by every way typesugar builds a
 * program: the pipeline (unplugin, `transformCode`), and the CLI's `build`,
 * `check`, `watch` and `expand`, which build their own ts.Program.
 *
 * The rewrite is a text rewrite that has to happen before the program is
 * parsed (arrow-comprehension-preprocess.ts). ts-patch's `tsc` hands
 * typesugar a program that is already parsed, so it cannot do this: those
 * forms need `typesugar build` (or a bundler plugin) there.
 */

import * as ts from "typescript";
import {
  globalRegistry,
  globalResolutionScope,
  isInOptedOutScope,
  labelsOfMacro,
  scanImportsForScope,
  startsWithLabelValueTag,
  attachDiagnosticData,
  diagnosticDataFromDescriptor,
  TS9224,
  type LabeledBlockMacro,
  type LabelMacro,
} from "@typesugar/core";
import { labelImportFixes } from "@typesugar/transformer-core";
import { loadMacroPackagesFromFile } from "./macro-loader.js";
import {
  preprocessLabelExpressions,
  type LabelExpressionSyntax,
  type PreprocessDiagnostic,
} from "./arrow-comprehension-preprocess.js";
import { createPositionMapper, type PositionMapper } from "./position-mapper.js";

export type { LabelExpressionSyntax } from "./arrow-comprehension-preprocess.js";

// Each alternative matches one way only, so a failed match can't backtrack
// through every split of a run of comments.
const TRIVIA = String.raw`(?:\s|\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;

/**
 * A label on a block where the rewrite looks for one: after `=>`, `=`,
 * `return` or `default`. Any name counts, since a file may import a label
 * under any name; the file's imports then decide (labelExpressionSyntaxOf).
 */
const LABEL_IN_EXPRESSION = new RegExp(
  String.raw`(?:=>?|\breturn\b|\bdefault\b)${TRIVIA}[\p{ID_Start}$_][\p{ID_Continue}$]*${TRIVIA}:${TRIVIA}\{`,
  "u"
);

/** `yield:` in a generator is TS9223, in statement position too. */
const YIELD_LABEL = /\byield\s*:/;

/** Can `code` contain what the rewrite handles at all (a cheap text pre-filter)? */
export function mayContainLabelExpression(code: string): boolean {
  return YIELD_LABEL.test(code) || LABEL_IN_EXPRESSION.test(code);
}

const NO_LABELS: LabelExpressionSyntax = new Map();

/** The macro, when its label produces a value and so may be used as an expression. */
function valueMacro(macro: LabelMacro): LabeledBlockMacro | undefined {
  return macro.kind === "labeled-block" && macro.expandExpression ? macro : undefined;
}

/**
 * The labels `scanFile` can use in expression position: those its imports
 * bind (PEP-066 §6, under the names the file gives them) to a macro with an
 * `expandExpression`. Empty when there are none, or the file can't contain
 * one. The text rewrite commits to the macro before the AST dispatch can run,
 * so it applies to these labels only. Loads the file's macro packages first
 * (normally loaded lazily); both calls are idempotent.
 *
 * `code` is the text about to be rewritten. The pipeline's program may still
 * hold the file as an earlier transform rewrote it, which no longer has a
 * label in expression position; its imports are the same.
 */
export function labelExpressionSyntaxOf(
  scanFile: ts.SourceFile,
  program: ts.Program | undefined,
  verbose?: boolean,
  code: string = scanFile.text
): LabelExpressionSyntax {
  if (!mayContainLabelExpression(code)) return NO_LABELS;
  loadMacroPackagesFromFile(scanFile, verbose);
  scanImportsForScope(scanFile, globalResolutionScope, program);
  const syntax = new Map<string, ReadonlySet<string>>();
  for (const [label, binding] of globalResolutionScope.getLabelBindings(scanFile.fileName)) {
    const macro = valueMacro(binding.macro);
    if (macro) syntax.set(label, new Set(macro.continuationLabels));
  }
  return syntax;
}

/**
 * TS9224 at each expression-position block (`(x) => par: {…} yield: {…}`)
 * whose label a loaded macro offers but the file does not import (it is not in
 * `imported`), and which is therefore not rewritten. The statement form gets
 * the same hint from the transformer's dispatch (label-activation.ts); this
 * form never reaches it, because unrewritten it does not parse as a labeled
 * statement. Not in a file that opted out of macros. The rewrite is a dry run
 * here: its text is discarded.
 */
export function unimportedLabelExpressionHints(
  code: string,
  fileName: string,
  imported: LabelExpressionSyntax
): PreprocessDiagnostic[] {
  if (!mayContainLabelExpression(code)) return [];
  // Names only to word a hint; what a label means is decided by the imports.
  const offered = new Map<string, Set<string>>();
  for (const definition of globalRegistry.getAll()) {
    const macro = definition.kind === "labeled-block" ? valueMacro(definition) : undefined;
    if (!macro) continue;
    for (const label of labelsOfMacro(macro)) {
      if (imported.has(label)) continue;
      const continuations = offered.get(label) ?? new Set<string>();
      for (const c of macro.continuationLabels ?? []) continuations.add(c);
      offered.set(label, continuations);
    }
  }
  const sites = preprocessLabelExpressions(code, fileName, offered).sites ?? [];
  if (sites.length === 0) return [];
  const scanFile = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false);
  if (isInOptedOutScope(scanFile, scanFile, globalResolutionScope, "macros")) return [];
  return sites.map((site) => {
    const offers = globalRegistry.findLabelMacros(site.label).filter((m) => valueMacro(m));
    const modules = [...new Set(offers.flatMap((m) => (m.syntaxModule ? [m.syntaxModule] : [])))];
    const help =
      modules.length > 0
        ? `Add \`import "${modules[0]}";\` to bring ${site.label}: into this file.`
        : `Import ${site.label} from the syntax module of the ${offers[0].name} macro.`;
    const macroNames = [...new Set(offers.map((m) => m.name))].join(" / ");
    const message = `'${site.label}:' matches the ${macroNames} macro, but this file does not import it`;
    return {
      code: TS9224.code,
      start: site.start,
      length: site.length,
      message: `[typesugar] [TS9224] ${message}\n  = help: ${help}`,
      severity: "warning",
      data: diagnosticDataFromDescriptor(TS9224, {
        message,
        help,
        fixes: labelImportFixes(scanFile, offers, true),
      }),
    };
  });
}

/** One file's label-expression rewrite, for a CLI program. */
export interface ProgramLabelRewrite {
  /** The text before the rewrite (the program's, already HKT-preprocessed). */
  original: string;
  /** The rewritten text to serve to the next program. */
  source: string;
  /** Rewritten → original positions, for the diagnostics of the next program. */
  mapper: PositionMapper;
  /** The rewrite's own diagnostics (TS9223, TS9224), in `original`'s positions. */
  diagnostics: PreprocessDiagnostic[];
}

/**
 * The rewrite of every source file of `program` that imports a label it can
 * use in expression position, keyed by resolved file name. The CLI
 * serves `source` through its host and rebuilds the program once (as the
 * pipeline does through its host), and maps the new program's diagnostics
 * back with `mapper`.
 */
export function rewriteProgramLabelExpressions(
  program: ts.Program,
  resolve: (fileName: string) => string,
  verbose?: boolean
): Map<string, ProgramLabelRewrite> {
  const rewrites = new Map<string, ProgramLabelRewrite>();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || program.isSourceFileFromExternalLibrary(sf)) continue;
    const syntax = labelExpressionSyntaxOf(sf, program, verbose);
    if (syntax.size === 0) continue;
    const rw = rewriteLabelExpressions(sf.text, sf.fileName, syntax);
    if (rw) rewrites.set(resolve(sf.fileName), rw);
  }
  return rewrites;
}

/**
 * One file's rewrite for the labels of `syntax` (labelExpressionSyntaxOf),
 * or undefined when the rewrite changes nothing and reports nothing. `watch`
 * calls this per file read, as it serves the text.
 */
export function rewriteLabelExpressions(
  text: string,
  fileName: string,
  syntax: LabelExpressionSyntax
): ProgramLabelRewrite | undefined {
  const result = preprocessLabelExpressions(text, fileName, syntax);
  const diagnostics = [
    ...result.diagnostics,
    ...unimportedLabelExpressionHints(text, fileName, syntax),
  ];
  if (!result.changed && diagnostics.length === 0) return undefined;
  return {
    original: text,
    source: result.source,
    mapper: createPositionMapper(result.sourceMap ?? null, text, result.source),
    diagnostics,
  };
}

/**
 * A diagnostic of a program built from rewritten text, moved to the position
 * it has in the text before the rewrite (and that text's SourceFile, so its
 * line and column are the user's); undefined for one on the preprocessor's
 * own `__labelvalue_N` tag, which the user didn't write.
 */
export function mapRewrittenDiagnostic(
  d: ts.Diagnostic,
  rewrites: ReadonlyMap<string, ProgramLabelRewrite>,
  resolve: (fileName: string) => string,
  originalFile: (fileName: string, text: string) => ts.SourceFile
): ts.Diagnostic | undefined {
  if (!d.file || d.start === undefined) return d;
  const rw = rewrites.get(resolve(d.file.fileName));
  if (!rw) return d;
  // The preprocessor's own tag (`__labelvalue_N`, which the transformer replaces):
  // text the user didn't write, so not an error in their code.
  if (startsWithLabelValueTag(rw.source, d.start)) return undefined;
  const start = rw.mapper.toOriginal(d.start);
  if (start === null) return { ...d, file: originalFile(d.file.fileName, rw.original), start: 0 };
  const end = d.length !== undefined ? rw.mapper.toOriginal(d.start + d.length) : null;
  return {
    ...d,
    file: originalFile(d.file.fileName, rw.original),
    start,
    length: end !== null && end >= start ? end - start : d.length,
  };
}

/** The rewrite's own diagnostics (TS9223, TS9224) as ts.Diagnostics in the original text. */
export function preprocessorDiagnostics(
  rewrites: ReadonlyMap<string, ProgramLabelRewrite>,
  fileNameOf: (resolved: string) => string,
  originalFile: (fileName: string, text: string) => ts.SourceFile
): ts.Diagnostic[] {
  const out: ts.Diagnostic[] = [];
  for (const [resolved, rw] of rewrites) {
    const fileName = fileNameOf(resolved);
    for (const d of rw.diagnostics) {
      const diagnostic: ts.Diagnostic = {
        file: originalFile(fileName, rw.original),
        start: d.start,
        length: d.length,
        messageText: d.message,
        category:
          d.severity === "error" ? ts.DiagnosticCategory.Error : ts.DiagnosticCategory.Warning,
        code: d.code,
      };
      if (d.data) attachDiagnosticData(diagnostic, d.data);
      out.push(diagnostic);
    }
  }
  return out;
}
