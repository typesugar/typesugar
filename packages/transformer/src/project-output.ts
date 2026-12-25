/** Writing what the project's own TypeScript 7.1 makes of the expanded program. */

import * as path from "node:path";
import * as ts from "typescript";
import type { ExpandedCheckFile } from "@typesugar/transformer-core";
import { hasInlineMap, isSourceMap, mapInlineThrough, mapThrough } from "./output-maps.js";
import type { OutputOf7, ProgramOf7 } from "./project-checker/index.js";
import type { WrittenTexts } from "./written-texts.js";

export function outputsOf(
  program7: ProgramOf7,
  kinds: { readonly declarations: boolean; readonly javaScript: boolean },
  expanded: ReadonlyMap<string, ExpandedCheckFile>,
  texts: WrittenTexts
): OutputOf7[] {
  return [
    ...(kinds.declarations ? program7.declarations() : []),
    ...(kinds.javaScript ? javaScriptOf(program7, expanded, texts) : []),
  ];
}

/** The JavaScript of the program that was checked, with maps to the text as written. */
function javaScriptOf(
  program7: ProgramOf7,
  expanded: ReadonlyMap<string, ExpandedCheckFile>,
  texts: WrittenTexts
): OutputOf7[] {
  const outputs = program7.javaScript((f) => expanded.get(path.resolve(f))?.erased?.text);
  return outputs.map((output) => {
    const { fileName, text, sourceFileName: source } = output;
    const [isMap, isMapped] = [isSourceMap(fileName), hasInlineMap(text)];
    if (!source || !(isMap || isMapped)) return output;
    const file = expanded.get(path.resolve(source));
    const written = texts.of(source);
    if (!file && !written) return output;
    const layers = [
      (file?.erased ?? file)?.map() ?? null,
      ...(written?.layers ?? []).map((l) => l.map),
    ];
    const original = written?.text ?? program7.request.program.getSourceFile(source)?.text ?? "";
    const through = isMap ? mapThrough : mapInlineThrough;
    return { ...output, text: through(text, layers, original) };
  });
}

/** The errors about those that couldn't be written. With `emitBOM` their text starts with the mark. */
export const writeOutputs = (
  host: ts.CompilerHost,
  outputs: readonly OutputOf7[]
): ts.Diagnostic[] =>
  outputs.flatMap(({ fileName, text }) => writeOutput(host, fileName, text, false));

export function writeOutput(
  host: ts.CompilerHost,
  ...[file, text, bom, , ...rest]: Parameters<ts.WriteFileCallback>
): ts.Diagnostic[] {
  const unwritten: ts.Diagnostic[] = [];
  const onError = (reason: string) => void unwritten.push(couldNotWrite(file, reason));
  try {
    host.writeFile(file, text, bom, onError, ...rest);
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
  }
  return unwritten;
}

/** The error `tsc` reports for an output it can't write (TS5033). */
function couldNotWrite(file: string, reason: string): ts.Diagnostic {
  return {
    category: ts.DiagnosticCategory.Error,
    code: 5033,
    file: undefined,
    start: undefined,
    length: undefined,
    messageText: `Could not write file '${file}': ${reason}.`,
  };
}
