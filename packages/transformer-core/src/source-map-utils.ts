/**
 * Source Map Utilities for the Transformation Pipeline
 *
 * Provides source map composition and position mapping utilities.
 * Browser-compatible: no Node.js dependencies.
 */

import remapping from "@ampproject/remapping";
import type { RawSourceMap } from "@typesugar/core";

/**
 * Compose two source maps: preprocessor → transformer
 *
 * The result maps from original source to final transformed output.
 *
 * @param preprocessMap - Source map from preprocessing (original → preprocessed)
 * @param transformMap - Source map from macro transformation (preprocessed → transformed)
 * @returns Composed source map (original → transformed), or null if no mapping needed
 */
export function composeSourceMaps(
  preprocessMap: RawSourceMap | null,
  transformMap: RawSourceMap | null
): RawSourceMap | null {
  return composeSourceMapChain([transformMap, preprocessMap]);
}

/**
 * Compose a chain of source maps (outermost first, innermost last).
 *
 * Uses remapping's array form: with a loader, maps that name the same source
 * file would be applied again and again.
 *
 * @param maps - Source maps from outermost (closest to final output) to innermost
 *               (closest to original source). Nulls are filtered out.
 * @returns Composed source map, or null if no maps provided
 */
export function composeSourceMapChain(
  maps: (RawSourceMap | null | undefined)[]
): RawSourceMap | null {
  const validMaps = maps.filter((m): m is RawSourceMap => m != null);
  if (validMaps.length === 0) return null;
  if (validMaps.length === 1) return validMaps[0];

  const composed = remapping(validMaps, () => null);

  return {
    version: 3,
    file: composed.file ?? undefined,
    sourceRoot: composed.sourceRoot ?? "",
    sources: composed.sources.filter((s): s is string => s !== null),
    sourcesContent: composed.sourcesContent,
    names: composed.names,
    mappings: composed.mappings as string,
  };
}

/**
 * Decoded source map segment
 */
export interface DecodedSegment {
  generatedColumn: number;
  sourceIndex?: number;
  sourceLine?: number;
  sourceColumn?: number;
  nameIndex?: number;
}

/**
 * Decoded source map line (array of segments)
 */
export type DecodedLine = DecodedSegment[];

/**
 * Fully decoded source map
 */
export interface DecodedSourceMap {
  version: 3;
  file?: string;
  sourceRoot?: string;
  sources: string[];
  sourcesContent?: (string | null)[];
  names: string[];
  mappings: DecodedLine[];
}

// VLQ character map
const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_CHAR_MAP = new Map<string, number>();
for (let i = 0; i < VLQ_CHARS.length; i++) {
  VLQ_CHAR_MAP.set(VLQ_CHARS[i], i);
}

/**
 * Decode a VLQ-encoded value
 */
function decodeVLQ(encoded: string, startIndex: number): { value: number; nextIndex: number } {
  let value = 0;
  let shift = 0;
  let index = startIndex;

  while (index < encoded.length) {
    const char = encoded[index];
    const charValue = VLQ_CHAR_MAP.get(char);
    if (charValue === undefined) {
      throw new Error(`Invalid VLQ character: ${char}`);
    }

    const continued = (charValue & 32) !== 0;
    value += (charValue & 31) << shift;

    index++;
    if (!continued) break;
    shift += 5;
  }

  // Convert from unsigned to signed
  const isNegative = (value & 1) !== 0;
  value = value >> 1;
  if (isNegative) value = -value;

  return { value, nextIndex: index };
}

/**
 * Decode VLQ-encoded source map mappings
 */
export function decodeMappings(mappings: string): DecodedLine[] {
  const lines: DecodedLine[] = [];
  let line: DecodedLine = [];

  // State for relative decoding
  let generatedColumn = 0;
  let sourceIndex = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let nameIndex = 0;

  let index = 0;
  while (index < mappings.length) {
    const char = mappings[index];

    if (char === ";") {
      // New line
      lines.push(line);
      line = [];
      generatedColumn = 0;
      index++;
      continue;
    }

    if (char === ",") {
      // Next segment in same line
      index++;
      continue;
    }

    // Decode segment
    const segment: DecodedSegment = { generatedColumn: 0 };

    // Generated column (always present)
    const col = decodeVLQ(mappings, index);
    generatedColumn += col.value;
    segment.generatedColumn = generatedColumn;
    index = col.nextIndex;

    // Check if there are more fields
    if (index < mappings.length && mappings[index] !== "," && mappings[index] !== ";") {
      // Source index
      const src = decodeVLQ(mappings, index);
      sourceIndex += src.value;
      segment.sourceIndex = sourceIndex;
      index = src.nextIndex;

      // Source line
      const srcLine = decodeVLQ(mappings, index);
      sourceLine += srcLine.value;
      segment.sourceLine = sourceLine;
      index = srcLine.nextIndex;

      // Source column
      const srcCol = decodeVLQ(mappings, index);
      sourceColumn += srcCol.value;
      segment.sourceColumn = sourceColumn;
      index = srcCol.nextIndex;

      // Optional: name index
      if (index < mappings.length && mappings[index] !== "," && mappings[index] !== ";") {
        const name = decodeVLQ(mappings, index);
        nameIndex += name.value;
        segment.nameIndex = nameIndex;
        index = name.nextIndex;
      }
    }

    line.push(segment);
  }

  // Don't forget the last line
  if (line.length > 0 || lines.length > 0) {
    lines.push(line);
  }

  return lines;
}

