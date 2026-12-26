/**
 * Expression-position labeled blocks (`const f = (id) => seq: {...} yield:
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
  attachDiagnosticData,
  globalRegistry,
  globalResolutionScope,
  isInOptedOutScope,
  labelsOfMacro,
  scanImportsForScope,
  diagnosticDataFromDescriptor,
  TS9224,
  type LabeledBlockMacro,
  type LabelMacro,
  isProjectSource,
} from "@typesugar/core";
import { labelImportFixes } from "@typesugar/transformer-core";
import { loadMacroPackagesFromFile } from "./macro-loader.js";
import {
  preprocessLabelExpressions,
  type LabelExpressionSyntax,
  type PreprocessDiagnostic,
  type PreprocessResult,
} from "./arrow-comprehension-preprocess.js";
import { hasHKTPatterns, isHKTSource, rewriteHKTTypeReferences } from "./hkt-rewriter.js";
import { createPositionMapper, type PositionMapper } from "./position-mapper.js";
import { composeSourceMapChain, type RawSourceMap } from "./source-map-utils.js";

export type { LabelExpressionSyntax } from "./arrow-comprehension-preprocess.js";

// Each alternative matches one way only, so a failed match can't backtrack
// through every split of a run of comments.
const TRIVIA = String.raw`(?:\s|\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;

/**
 * A name on a block, or on an object literal or type: a file may import a
 * label under any name, so its imports decide (labelExpressionSyntaxOf).
 */
const LABEL_ON_BLOCK = new RegExp(
  // From a name's start only: else a long run of letters is tried from each of them.
  String.raw`(?<![\p{ID_Continue}$])[\p{ID_Start}$_][\p{ID_Continue}$]*${TRIVIA}:${TRIVIA}\{`,
  "u"
);

/** `yield:` in a generator is TS9223, in statement position too. */
const YIELD_LABEL = /\byield\s*:/;

/** Can `code` contain what the rewrite handles at all (a cheap text pre-filter)? */
export function mayContainLabelExpression(code: string): boolean {
  return YIELD_LABEL.test(code) || LABEL_ON_BLOCK.test(code);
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
 * `preprocessLabelExpressions` of a file's text, whose `F<A>` is rewritten already
 * (hkt-rewriter.ts), and then the `F<A>` that this brings into view. The text as written
 * parses only up to such a block, and not at all below one in a template.
 */
export function rewriteLabeledText(
  code: string,
  fileName: string,
  syntax: LabelExpressionSyntax
): PreprocessResult {
  const labels = preprocessLabelExpressions(code, fileName, syntax);
  if (!labels.changed || !isHKTSource(fileName) || !hasHKTPatterns(labels.source)) return labels;
  const kinds = rewriteHKTTypeReferences(labels.source, fileName);
  if (!kinds.changed) return labels;
  const sourceMap = composeSourceMapChain([kinds.map, labels.sourceMap]) ?? undefined;
  return { ...labels, source: kinds.code, sourceMap };
}

/**
 * TS9224 at each expression-position block (`(x) => par: {…} yield: {…}`)
 * whose label a loaded macro offers but the file does not import (it is not in
 * `imported`), and which is therefore not rewritten. What parses as a labeled
 * statement (on the line after a `return`, too) gets the same hint from the
 * transformer's dispatch (label-activation.ts), which this form never reaches.
 * Not in a file that opted out of macros. The rewrite is a dry run here: its
 * text is discarded.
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
  const statements = labeledStatementStarts(scanFile);
  return sites
    .filter((site) => !statements.has(site.start))
    .map((site) => {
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

function labeledStatementStarts(sf: ts.SourceFile): ReadonlySet<number> {
  const starts = new Set<number>();
  // Explicit stack, not recursion: a long `1 + 1 + ...` nests as deep as it is long.
  const stack: ts.Node[] = [sf];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (ts.isLabeledStatement(node)) starts.add(node.getStart(sf));
    ts.forEachChild(node, (child) => void stack.push(child));
  }
  return starts;
}

/** One file's label-expression rewrite, for a CLI program. */
export interface ProgramLabelRewrite {
  /** The text before the rewrite (the program's, already HKT-preprocessed). */
  original: string;
  /** The rewritten text to serve to the next program. */
  source: string;
  /** Rewritten → original positions, for the diagnostics of the next program. */
  mapper: PositionMapper;
  /** What `mapper` is made from. */
  map: RawSourceMap | null;
  /** The rewrite's own diagnostics (TS9223), in `original`'s positions. */
  diagnostics: PreprocessDiagnostic[];
}

const isRewritten = (rw: ProgramLabelRewrite): boolean => rw.source !== rw.original;

/**
 * Rewrites every source file of `program` that uses a label it imports in expression
 * position. `rebuild` serves the text of the files found and gives the program with it (as
 * the pipeline does through its host). An import below a block in a template only shows in
 * that program, so this goes on until none has a new file. Returns the last program, and the
 * rewrites by resolved file name, whose `mapper`s map its diagnostics back.
 */
export function rewriteProgramLabelExpressions(
  program: ts.Program,
  resolve: (fileName: string) => string,
  rebuild: (found: ReadonlyMap<string, ProgramLabelRewrite>, old: ts.Program) => ts.Program,
  verbose?: boolean
): { program: ts.Program; rewrites: Map<string, ProgramLabelRewrite> } {
  const rewrites = new Map<string, ProgramLabelRewrite>();
  const seen = new Set<string>();
  for (;;) {
    const found = new Map<string, ProgramLabelRewrite>();
    for (const sf of program.getSourceFiles()) {
      if (!isProjectSource(program, sf)) continue;
      const resolved = resolve(sf.fileName);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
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
 * or undefined when the rewrite changes nothing and reports nothing. `watch`
 * calls this per file read, as it serves the text.
 */
export function rewriteLabelExpressions(
  text: string,
  fileName: string,
  syntax: LabelExpressionSyntax
): ProgramLabelRewrite | undefined {
  const { changed, source, sourceMap, diagnostics } = rewriteLabeledText(text, fileName, syntax);
  if (!changed && diagnostics.length === 0) return undefined;
  const mapper = createPositionMapper(sourceMap ?? null, text, source);
  return { original: text, source, mapper, map: sourceMap ?? null, diagnostics };
}

/**
 * The TS9224 hints of `program`'s files (unimportedLabelExpressionHints), positioned in its
 * text: of those that don't parse, as a block in an expression doesn't when nothing rewrites
 * it. To be called once the program's macro packages are loaded: before, nothing offers a
 * label to a file that imports no typesugar package.
 */
export function labelExpressionHints(program: ts.Program, verbose?: boolean): ts.Diagnostic[] {
  return program.getSourceFiles().flatMap((file) => {
    if (!isProjectSource(program, file)) return [];
    if (program.getSyntacticDiagnostics(file).length === 0) return [];
    const syntax = labelExpressionSyntaxOf(file, program, verbose);
    const hints = unimportedLabelExpressionHints(file.text, file.fileName, syntax);
    return hints.map((hint) => preprocessDiagnosticIn(file, hint));
  });
}

/** `d`, positioned in the text of `file`. */
export function preprocessDiagnosticIn(
  file: ts.SourceFile,
  d: PreprocessDiagnostic
): ts.Diagnostic {
  const { code, start, length, message, severity, data } = d;
  const { Error, Warning } = ts.DiagnosticCategory;
  const category = severity === "error" ? Error : Warning;
  return attachDiagnosticData({ file, start, length, messageText: message, category, code }, data);
}
