/**
 * `typesugar check --contracts-report` (PEP-069 Wave 2): which contract
 * checks the prover removed or guarded, and what each of those trusts. And how
 * many calls of a function are proven to meet its `requires` (Wave 6).
 *
 * The macros record it as they expand (`@typesugar/core`'s
 * contracts-report.ts); this only prints it.
 */

import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import {
  config,
  contractsReportFor,
  type ContractConditionRecord,
  type ContractsConfig,
  type PublishedRequires,
  type ReportSite,
  type TrustedCallee,
  type TrustedFact,
} from "@typesugar/core";

export type ContractsReportFormat = "text" | "json";

/** `--contracts-report[=json]`, or undefined for any other argument. */
export function parseContractsReportFlag(arg: string): ContractsReportFormat | undefined {
  if (arg === "--contracts-report" || arg === "--contracts-report=text") return "text";
  if (arg === "--contracts-report=json") return "json";
  if (arg.startsWith("--contracts-report=")) {
    console.error(`--contracts-report takes "text" or "json", got: ${arg.split("=")[1]}`);
    process.exit(1);
  }
  return undefined;
}

export interface ContractsReportOptions {
  readonly format: ContractsReportFormat;
  /** Also list the removed checks that trust nothing. */
  readonly verbose: boolean;
  /** Paths are printed relative to this directory. */
  readonly cwd: string;
  /** A diagnostic at its place in the text as written. */
  toWritten(diagnostics: readonly ts.Diagnostic[]): readonly ts.Diagnostic[];
}

interface Place {
  file: string;
  line: number;
  column: number;
}

/** The whole report as `--contracts-report=json` prints it. */
export interface ContractsReportJson {
  version: 1;
  totals: Record<ContractConditionRecord["outcome"], number>;
  conditions: Array<Place & Omit<ContractConditionRecord, keyof ReportSite>>;
  /** The `requires` of functions in other packages that are called here. */
  publishedRequires: PublishedRequires[];
  uncheckedRoutes: Array<Place & { route: string; type?: string }>;
}

export function contractsReportJson(
  program: ts.Program,
  options: Pick<ContractsReportOptions, "cwd" | "toWritten">
): ContractsReportJson {
  const { conditions, publishedRequires, uncheckedRoutes } = contractsReportFor(program);
  const count = (outcome: ContractConditionRecord["outcome"]): number =>
    conditions.filter((c) => c.outcome === outcome).length;
  const place = (site: ReportSite): Place => placeOf(site, options);
  return {
    version: 1,
    totals: {
      removed: count("removed"),
      guarded: count("guarded"),
      kept: count("kept"),
      stripped: count("stripped"),
    },
    conditions: conditions.map(({ file, start, length, ...rest }) => ({
      ...place({ file, start, length }),
      ...rest,
    })),
    publishedRequires: [...publishedRequires],
    uncheckedRoutes: uncheckedRoutes.map(({ file, start, length, ...rest }) => ({
      ...place({ file, start, length }),
      ...rest,
    })),
  };
}

