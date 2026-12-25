/**
 * laws() Macro — Generic Law Verification
 *
 * Tests algebraic laws on any interface.
 *
 * ## Usage
 *
 * ```typescript
 * import { laws } from "@typesugar/contracts";
 *
 * // Define laws for your interface
 * function cacheLaws<K, V>(cache: Cache<K, V>, eq: Eq<V>) {
 *   return [
 *     {
 *       name: "get-after-set",
 *       arity: 2,
 *       check: (k: K, v: V) => { cache.set(k, v); return eq.equals(cache.get(k)!, v); }
 *     }
 *   ];
 * }
 *
 * // Verify laws on an instance
 * const myCache: Cache<string, number> = new LRUCache();
 * laws(myCache, cacheLaws, { eq: eqNumber, arbitrary: arbKeyOrValue });
 * ```
 *
 * The call is a real function that registers the tests (PEP-070 D2). The
 * decorator `@laws(…)` was removed (TS9232).
 *
 * @module
 */

import * as ts from "typescript";
import {
  defineExpressionMacro,
  defineRetiredDecorator,
  globalRegistry,
  ownTestFunctionInScope,
} from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";

// ============================================================================
// @laws Attribute Macro
// ============================================================================

export const lawsAttribute = defineRetiredDecorator({
  name: "laws",
  module: "@typesugar/contracts",
  instead: "write `laws(instance, myLaws, { arbitrary })` in a test file",
  help: "The call is one test per law.",
});

// ============================================================================
// laws(instance, lawGenerator, options) Expression Macro
// ============================================================================

/**
 * The function itself registers the tests; this adds, as its last argument,
 * what a function can't know: the file's own `describe` and `it`, and the
 * instance as written, for the title.
 */
export const lawsMacro = defineExpressionMacro({
  name: "laws",
  module: "@typesugar/contracts",
  cacheable: false, // depends on the names in scope at the call
  description: "Test that a value obeys a set of laws",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    // Fewer arguments are an error the function throws;
    // four are this macro's own output.
    if (args.length !== 3 || args.some(ts.isSpreadElement)) return callExpr;
    const f = ctx.factory;
    const context: ts.ObjectLiteralElementLike[] = (["describe", "it"] as const)
      .filter((name) => ownTestFunctionInScope(ctx, callExpr, name))
      .map((name) => f.createShorthandPropertyAssignment(name));
    const name = safeText(args[0]).replace(/\s+/g, " ");
    context.push(f.createPropertyAssignment("name", f.createStringLiteral(name)));
    return f.updateCallExpression(callExpr, callExpr.expression, callExpr.typeArguments, [
      ...args,
      f.createObjectLiteralExpression(context),
    ]);
  },
});

// ============================================================================
// Helpers
// ============================================================================

function safeText(node: ts.Node): string {
  try {
    return node.getText();
  } catch {
    return "<expression>";
  }
}

// ============================================================================
// Register Macro
// ============================================================================

globalRegistry.register(lawsAttribute);
globalRegistry.register(lawsMacro);
