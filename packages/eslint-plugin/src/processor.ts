/**
 * The lightweight ESLint processor.
 *
 * ESLint lints the source as written, with two changes: decorators in places
 * the parser rejects are commented out, and HKT type references are rewritten
 * (`F<A>` to `Kind<F, A>`), because type-aware rules see an error type
 * otherwise. The reports that remain wrong, because a macro gives the syntax
 * another meaning, are dropped in postprocess (macro-syntax.ts).
 *
 * An autofix is kept only when it provably edits identical original text
 * (mapping.ts).
 */

import type { Linter, Rule } from "eslint";
import * as ts from "typescript";
import {
  rewriteHKTTypeReferences,
  hasHKTPatterns,
  assertSupportedTypeScript,
} from "@typesugar/transformer";
import { createPositionMapper } from "@typesugar/transformer/position-mapper";
import {
  commentOutMisplacedDecorators,
  isInTypesugarImport,
  readMacroSyntax,
  type MacroSyntax,
} from "./macro-syntax.js";
import {
  LineIndex,
  mapMessages,
  ruleName,
  stripBom,
  UNUSED_RULES,
  type MappingState,
} from "./mapping.js";
import { PLUGIN_VERSION } from "./version.js";

const isTypeScriptFile = (filename: string): boolean => /\.([cm]?ts|tsx)$/.test(filename);

function transformSource(fileName: string, source: string): MappingState {
  try {
    // Same length as `source`, so the HKT map is the only one needed.
    const commented = commentOutMisplacedDecorators(fileName, source);
    const hkt = hasHKTPatterns(commented)
      ? rewriteHKTTypeReferences(commented, fileName)
      : { code: commented, map: null };
    const mapper = hkt.map ? createPositionMapper(hkt.map, commented, hkt.code) : null;
    return {
      originalSource: source,
      transformedSource: hkt.code,
      toOriginal: (offset) => (mapper ? mapper.toOriginal(offset) : offset),
    };
  } catch (error) {
    console.warn(`[typesugar-eslint] Transform failed for ${fileName}:`, error);
    return { originalSource: source, transformedSource: source, toOriginal: (o) => o };
  }
}

/** The identifier written at `offset`, or "". */
function identifierAt(text: string, offset: number): string {
  const identifier = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy;
  identifier.lastIndex = offset;
  return identifier.exec(text)?.[0] ?? "";
}

/** Is a report of `rule` at `offset` about how the source is written, not about the code that runs? */
function isMacroArtefact(
  rule: string,
  offset: number,
  source: string,
  syntax: MacroSyntax
): boolean {
  switch (rule) {
    case "no-unused-labels":
    case "no-labels":
      return syntax.labels.has(offset);
    case "no-unused-expressions":
      return syntax.expressions.has(offset);
    case "no-empty":
      return syntax.guardBodies.has(offset);
    case "no-constant-binary-expression":
      return syntax.patterns.some(([start, end]) => offset >= start && offset < end);
  }
  if (!UNUSED_RULES.has(rule)) return false;
  const name = identifierAt(source, offset);
  return (
    syntax.usedNames.has(name) ||
    (syntax.importedNames.has(offset) && syntax.calledMembers.has(name)) ||
    syntax.usedExtensions.has(offset) ||
    isInTypesugarImport(syntax.imports, offset)
  );
}

/**
 * `message` without the edits that could change what a macro does:
 *
 * - removing an unused import, or making one type-only. `p.show()` can use an
 *   imported instance, and `p.dist(q)` a function in an `import * as`
 *   namespace, but only the type checker knows;
 * - replacing a whole declaration that has a decorator ESLint didn't see, or a
 *   JSDoc tag TypeScript doesn't know, as macros' tags are. It would stay
 *   behind and apply to the next declaration.
 */
function withoutUnsafeFixes(
  message: Linter.LintMessage,
  offset: number,
  syntax: MacroSyntax
): Linter.LintMessage {
  if (!message.fix && !message.suggestions) return message;
  const rule = ruleName(message.ruleId);
  const changesImport =
    rule === "consistent-type-imports" ||
    (UNUSED_RULES.has(rule) && syntax.importedNames.has(offset));
  const isSafe = ({ range }: Rule.Fix): boolean =>
    !changesImport &&
    !syntax.decorated.some(([start, end]) => range[0] <= start && range[1] >= end);
  const { fix, suggestions, ...rest } = message;
  const safeSuggestions = suggestions?.filter((s) => isSafe(s.fix)) ?? [];
  return {
    ...rest,
    ...(fix && isSafe(fix) ? { fix } : {}),
    ...(safeSuggestions.length > 0 ? { suggestions: safeSuggestions } : {}),
  };
}

/**
 * Create the ESLint processor
 */
export function createProcessor(): Linter.Processor {
  // Reject TypeScript 7 (no JS compiler API) with one clear message when the
  // plugin loads, not on the first file. Memoized.
  assertSupportedTypeScript(ts);
  // Each entry is removed when its postprocess runs, so a long-lived ESLint
  // process (an editor) doesn't retain every file it has linted.
  const fileStates = new Map<string, MappingState>();

  return {
    meta: {
      name: "typesugar",
      version: PLUGIN_VERSION,
    },

    supportsAutofix: true,

    preprocess(text: string, filename: string): string[] {
      if (!isTypeScriptFile(filename)) return [text];
      // ESLint parses — and applies fixes to — the BOM-less text.
      const state = transformSource(filename, stripBom(text));
      fileStates.set(filename, state);
      return [state.transformedSource];
    },

    postprocess(messages: Linter.LintMessage[][], filename: string): Linter.LintMessage[] {
      const state = fileStates.get(filename);
      fileStates.delete(filename);
      if (!state) return messages.flat();

      const source = state.originalSource;
      const mapped = mapMessages(messages.flat(), state);
      if (mapped.length === 0) return mapped;

      const syntax = readMacroSyntax(filename, source);
      const index = new LineIndex(source);
      return mapped.flatMap((m) => {
        if (!m.ruleId || m.line === undefined || m.column === undefined) return [m];
        const offset = index.toOffset(m.line, m.column);
        if (isMacroArtefact(ruleName(m.ruleId), offset, source, syntax)) return [];
        return [withoutUnsafeFixes(m, offset, syntax)];
      });
    },
  };
}
