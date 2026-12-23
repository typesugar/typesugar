/**
 * A call that breaks a `requires` is an error (PEP-069 Wave 6, BUILD-TIME ONLY).
 *
 * ```ts
 * clamp(level, 100, 0); // TS9901: clamp requires lo <= hi
 * ```
 *
 * `prover/call-sites.ts` finds the calls and judges them. This reports them,
 * and counts them for `typesugar check --contracts-report`. The callee's check
 * stays whatever the answer is, so nothing here changes the output.
 *
 * The error does not depend on what becomes of the callee's check: a call that
 * breaks a contract is wrong in a build that strips it, or that puts a
 * specialised copy of the function there.
 */

import * as ts from "typescript";
import {
  TS9901,
  TS9902,
  acceptsError,
  countContractCalls,
  isSyntheticNode,
  recordContractCall,
  recordCrossFileFact,
  registerFileCheck,
  type MacroContext,
  type TrustedFact,
} from "@typesugar/core";
import { getContractConfig } from "../config.js";
import { callSitesIn, type CallSite, type Verdict } from "../prover/call-sites.js";
import {
  requiresOf,
  type RequiredCondition,
  type SummarisedFunction,
} from "../prover/callee-summary.js";

/** Judge every call in the file of a function that has a `requires`. */
export function checkCalls(ctx: MacroContext): void {
  const { proveAtCompileTime, warnOnUnprovenCallSite } = getContractConfig();
  if (!proveAtCompileTime) return;
  const { sourceFile, program } = ctx;
  for (const site of callSitesIn(ctx)) {
    // Look again when the callee's file changes, whatever the answer was.
    recordCrossFileFact(program, sourceFile, site.declaration.getSourceFile());
    for (const verdict of site.verdicts) {
      record(ctx, site, verdict);
      if (verdict.outcome === "violated") {
        if (!acceptsError(sourceFile, site.call.getStart(sourceFile)))
          reportBroken(ctx, site, verdict);
      } else if (
        verdict.outcome === "unknown" &&
        verdict.isReached &&
        warnOnUnprovenCallSite === "warn"
      ) {
        ctx
          .diagnostic(TS9902)
          .at(site.call)
          .withArgs({ callee: site.requires.name, condition: verdict.condition.text })
          .emit();
      }
    }
  }
}

function reportBroken(
  ctx: MacroContext,
  { call, requires: { name: callee } }: CallSite,
  { condition, because, trusts }: Verdict
): void {
  const error = ctx
    .diagnostic(TS9901)
    .at(call)
    // `requires: { false; }` is about no argument.
    .withArgs({ callee, condition: condition.text, but: listed(because) || "that is never true" });
  if (condition.message !== undefined) error.note(`${callee} says: ${condition.message}`);
  const relied = [...new Set(trusts.filter((t) => t.source !== "body").map(described))];
  if (relied.length > 0) {
    error.note(`this relies on ${listed(relied)}: if that is wrong, so is this error`);
  }
  error
    .help(
      `pass arguments that meet the condition, or, if the call is meant to fail (in a test, say), ` +
        `write \`// @ts-expect-error\` on the line above it`
    )
    .emit();
}

/** `a`, `a and b`, `a, b and c` */
const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join() : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** A fact from outside the code itself, by where it comes from. */
function described({ source, variable, type, predicate, callee }: TrustedFact): string {
  switch (source) {
    case "refined-parameter":
      return `the type of ${variable}, ${type}, for ${predicate} (${source})`;
    case "refined-element":
      return `the type of the elements of ${variable}, ${type}, for ${predicate} (${source})`;
    case "callee-ensures":
      return `the \`ensures\` of ${callee?.name}, for ${predicate} (${source})`;
    case "object-state":
      return `nothing else changing the object read in ${predicate} (${source})`;
  }
  return predicate ? `${predicate} (${source})` : source;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

const placeOf = (written: ts.Expression): { file: string; start: number } => {
  const file = written.getSourceFile();
  return { file: file.fileName, start: written.getStart(file) };
};

function record(
  { program, sourceFile: file }: MacroContext,
  { call, requires }: CallSite,
  { condition, outcome }: Verdict
): void {
  const start = call.getStart(file);
  const from = requires.published?.package;
  recordContractCall(program, {
    file,
    start,
    length: call.end - start,
    callee: requires.name,
    condition: condition.text,
    ...(condition.written && { written: placeOf(condition.written) }),
    ...(from !== undefined && { package: from }),
    outcome,
  });
}

/** The calls of `fn`, which is being expanded, are looked at in every file. */
export function countCallsOf(ctx: MacroContext, fn: SummarisedFunction): void {
  // `fn` may be a copy with the same body; the checker knows the original.
  const written = fn.body?.parent as SummarisedFunction | undefined;
  if (!written || isSyntheticNode(written) || written.body !== fn.body) return;
  const conditions: readonly RequiredCondition[] =
    requiresOf(ctx.program, written)?.conditions ?? [];
  for (const condition of conditions) {
    if (condition.written) countContractCalls(ctx.program, placeOf(condition.written));
  }
}

registerFileCheck({ module: "@typesugar/contracts", name: "call-sites", check: checkCalls });
