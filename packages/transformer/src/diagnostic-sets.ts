/**
 * PEP-060 item 3, Wave 0: the diagnostic sets of one `typesugar check` or
 * `build`, written as JSON when `TYPESUGAR_DIAGNOSTIC_SETS=<file>` is set.
 * Measurement only: nothing reads the file but
 * `scripts/measure-check-models.mjs`, and the sets don't change what the
 * command reports.
 *
 * - `aRaw`: program A's (the unexpanded program's) pre-emit diagnostics.
 * - `aAfterRules`: what today's check reports from A: `aRaw` after the
 *   suppression rules and the macro-referenced-import drop. `aSuppressed`
 *   lists what the rules hid, by rule (`TypeRewriteAssignment` entries are
 *   the implicit `@opaque` conversions PEP-060 Q1 sizes).
 * - `bRaw`: program B's (the expanded program's) diagnostics for every file,
 *   no rule applied, `@opaque` types as declared (since PEP-060 item 3 W2;
 *   W0 measured them in the runtime view).
 * - `bAfterRules`: as `bRaw`, filtered by the rules against B.
 * - `bDeclaredRaw`: the same set as `bRaw` since W2 (W0's declared view),
 *   kept so the report's format doesn't change.
 * - `reported`: what the command printed.
 *
 * Every B diagnostic is mapped back to the source as written through the
 * expansion's source map (`mapExpandedDiagnostics`). `generated: true` marks
 * one whose span held no source token (placed at the nearest source node
 * around it); `unmapped: true` one with no source node around it either,
 * positioned in the expanded text. Both are errors only in generated code
 * (PEP-060 Q2).
 */

import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import type { RawSourceMap } from "@typesugar/core";
import {
  expandedCheckRegions,
  inBlindSpot,
  mapExpandedDiagnostics,
  typecheckExpandedProgram,
} from "./strict-check.js";

export interface SerializedDiagnostic {
  /** Path relative to the project's directory; absent for global and option diagnostics. */
  file?: string;
  /** 1-based. */
  line?: number;
  /** 1-based. */
  column?: number;
  code: number;
  category: "error" | "warning" | "suggestion" | "message";
  message: string;
  /** B only: placed from a span with no source token. */
  generated?: boolean;
  /** B only: no source node around it; `line`/`column` are in the expanded text. */
  unmapped?: boolean;
  /** `expandedDropped` only: why the expanded check did not report it. */
  reason?: string;
  /**
   * B only: inside a region A could not check (a construct whose bound
   * names a rule hid, or an `@impl` instance; strict-check.ts
   * `expandedCheckRegions`).
   */
  blindSpot?: boolean;
  /**
   * The comprehension layer couldn't place it in the text as written: the
   * CLI drops it (its own `__letyield_` tag) or reports it at offset 0.
   * `line`/`column` are then in the rewritten text.
   */
  mappingFailure?: boolean;
  /** `aSuppressed` only: the rule that hid it. */
  rule?: string;
}

export interface DiagnosticSets {
  version: 1;
  project: string;
  command: string;
  typescript: string;
  rootFiles: number;
  /** Files the macros changed (relative paths). */
  expandedFiles: string[];
  aRaw: SerializedDiagnostic[];
  aAfterRules: SerializedDiagnostic[];
  aSuppressed: SerializedDiagnostic[];
  bRaw: SerializedDiagnostic[];
  bAfterRules: SerializedDiagnostic[];
  bDeclaredRaw: SerializedDiagnostic[];
  reported: SerializedDiagnostic[];
  /** PEP-060 item 3 W1: which check reported (`--check=expanded` or the source check). */
  check?: "expanded" | "source";
  /** How many suppression rules were registered when the command finished. */
  rulesRegistered?: number;
  /** `--check=expanded`: the reported diagnostics only in generated code (Q2). */
  expandedGenerated?: SerializedDiagnostic[];
  /** `--check=expanded`: every B diagnostic not reported, with `reason`. */
  expandedDropped?: SerializedDiagnostic[];
  /** `--check=expanded`: B diagnostics neither reported nor dropped (a hole in the policy). */
  expandedUnaccounted?: SerializedDiagnostic[];
}

const categoryNames: Record<ts.DiagnosticCategory, SerializedDiagnostic["category"]> = {
  [ts.DiagnosticCategory.Error]: "error",
  [ts.DiagnosticCategory.Warning]: "warning",
  [ts.DiagnosticCategory.Suggestion]: "suggestion",
  [ts.DiagnosticCategory.Message]: "message",
};