function encodeVLQ(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    const digit = rest & 31;
    rest >>>= 5;
    out += VLQ_CHARS[rest > 0 ? digit | 32 : digit];
  } while (rest > 0);
  return out;
}

/** A segment of a map of one source. */
export type SourceSegment = Required<
  Pick<DecodedSegment, "generatedColumn" | "sourceLine" | "sourceColumn">
> &
  Pick<DecodedSegment, "nameIndex">;

/** VLQ-encoded mappings of one source: the reverse of {@link decodeMappings}. */
export function encodeMappings(lines: readonly (readonly SourceSegment[])[]): string {
  let sourceLine = 0;
  let sourceColumn = 0;
  let nameIndex = 0;
  return lines
    .map((line) => {
      let generatedColumn = 0;
      return line
        .map((segment) => {
          let encoded =
            encodeVLQ(segment.generatedColumn - generatedColumn) +
            encodeVLQ(0) +
            encodeVLQ(segment.sourceLine - sourceLine) +
            encodeVLQ(segment.sourceColumn - sourceColumn);
          ({ generatedColumn, sourceLine, sourceColumn } = segment);
          if (segment.nameIndex !== undefined) {
            encoded += encodeVLQ(segment.nameIndex - nameIndex);
            nameIndex = segment.nameIndex;
          }
          return encoded;
        })
        .join(",");
    })
    .join(";");
}

/**
 * Decode a raw source map into a decoded source map
 */
export function decodeSourceMap(map: RawSourceMap): DecodedSourceMap {
  return {
    version: 3,
    file: map.file,
    sourceRoot: map.sourceRoot,
    sources: map.sources,
    sourcesContent: map.sourcesContent,
    names: map.names,
    mappings: decodeMappings(map.mappings),
  };
}

/**
 * Position in a source file
 */
export interface SourcePosition {
  line: number; // 0-based
  column: number; // 0-based
}

/**
 * Find the original position for a generated position
 */
export function findOriginalPosition(
  decoded: DecodedSourceMap,
  generatedLine: number,
  generatedColumn: number
): SourcePosition | null {
  if (generatedLine < 0 || generatedLine >= decoded.mappings.length) {
    return null;
  }

  const line = decoded.mappings[generatedLine];
  if (line.length === 0) {
    return null;
  }

  // Binary search for the segment containing the column
  let left = 0;
  let right = line.length - 1;
  let bestMatch: DecodedSegment | null = null;

  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const segment = line[mid];

    if (segment.generatedColumn <= generatedColumn) {
      bestMatch = segment;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }

  if (!bestMatch || bestMatch.sourceLine === undefined || bestMatch.sourceColumn === undefined) {
    return null;
  }

  // Calculate the offset within the segment
  const columnOffset = generatedColumn - bestMatch.generatedColumn;

  return {
    line: bestMatch.sourceLine,
    column: bestMatch.sourceColumn + columnOffset,
  };
}

/**
 * Reverse (original → generated) index over a decoded source map: for each
 * `(sourceIndex, sourceLine)`, the mapped segments sorted by source column
 * (ties keep generated order, so the earliest generated occurrence wins).
 * Build once per map and pass to `findGeneratedPosition` for repeated lookups.
 */
export type ReverseSourceMapIndex = Map<
  string,
  Array<{ sourceColumn: number; line: number; column: number }>
>;

export function buildReverseSourceMapIndex(decoded: DecodedSourceMap): ReverseSourceMapIndex {
  const index: ReverseSourceMapIndex = new Map();
  for (let genLine = 0; genLine < decoded.mappings.length; genLine++) {
    for (const seg of decoded.mappings[genLine]) {
      if (
        seg.sourceIndex === undefined ||
        seg.sourceLine === undefined ||
        seg.sourceColumn === undefined
      ) {
        continue;
      }
      const key = `${seg.sourceIndex}:${seg.sourceLine}`;
      let entries = index.get(key);
      if (!entries) {
        entries = [];
        index.set(key, entries);
      }
      entries.push({ sourceColumn: seg.sourceColumn, line: genLine, column: seg.generatedColumn });
    }
  }
  // Stable sort: equal source columns keep generated (line, column) order.
  for (const entries of index.values()) entries.sort((a, b) => a.sourceColumn - b.sourceColumn);
  return index;
}

/**
 * Find the generated position for an original position.
 *
 * Picks the segment on `sourceLine` with the greatest `sourceColumn <= sourceColumn`
 * (the nearest preceding mapping), not merely the first one — otherwise any
 * earlier expansion on the same line that changed length shifts the result.
 */
export function findGeneratedPosition(
  decoded: DecodedSourceMap,
  sourceLine: number,
  sourceColumn: number,
  sourceIndex: number = 0,
  reverseIndex: ReverseSourceMapIndex = buildReverseSourceMapIndex(decoded)
): SourcePosition | null {
  const entries = reverseIndex.get(`${sourceIndex}:${sourceLine}`);
  if (!entries || entries.length === 0) return null;

  // Binary search for the last entry with sourceColumn <= target, then step back
  // to the first entry with that same column (earliest generated occurrence).
  let left = 0;
  let right = entries.length - 1;
  let best = -1;
  while (left <= right) {
    const mid = (left + right) >> 1;
    if (entries[mid].sourceColumn <= sourceColumn) {
      best = mid;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }
  if (best < 0) return null;
  while (best > 0 && entries[best - 1].sourceColumn === entries[best].sourceColumn) best--;

  const entry = entries[best];
  return { line: entry.line, column: entry.column + (sourceColumn - entry.sourceColumn) };
}
