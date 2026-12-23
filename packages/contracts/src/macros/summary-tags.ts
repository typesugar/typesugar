/**
 * What `@contract` writes on an exported function for callers in other packages
 * (PEP-069 Waves 4 and 6, BUILD-TIME ONLY).
 *
 * The contract blocks are in the function's body, which a `.d.ts` drops, so the
 * conditions a caller can use go into the declaration's JSDoc, with what this
 * build did about the `ensures:` ones:
 *
 * ```ts
 * /**
 *  * @contractRequires Number.isFinite(n)
 *  * @contractEnsures result >= 0
 *  * @contractStatus checked
 *  *\/
 * export declare function abs(n: number): number;
 * ```
 *
 * `prover/callee-summary.ts` reads them back.
 */

import * as ts from "typescript";
import { isSyntheticNode, trustedCallee, type MacroContext } from "@typesugar/core";
import {
  ENSURES_TAG,
  REQUIRES_TAG,
  STATUS_TAG,
  isReplacedInItsFile,
  requiresOf,
  summaryOf,
  tagTextOf,
  type SummarisedFunction,
} from "../prover/callee-summary.js";
import type { ConditionOutcome } from "./report.js";

/**
 * The tags for `fn`: what it requires of its callers, and, given what became of
 * each of its `ensures:` conditions, what it promises them.
 */
export function summaryTags(
  ctx: MacroContext,
  fn: SummarisedFunction,
  outcomes: ReadonlyMap<ts.Expression, ConditionOutcome>
): string[] {
  // `fn` may be a copy with the same body; the checker knows the original.
  const written = fn.body?.parent as SummarisedFunction | undefined;
  if (!written || isSyntheticNode(written) || written.body !== fn.body) {
    return [];
  }
  if (!isExported(ctx.typeChecker, written) || isReplacedInItsFile(ctx.program, written)) return [];
  const tagged = (
    tag: string,
    conditions: ReadonlyArray<{ readonly expression: ts.Expression | undefined }> = []
  ): string[] =>
    conditions.flatMap(({ expression }) => {
      const text = expression && tagTextOf(expression);
      return text === undefined ? [] : [`@${tag} ${text}`];
    });
  const requires = tagged(REQUIRES_TAG, requiresOf(ctx.program, written)?.conditions);
  const ensures =
    outcomes.size === 0 ? [] : tagged(ENSURES_TAG, summaryOf(ctx.program, written)?.conditions);
  if (ensures.length === 0) return requires;

  // The status covers every condition, those a caller can't use included.
  const all = [...outcomes.values()];
  const status = all.includes("stripped")
    ? "stripped"
    : all.includes("kept")
      ? "checked"
      : "proven";
  const assumes = status === "stripped" ? [] : assumptionsOf(ctx, written, all);
  return [...requires, ...ensures, [`@${STATUS_TAG} ${status}`, ...assumes].join(" ")];
}

/** The sources of the facts the proofs used, but for `body`, which is the function itself. */
function assumptionsOf(
  ctx: MacroContext,
  fn: SummarisedFunction,
  outcomes: readonly ConditionOutcome[]
): string[] {
  const words = new Set<string>();
  for (const { source, callee } of outcomes.flatMap((o) =>
    typeof o === "string" ? [] : (o.trusts ?? [])
  )) {
    if (source !== "body") words.add(source.replace(/[^\w:.-]+/g, "-"));
    if (!callee) continue;
    // What a function of this program relies on is known once it is expanded.
    // Only one earlier in this file always is, so only it is asked: the tags
    // must not depend on the order the files are built in.
    const { condition } = callee;
    const isKnown =
      condition === undefined ||
      (condition.file === fn.getSourceFile().fileName && condition.start < fn.pos);
    const known = isKnown ? trustedCallee(ctx.program, callee) : undefined;
    for (const word of known?.assumes ?? []) words.add(word);
  }
  return [...words].sort();
}

/** Can another file name `fn`, or the class it is a static method of? */
function isExported(checker: ts.TypeChecker, fn: SummarisedFunction): boolean {
  const module = checker.getSymbolAtLocation(fn.getSourceFile());
  const declaration = ts.isClassDeclaration(fn.parent) ? fn.parent : fn;
  return (
    module !== undefined &&
    checker.getExportsOfModule(module).some((symbol) => {
      const target =
        symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return target.declarations?.includes(declaration) === true;
    })
  );
}
