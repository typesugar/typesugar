/**
 * The source maps of the JavaScript that a TypeScript wrote. Its maps lead to the text it was
 * given (the project's own TypeScript gets the expanded text, ours the one of
 * program-texts.ts): these lead on to the text as written.
 */

import type * as ts from "typescript";
import { composeSourceMapChain, type RawSourceMap } from "./source-map-utils.js";
import type { WrittenTexts } from "./written-texts.js";

/** Only what ends the text: a string in it can have such a line too. */
const INLINE = /^\/\/# sourceMappingURL=data:application\/json;base64,([\w+/=]+)\s*(?![^])/m;

export const isSourceMap = (fileName: string): boolean => /\.[cm]?jsx?\.map$/.test(fileName);

/**
 * `map` through `layers`, the text it leads to first. A file has one source, which keeps the
 * name it has in `map`; `written` is its text, for a map that holds that (`inlineSources`).
 */
export function mapThrough(
  map: string,
  layers: readonly (RawSourceMap | null)[],
  written: string
): string {
  const parsed = JSON.parse(map) as RawSourceMap;
  const { mappings } = composeSourceMapChain([parsed, ...layers]) ?? parsed;
  const sourcesContent = parsed.sourcesContent && { sourcesContent: [written] };
  return JSON.stringify({ ...parsed, mappings, ...sourcesContent });
}

/** {@link mapThrough}, for a map in the JavaScript itself (`inlineSourceMap`). */
export const mapInlineThrough = (
  javaScript: string,
  ...how: [layers: readonly (RawSourceMap | null)[], written: string]
): string =>
  javaScript.replace(INLINE, (line, encoded: string) => {
    const map = mapThrough(Buffer.from(encoded, "base64").toString("utf-8"), ...how);
    return line.replace(encoded, Buffer.from(map).toString("base64"));
  });

/**
 * `write`, for what a program with the texts of `texts` emits. Not for the map of an `outFile`,
 * which has many sources: that keeps the columns of the program's texts.
 */
export const writeWithMaps =
  (
    write: ts.WriteFileCallback,
    texts: Pick<WrittenTexts, "of">,
    { inlineSourceMap }: ts.CompilerOptions
  ): ts.WriteFileCallback =>
  (fileName, text, bom, onError, sources, data) => {
    const isMap = isSourceMap(fileName);
    const source = sources?.length === 1 ? sources[0] : undefined;
    const written = source && (isMap || inlineSourceMap) ? texts.of(source.fileName) : undefined;
    const through = isMap ? mapThrough : mapInlineThrough;
    const layers = written?.layers.map((l) => l.map) ?? [];
    const mapped = written ? through(text, layers, written.text) : text;
    write(fileName, mapped, bom, onError, sources, data);
  };
