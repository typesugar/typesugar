/**
 * What the contracts prover did in a program, for `typesugar check
 * --contracts-report` (PEP-069 Wave 2).
 *
 * A removed check trusts whatever its proof used. The contract macros record
 * every condition here as they expand it, and `@typesugar/type-system` records
 * the places where a refined value is made without a check. The record is per
 * `ts.Program`, in one store for every build of these packages, so the CLI
 * reads what the macros wrote.
 */

import type * as ts from "typescript";
import { sharedAcrossBuilds } from "./shared-state.js";

/** A place in a program's source file. */
export interface ReportSite {
  readonly file: ts.SourceFile;
  readonly start: number;
  readonly length: number;
}

/** The function whose `ensures` a proof relied on. */
export interface TrustedCallee {
  readonly name: string;
  /** Set when it is another package's, known by its `.d.ts`. */
  readonly package?: string;
  /** Was its condition proven, or is it checked at run time? Unset when not known. */
  readonly status?: "proven" | "checked";
  /** The sources of the facts its own proof used, but for `body`. */
  readonly assumes?: readonly string[];
}

/** One thing a proof relied on. */
export interface TrustedFact {
  /** `refined-parameter`, `custom-rule:<name>`, `plugin:<name>`, ... */
  readonly source: string;
  /** What the fact is about, and the refined type it came from. */
  readonly variable?: string;
  readonly type?: string;
  readonly predicate?: string;
  /** For `callee-ensures`. */
  readonly callee?: TrustedCallee & {
    /**
     * Where its condition is written in this program. The function may be
     * expanded after its caller, so {@link contractsReportFor} looks up what
     * became of the condition, and leaves this out.
     */
    readonly condition?: { readonly file: string; readonly start: number };
  };
}

/** One contract condition, and what became of its check. */
export interface ContractConditionRecord extends ReportSite {
  readonly kind: "requires" | "ensures" | "assert" | "invariant";
  /** The function, method or class the condition is written on. */
  readonly owner: string;
  readonly condition: string;
  /** `removed`: proven. `kept`: checked at run time. `stripped`: dropped by configuration. */
  readonly outcome: "removed" | "kept" | "stripped";
  /** The proof method of a removed check. */
  readonly method?: string;
  /** What the proof of a removed check relied on. Empty for one that needs nothing. */
  readonly trusts: readonly TrustedFact[];
}

/** A place a refined value can come from without the check its type promises. */
export interface UncheckedRouteRecord extends ReportSite {
  /** The function used: `unsafeRefine`, `Vec.from`, or `refinement` for a definition. */
  readonly route: string;
  /** The refined type, as the checker prints it, where it is known. */
  readonly type?: string;
}

export interface ContractsReport {
  readonly conditions: readonly ContractConditionRecord[];
  readonly uncheckedRoutes: readonly UncheckedRouteRecord[];
}

interface ReportStore {
  readonly conditions: Map<string, ContractConditionRecord>;
  readonly uncheckedRoutes: Map<string, UncheckedRouteRecord>;
}

const stores = (): WeakMap<ts.Program, ReportStore> =>
  sharedAcrossBuilds("contractsReport@1", () => new WeakMap<ts.Program, ReportStore>());

function storeFor(program: ts.Program): ReportStore {
  let store = stores().get(program);
  if (!store) {
    store = { conditions: new Map(), uncheckedRoutes: new Map() };
    stores().set(program, store);
  }
  return store;
}

/** Keyed by place, so transforming a file twice records it once. */
const siteKey = (site: ReportSite, what: string) => `${site.file.fileName}\0${site.start}\0${what}`;

export function recordContractCondition(
  program: ts.Program,
  record: ContractConditionRecord
): void {
  // Conditions made by another macro share a place: their owner's. Two with one
  // text can end differently, and the kept one must not hide the removed one.
  const what = [record.kind, record.owner, record.condition, record.outcome].join("\0");
  storeFor(program).conditions.set(siteKey(record, what), record);
}

export function recordUncheckedRoute(program: ts.Program, record: UncheckedRouteRecord): void {
  storeFor(program).uncheckedRoutes.set(siteKey(record, record.route), record);
}

/** Everything recorded for `program`, in file and source order. */
export function contractsReportFor(program: ts.Program): ContractsReport {
  const store = stores().get(program);
  const inOrder = <T extends ReportSite>(records: Iterable<T> | undefined): T[] =>
    [...(records ?? [])].sort((a, b) =>
      a.file.fileName === b.file.fileName
        ? a.start - b.start
        : a.file.fileName < b.file.fileName
          ? -1
          : 1
    );
  return {
    conditions: inOrder(store?.conditions.values()).map((c) => ({
      ...c,
      trusts: c.trusts.map((fact) => ({
        ...fact,
        ...(fact.callee && { callee: trustedCallee(program, fact.callee) }),
      })),
    })),
    uncheckedRoutes: inOrder(store?.uncheckedRoutes.values()),
  };
}

/**
 * `callee` with what became of its condition in this program, as far as it has
 * been expanded.
 */
export function trustedCallee(
  program: ts.Program,
  { condition, ...callee }: NonNullable<TrustedFact["callee"]>
): TrustedCallee {
  if (!condition) return callee;
  const records = [...(stores().get(program)?.conditions.values() ?? [])];
  const assumes = new Set<string>();
  const seen = new Set<string>();
  /** Undefined when nothing is recorded there. */
  const statusAt = (at: { file: string; start: number }): TrustedCallee["status"] => {
    const key = `${at.file}\0${at.start}`;
    const found = records.filter(
      (r) => r.kind === "ensures" && r.file.fileName === at.file && r.start === at.start
    );
    if (found.length === 0) return undefined;
    if (found.some((r) => r.outcome !== "removed")) return "checked";
    if (seen.has(key)) return "proven";
    seen.add(key);
    for (const { source, callee: inner } of found.flatMap((r) => r.trusts)) {
      if (source !== "body") assumes.add(source);
      for (const word of inner?.assumes ?? []) assumes.add(word);
      if (inner?.condition) statusAt(inner.condition);
    }
    return "proven";
  };
  const status = statusAt(condition);
  return {
    ...callee,
    ...(status && { status }),
    ...(status === "proven" && { assumes: [...assumes].sort() }),
  };
}
