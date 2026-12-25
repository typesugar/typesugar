/**
 * Core types for typesugar transformation
 *
 * These types are browser-compatible and have no Node.js dependencies.
 */

import type { ErasedReads, ExpansionRecord, RawSourceMap } from "@typesugar/core";
import type { PositionMapper } from "./position-mapper.js";
import type { DiagnosticData } from "@typesugar/core";

/**
 * Diagnostic from macro expansion
 */
export interface TransformDiagnostic {
  file: string;
  start: number;
  length: number;
  message: string;
  /**
   * `info` asks for no change: `typesugar expand` prints it and the editor shows
   * it as a hint. A build, a check, a run and a bundler leave it out.
   */
  severity: "error" | "warning" | "info";
  /** typesugar error code (9001-9999), extracted from message [TS9XXX] prefix */
  code?: number;
  /** Optional code fix suggestion (replacement text) */
  suggestion?: {
    description: string;
    start: number;
    length: number;
    replacement: string;
  };
  /** Notes, help and fixes, as the macro reported them */
  data?: DiagnosticData;
}

/**
 * Result of transforming a single file
 */
export interface TransformResult {
  /** Original source content */
  original: string;
  /** Transformed code (valid TypeScript) */
  code: string;
  /** The text to type-check instead of `code`; undefined when it is `code`. */
  checked?: CheckedText;
  /** Composed source map (original → transformed) */
  sourceMap: RawSourceMap | null;
  /** Position mapper for IDE features */
  mapper: PositionMapper;
  /** Whether the file was modified */
  changed: boolean;
  /** Macro expansion diagnostics */
  diagnostics: TransformDiagnostic[];
  /** Dependencies (files this file imports) */
  dependencies?: Set<string>;
  /** Individual expansion records (populated when trackExpansions is enabled) */
  expansions?: ExpansionRecord[];
}

/**
 * What a type check or a declaration emit of a transformed file has to read:
 * the transformed code with what it erased (`Some(x)`, `m.value`) as it was
 * written, so TypeScript types it. Not to be run.
 */
export interface CheckedText {
  readonly code: string;
  /** Composed source map (original → `code`). */
  readonly sourceMap: RawSourceMap | null;
  readonly mapper: PositionMapper;
  /** Which of its member reads the transformed code doesn't have. */
  readonly erasedReads: ErasedReads;
}

/**
 * Options for the core transformation (browser-compatible subset)
 */
export interface TransformOptions {
  /** Enable verbose logging */
  verbose?: boolean;
  /** File name for diagnostics */
  fileName?: string;
  /** Enable expansion tracking for source maps and diagnostics */
  trackExpansions?: boolean;
  /** Typecheck output and report TS errors as warnings */
  strictOutput?: boolean;
}
