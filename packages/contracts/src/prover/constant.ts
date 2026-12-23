/**
 * Conditions whose value is known at build time (BUILD-TIME ONLY).
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { forEachFreeReference, namesDeclaredIn } from "./predicate-scope.js";

export interface ConditionScope {
  /** The function in whose body the condition is written, but does not run. */
  readonly outside?: ts.FunctionLikeDeclaration;
  /** Names bound around the condition where it runs (`result`). */
  readonly bound?: ReadonlySet<string>;
}

/**
 * The value of `condition` when it is made of constants only; else undefined.
 *
 * A `requires:` or `ensures:` condition runs outside the body it is written in,
 * so a name can mean something else there. `result` in an `ensures` block is
 * the return value, while the checker resolves it to the module's
 * `const result = 200` if there is one; and a constant the body declares is out
 * of reach. A condition that uses such a name has no constant value.
 */
export function constantCondition(
  ctx: MacroContext,
  condition: ts.Expression,
  { outside, bound = new Set() }: ConditionScope = {}
): boolean | undefined {
  if (!ctx.isComptime(condition)) return undefined;
  const rebound = new Set([...bound, ...(outside?.body ? namesDeclaredIn(outside.body) : [])]);
  let isRebound = false;
  forEachFreeReference(condition, (node) => {
    if (ts.isIdentifier(node) && rebound.has(node.text)) isRebound = true;
  });
  if (isRebound) return undefined;
  const result = ctx.evaluate(condition);
  return result.kind === "boolean" ? result.value : undefined;
}
