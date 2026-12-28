/**
 * A type-checker call that failed, in a diagnostic rule or in a question that it asks.
 */

import { isDiagnosticSuppressionAuditEnabled } from "@typesugar/core";

const reportedCheckerFailures = new Set<string>();

/** Leave a visible trace when a checker call fails and the rule degrades (CLAUDE.md). */
export function reportCheckerFailure(where: string, e: unknown): void {
  if (isDiagnosticSuppressionAuditEnabled()) {
    console.error(`[DiagnosticSuppression] ${where}: ${e}`);
    return;
  }
  if (reportedCheckerFailures.has(where)) return;
  reportedCheckerFailures.add(where);
  console.warn(
    `[typesugar] diagnostic suppression (${where}) skipped a diagnostic after a type-checker ` +
      `failure: ${e instanceof Error ? e.message : String(e)}`
  );
}
