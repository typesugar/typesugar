import * as ts from "typescript";
import type { Sync } from "./api.js";

/** "File … is not listed within the file list of project '…'". */
const NOT_LISTED = 6307;

/**
 * Makes 7's diagnostics TypeScript 6's, on the files that `fileOf` gives. A program that isn't
 * made from the config file has no name for it.
 */
export function converter(
  fileOf: (name: string) => ts.SourceFile | undefined,
  configFile: () => string
): (d: Sync.Diagnostic) => ts.Diagnostic {
  const convert = (d: Sync.Diagnostic): ts.Diagnostic => {
    const file = d.fileName ? fileOf(d.fileName) : undefined;
    const text = d.code === NOT_LISTED ? d.text.replace("''", () => `'${configFile()}'`) : d.text;
    return {
      file,
      start: file && d.pos,
      length: file && d.end - d.pos,
      code: d.code,
      category: d.category as number,
      messageText: d.messageChain?.length ? { ...chainOf(d), messageText: text } : text,
      ...(d.reportsUnnecessary ? { reportsUnnecessary: {} } : {}),
      ...(d.reportsDeprecated ? { reportsDeprecated: {} } : {}),
      ...(d.relatedInformation?.length
        ? { relatedInformation: d.relatedInformation.map(convert) }
        : {}),
    };
  };
  return convert;
}

/** A message with what it goes on to say. */
const chainOf = (d: Sync.Diagnostic): ts.DiagnosticMessageChain => ({
  messageText: d.text,
  category: d.category as number,
  code: d.code,
  next: d.messageChain?.map(chainOf),
});
