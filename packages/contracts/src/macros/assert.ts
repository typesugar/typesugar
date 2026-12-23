/**
 * `assert:` blocks (PEP-069 Wave 3): conditions that hold at a point of a
 * contract function's body, in any of its blocks.
 *
 * ```typescript
 * assert: { (lo + hi >= 0, "midpoint overflow"); }
 * ```
 *
 * Each condition becomes a check where it is written, or nothing when it is
 * proven there. Either way it is a fact for the statements after it.
 */

import * as ts from "typescript";
import { labeledStatementsIn, type MacroContext } from "@typesugar/core";
import type { ContractLabelKind } from "../parser/contract-block.js";
import {
  extractConditionsFromBlock,
  type ContractBlockDiagnostic,
  type ContractCondition,
} from "../parser/predicate.js";

/** The `assert:` blocks of a function body, with their conditions. */
export type AssertBlocks = ReadonlyMap<ts.LabeledStatement, readonly ContractCondition[]>;

/**
 * Find the `assert:` blocks in `body`. A `requires:` or `ensures:` below the
 * top level was never read, so its conditions were never checked: an error.
 */
export function assertBlocksIn(
  body: ts.Block | undefined,
  kindOf: ContractLabelKind,
  report: ContractBlockDiagnostic
): AssertBlocks {
  const blocks = new Map<ts.LabeledStatement, ContractCondition[]>();
  if (!body) return blocks;
  for (const labeled of labeledStatementsIn(body)) {
    const kind = kindOf(labeled.label.text);
    if (kind === "assert") {
      blocks.set(labeled, extractConditionsFromBlock(labeled.statement, report));
    } else if (kind && !body.statements.includes(labeled)) {
      report(
        labeled,
        `\`${labeled.label.text}:\` belongs at the top of the function body, not inside another ` +
          `statement: here its conditions would not be checked. Move it up, or use \`assert:\` ` +
          `for a condition that holds at this point.`,
        "error"
      );
    }
  }
  return blocks;
}

/** `statements` with each `assert:` block replaced by its checks, where it stands. */
export function replaceAssertBlocks(
  ctx: MacroContext,
  statements: readonly ts.Statement[],
  checks: ReadonlyMap<ts.LabeledStatement, readonly ts.Statement[]>
): ts.Statement[] {
  if (checks.size === 0) return [...statements];
  const visit = (node: ts.Node): ts.VisitResult<ts.Node | undefined> => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isExpression(node)) return node;
    const replacement = ts.isLabeledStatement(node) ? checks.get(node) : undefined;
    if (!replacement) return ts.visitEachChild(node, visit, ctx.transformContext);
    const parent = node.parent as ts.Node | undefined;
    const isInList =
      parent !== undefined && (ts.isBlock(parent) || ts.isCaseOrDefaultClause(parent));
    // `if (x) assert: { ... }` needs one statement in its place.
    return isInList ? [...replacement] : ctx.factory.createBlock(replacement, true);
  };
  return statements.flatMap((statement) => {
    const visited = visit(statement);
    if (visited === undefined) return [];
    return (Array.isArray(visited) ? visited : [visited]) as ts.Statement[];
  });
}