export function serializeDiagnostic(
  d: ts.Diagnostic,
  projectDir: string,
  extra: Partial<SerializedDiagnostic> = {}
): SerializedDiagnostic {
  const out: SerializedDiagnostic = {
    code: d.code,
    category: categoryNames[d.category],
    message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
  };
  if (d.file) {
    out.file = path.relative(projectDir, path.resolve(d.file.fileName)).split(path.sep).join("/");
    if (d.start !== undefined) {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      out.line = line + 1;
      out.column = character + 1;
    }
  }
  return { ...out, ...extra };
}

/**
 * B's diagnostics, mapped to the source as written and serialized. `toWritten`
 * maps a position in A's text to the text as written (the comprehension
 * layer); undefined drops it, as the CLI does.
 */
function serializeB(
  raw: readonly ts.Diagnostic[],
  params: {
    program: ts.Program;
    expanded: ReadonlyMap<string, string>;
    maps: ReadonlyMap<string, () => RawSourceMap | null>;
    projectDir: string;
    toWritten: (d: ts.Diagnostic) => ts.Diagnostic | undefined;
    regions: ReadonlyMap<string, ReadonlyArray<[number, number]>>;
  }
): SerializedDiagnostic[] {
  const { mapped, unmapped, generated } = mapExpandedDiagnostics(raw, params);
  const out: SerializedDiagnostic[] = [];
  for (const d of mapped) {
    const written = params.toWritten(d);
    // Not placeable as written: keep it, at the rewritten position and
    // marked, rather than lose it from the count.
    const failed = written === undefined || (written.start === 0 && d.start !== 0);
    const site = written === undefined ? d : written;
    const extra: Partial<SerializedDiagnostic> = {};
    if (failed) extra.mappingFailure = true;
    if (generated.has(d)) extra.generated = true;
    // `d` is positioned in A's text, which the regions refer to.
    if (inBlindSpot(d, params.regions)) extra.blindSpot = true;
    out.push(serializeDiagnostic(site, params.projectDir, extra));
  }
  for (const d of unmapped) out.push(serializeDiagnostic(d, params.projectDir, { unmapped: true }));
  return out;
}

export function collectDiagnosticSets(params: {
  projectPath: string;
  command: string;
  rootNames: readonly string[];
  options: ts.CompilerOptions;
  host: ts.CompilerHost;
  program: ts.Program;
  expanded: ReadonlyMap<string, string>;
  maps: ReadonlyMap<string, () => RawSourceMap | null>;
  aRaw: readonly ts.Diagnostic[];
  aAfterRules: readonly ts.Diagnostic[];
  aSuppressed: ReadonlyArray<{ diagnostic: ts.Diagnostic; rule: string }>;
  reported: readonly ts.Diagnostic[];
  toWritten: (d: ts.Diagnostic) => ts.Diagnostic | undefined;
}): DiagnosticSets {
  const projectDir = path.dirname(path.resolve(params.projectPath));
  const regions = expandedCheckRegions(params.aSuppressed, params.program);
  const ser = (ds: readonly ts.Diagnostic[]) =>
    ds.map((d) => serializeDiagnostic(params.toWritten(d) ?? d, projectDir));
  const b = (suppress: boolean) =>
    serializeB(
      typecheckExpandedProgram({
        rootNames: params.rootNames,
        options: params.options,
        host: params.host,
        expanded: params.expanded,
        reuse: params.program,
        suppress,
      }),
      { ...params, projectDir, regions }
    );
  const bRaw = b(false);
  return {
    version: 1,
    project: path.basename(params.projectPath),
    command: params.command,
    typescript: ts.version,
    rootFiles: params.rootNames.length,
    expandedFiles: [...params.expanded.keys()]
      .map((f) => path.relative(projectDir, f).split(path.sep).join("/"))
      .sort(),
    aRaw: ser(params.aRaw),
    aAfterRules: ser(params.aAfterRules),
    aSuppressed: params.aSuppressed.map(({ diagnostic, rule }) =>
      serializeDiagnostic(params.toWritten(diagnostic) ?? diagnostic, projectDir, { rule })
    ),
    bRaw,
    bAfterRules: b(true),
    // Since PEP-060 item 3 W2 B is always checked with @opaque types as
    // declared (W0 measured the two views apart); kept for the report's format.
    bDeclaredRaw: bRaw,
    reported: params.reported.map((d) => serializeDiagnostic(d, projectDir)),
  };
}

export function writeDiagnosticSets(file: string, sets: DiagnosticSets): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(sets, null, 2) + "\n");
}
