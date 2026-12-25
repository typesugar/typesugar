/**
 * The source maps of JavaScript that the project's own TypeScript wrote. That wrote it from
 * the expanded text, so its maps lead there: these lead on to the text as written.
 */

import { composeSourceMapChain, type RawSourceMap } from "./source-map-utils.js";

const INLINE = /^\/\/# sourceMappingURL=data:application\/json;base64,([\w+/=]+)\s*$/m;

export const isSourceMap = (fileName: string): boolean => /\.[cm]?jsx?\.map$/.test(fileName);

/** Does the JavaScript hold its own map (`inlineSourceMap`)? */
export const hasInlineMap = (javaScript: string): boolean => INLINE.test(javaScript);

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

/** {@link mapThrough}, for a map in the JavaScript itself. */
export const mapInlineThrough = (
  javaScript: string,
  ...how: [layers: readonly (RawSourceMap | null)[], written: string]
): string =>
  javaScript.replace(INLINE, (line, encoded: string) => {
    const map = mapThrough(Buffer.from(encoded, "base64").toString("utf-8"), ...how);
    return line.replace(encoded, Buffer.from(map).toString("base64"));
  });
