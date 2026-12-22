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

/** One thing a proof relied on. */
export interface TrustedFact {
  /** `refined-parameter`, `custom-rule:<name>`, `plugin:<name>`, ... */
  readonly source: string;
  /** What the fact is about, and the refined type it came from. */
  readonly variable?: string;
  readonly type?: string;
  readonly predicate?: string;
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
    conditions: inOrder(store?.conditions.values()),
    uncheckedRoutes: inOrder(store?.uncheckedRoutes.values()),
  };
}
