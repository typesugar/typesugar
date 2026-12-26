/**
 * What the contracts prover did in a program, for `typesugar check
 * --contracts-report` (PEP-069 Wave 2).
 *
 * A removed or guarded check trusts whatever its proof used. The contract macros record
 * every condition here as they expand it, and `@typesugar/type-system` records
 * the places where a refined value is made without a check. The record is per
 * `ts.Program`, in one store for every build of these packages, so the CLI
 * reads what the macros wrote.
 */

import type * as ts from "typescript";
import { recordUndo } from "./pass-state.js";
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
  /**
   * `removed`: proven. `guarded`: a `forall` proven from the type of a frozen
   * array, checked at run time for an array that is not frozen. `kept`: checked at
   * run time. `stripped`: dropped by configuration.
   */
  readonly outcome: "removed" | "guarded" | "kept" | "stripped";
  /** The proof method of a removed or guarded check. */
  readonly method?: string;
  /** What the proof of a removed or guarded check relied on. Empty for one that needs nothing. */
  readonly trusts: readonly TrustedFact[];
  /** For a `requires` whose calls are looked at: set by {@link contractsReportFor}. */
  readonly callSites?: CallSiteCounts;
}

/** How many calls were proven to meet a `requires`, to break it, or neither. */
export interface CallSiteCounts {
  readonly proven: number;
  readonly unknown: number;
  readonly violated: number;
}

/** One `requires` condition at one call of the function it is written on (PEP-069 Wave 6). */
export interface ContractCallRecord extends ReportSite {
  readonly callee: string;
  readonly condition: string;
  /** Where the condition is written, if that is a source file of this program. */
  readonly written?: { readonly file: string; readonly start: number };
  /** Else the package whose `.d.ts` states it. */
  readonly package?: string;
  readonly outcome: keyof CallSiteCounts;
}

/** A `requires` of another package's function, known by its `.d.ts`, that is called here. */
export interface PublishedRequires {
  readonly package?: string;
  readonly owner: string;
  readonly condition: string;
  readonly callSites: CallSiteCounts;
}

/** A place a refined value can come from without the check its type promises. */
export interface UncheckedRouteRecord extends ReportSite {
  /** The function used, such as `unsafeRefine` or `Vec.from`, or `refinement` for a definition. */
  readonly route: string;
  /** The refined type, as the checker prints it, where it is known. */
  readonly type?: string;
}

export interface ContractsReport {
  readonly conditions: readonly ContractConditionRecord[];
  readonly publishedRequires: readonly PublishedRequires[];
  readonly uncheckedRoutes: readonly UncheckedRouteRecord[];
}

interface ReportStore {
  readonly conditions: Map<string, ContractConditionRecord>;
  /** The conditions whose calls are looked at, by {@link writtenKey}. */
  readonly counted: Set<string>;
  readonly calls: Map<string, ContractCallRecord>;
  readonly uncheckedRoutes: Map<string, UncheckedRouteRecord>;
}

const stores = (): WeakMap<ts.Program, ReportStore> =>
  sharedAcrossBuilds("contractsReport@2", () => new WeakMap<ts.Program, ReportStore>());

function storeFor(program: ts.Program): ReportStore {
  let store = stores().get(program);
  if (!store) {
    store = {
      conditions: new Map(),
      counted: new Set(),
      calls: new Map(),
      uncheckedRoutes: new Map(),
    };
    stores().set(program, store);
  }
  return store;
}

/** Taken back for code that isn't in the JavaScript, whose checks nothing runs. */
function record<T>(records: Map<string, T>, key: string, value: T): void {
  const before = records.get(key);
  records.set(key, value);
  recordUndo(() => {
    if (before === undefined) records.delete(key);
    else records.set(key, before);
  });
}

/** Keyed by place, so transforming a file twice records it once. */
const siteKey = (site: ReportSite, what: string) => `${site.file.fileName}\0${site.start}\0${what}`;

export function recordContractCondition(
  program: ts.Program,
  condition: ContractConditionRecord
): void {
  // Conditions made by another macro share a place: their owner's. Two with one
  // text can end differently, and the kept one must not hide the removed one.
  const { kind, owner, outcome } = condition;
  const what = [kind, owner, condition.condition, outcome].join("\0");
  record(storeFor(program).conditions, siteKey(condition, what), condition);
}

const writtenKey = (at: { file: string; start: number }): string => `${at.file}\0${at.start}`;

/** The calls of the function with this `requires` condition are looked at, in every file. */
export function countContractCalls(
  program: ts.Program,
  condition: { readonly file: string; readonly start: number }
): void {
  storeFor(program).counted.add(writtenKey(condition));
}

export function recordContractCall(program: ts.Program, call: ContractCallRecord): void {
  const what = call.written ? writtenKey(call.written) : call.condition;
  record(storeFor(program).calls, siteKey(call, what), call);
}

function countsOf(calls: readonly ContractCallRecord[]): CallSiteCounts {
  const count = (outcome: ContractCallRecord["outcome"]): number =>
    calls.filter((call) => call.outcome === outcome).length;
  return { proven: count("proven"), unknown: count("unknown"), violated: count("violated") };
}

/** The `requires` of other packages, in order of package, function and condition. */
function publishedRequires(calls: readonly ContractCallRecord[]): PublishedRequires[] {
  const byCondition = new Map<string, ContractCallRecord[]>();
  for (const call of calls) {
    if (call.written) continue;
    const key = [call.package ?? "", call.callee, call.condition].join("\0");
    byCondition.set(key, [...(byCondition.get(key) ?? []), call]);
  }
  return [...byCondition]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, found]) => ({
      ...(found[0].package !== undefined && { package: found[0].package }),
      owner: found[0].callee,
      condition: found[0].condition,
      callSites: countsOf(found),
    }));
}

export function recordUncheckedRoute(program: ts.Program, route: UncheckedRouteRecord): void {
  record(storeFor(program).uncheckedRoutes, siteKey(route, route.route), route);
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
  const calls = [...(store?.calls.values() ?? [])];
  const callSitesOf = (c: ContractConditionRecord): CallSiteCounts | undefined => {
    const key = writtenKey({ file: c.file.fileName, start: c.start });
    return c.kind === "requires" && store?.counted.has(key)
      ? countsOf(calls.filter((call) => call.written && writtenKey(call.written) === key))
      : undefined;
  };
  return {
    conditions: inOrder(store?.conditions.values()).map((c) => ({
      ...c,
      ...(callSitesOf(c) && { callSites: callSitesOf(c) }),
      trusts: c.trusts.map((fact) => ({
        ...fact,
        ...(fact.callee && { callee: trustedCallee(program, fact.callee) }),
      })),
    })),
    publishedRequires: publishedRequires(calls),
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
    // A guarded one is not always checked, so it is no better than its proof.
    if (found.some((r) => r.outcome !== "removed" && r.outcome !== "guarded")) return "checked";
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