export function printContractsReport(program: ts.Program, options: ContractsReportOptions): void {
  const report = contractsReportJson(program, options);
  if (options.format === "json") {
    writeStdout(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  const proving = config.get<ContractsConfig>("contracts")?.proveAtCompileTime === true;
  console.log(formatContractsReport(report, { verbose: options.verbose, proving }));
}

/** Write all of `text` now: the process is about to exit, and a pipe may still be full. */
function writeStdout(text: string): void {
  const bytes = Buffer.from(text, "utf-8");
  let at = 0;
  while (at < bytes.length) {
    try {
      at += fs.writeSync(1, bytes, at);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

export function formatContractsReport(
  report: ContractsReportJson,
  { verbose, proving }: { verbose: boolean; proving: boolean }
): string {
  const { removed, guarded, kept, stripped } = report.totals;
  const lines = [
    `🧊 Contracts: ${removed} ${removed === 1 ? "check" : "checks"} removed by proof, ` +
      `${guarded} guarded, ${kept} kept, ${stripped} stripped by configuration`,
  ];
  const at = (p: Place): string => `${p.file}:${p.line}:${p.column}`;
  const listChecks = (title: string, checks: typeof report.conditions): void => {
    if (checks.length === 0) return;
    lines.push("", title);
    for (const c of checks) {
      lines.push(`  ${at(c)}  ${c.owner} ${c.kind} ${c.condition}  [${c.method ?? "proven"}]`);
      for (const fact of c.trusts) lines.push(`      ${describe(fact)}`);
    }
  };

  const proven = report.conditions.filter((c) => c.outcome === "removed");
  const listed = verbose ? proven : proven.filter((c) => !trustsNothing(c.trusts));
  listChecks("Removed checks, and what each one trusts:", listed);
  const unlisted = proven.length - listed.length;
  if (unlisted > 0) {
    lines.push(
      "",
      `${unlisted} more removed ${unlisted === 1 ? "check trusts" : "checks trust"} nothing ` +
        `outside the code itself (--verbose lists them).`
    );
  }
  listChecks(
    "Guarded checks, skipped when the arrays they are about are frozen. That says they can't " +
      "change now, not that their elements were ever tested, so each one trusts:",
    report.conditions.filter((c) => c.outcome === "guarded")
  );

  const called = [
    ...report.conditions.flatMap(({ callSites, ...c }) =>
      callSites ? [{ ...c, callSites, where: `${at(c)}  ${c.owner}` }] : []
    ),
    ...report.publishedRequires.map((r) => ({
      ...r,
      where: r.package === undefined ? r.owner : `${r.package}  ${r.owner}`,
    })),
  ].filter(({ callSites: n }) => n.proven + n.unknown + n.violated > 0);
  if (called.length > 0) {
    lines.push("", "Calls, and whether they are proven to meet a precondition:");
    for (const { where, condition, callSites: calls } of called) {
      lines.push(
        `  ${where} requires ${condition}  call sites: ${calls.proven} proven, ` +
          `${calls.unknown} unknown, ${calls.violated} violated`
      );
    }
  }

  const definitions = report.uncheckedRoutes.filter((r) => DEFINITIONS.has(r.route));
  const unchecked = report.uncheckedRoutes.filter((r) => !DEFINITIONS.has(r.route));
  const listRoutes = (title: string, routes: typeof unchecked): void => {
    if (routes.length === 0) return;
    lines.push("", title);
    for (const r of routes) lines.push(`  ${at(r)}  ${r.route}${r.type ? `: ${r.type}` : ""}`);
  };
  listRoutes("Refined values made without a check:", unchecked);
  listRoutes(
    "Refinements defined here (their facts are only as good as their tests):",
    definitions
  );

  if (!proving) {
    lines.push(
      "",
      "contracts.proveAtCompileTime is off, so only constant conditions are removed by proof."
    );
  }
  return lines.join("\n");
}

const DEFINITIONS: ReadonlySet<string> = new Set(["refinement", "composeRefinements"]);

/** Nothing to look into: no facts (a constant), or only what the code itself says. */
const trustsNothing = (trusts: readonly TrustedFact[]): boolean =>
  trusts.every((fact) => fact.source === "body");

function describe({ source, variable, type, predicate, callee }: TrustedFact): string {
  const about = callee
    ? describeCallee(callee)
    : variable === undefined
      ? ""
      : type
        ? `${variable}: ${type}`
        : variable;
  return [`${source}${about && ` ${about}`}`, predicate].filter(Boolean).join(", so ");
}

/** `(clamp: proven, refined-parameter)`, `(clamp from geometry: checked)` */
function describeCallee({ name, package: from, status, assumes = [] }: TrustedCallee): string {
  const known = [status, ...assumes].filter(Boolean).join(", ");
  return `(${name}${from ? ` from ${from}` : ""}${known && `: ${known}`})`;
}

function placeOf(
  site: ReportSite,
  { cwd, toWritten }: Pick<ContractsReportOptions, "cwd" | "toWritten">
): Place {
  const asDiagnostic: ts.Diagnostic = {
    ...site,
    code: 0,
    category: ts.DiagnosticCategory.Message,
    messageText: "",
  };
  const written = toWritten([asDiagnostic])[0];
  const { file, start } = written?.file ? (written as ts.DiagnosticWithLocation) : site;
  const { line, character } = ts.getLineAndCharacterOfPosition(file, start);
  return {
    file: path.relative(cwd, path.resolve(file.fileName)).split(path.sep).join("/"),
    line: line + 1,
    column: character + 1,
  };
}
