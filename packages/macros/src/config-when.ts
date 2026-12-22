/**
 * config.when Macros
 *
 * Compile-time conditionals based on the unified configuration system.
 * Uses config.evaluate() from @typesugar/core for condition evaluation.
 *
 * - config.when(condition, thenValue, elseValue?) — expression macro
 * - @config.when(condition) — attribute macro for conditional declarations
 *
 * @example
 * ```typescript
 * import { config } from "@typesugar/core";
 *
 * const debug = config.when("debug", () => collectDebugInfo());
 * const mode = config.when("contracts.mode == 'full'", "verbose", "quiet");
 *
 * @config.when("features.experimental")
 * class ExperimentalFeature { }
 * ```
 */

import type * as ts from "typescript";
import {
  config,
  defineExpressionMacro,
  defineAttributeMacro,
  globalRegistry,
  type AttributeTarget,
} from "@typesugar/core";
import { expandConditionalDeclaration, expandConditionalExpression } from "./cfg.js";

const evaluate = (condition: string): boolean => config.evaluate(condition);

export const configWhenMacro = defineExpressionMacro({
  name: "config.when",
  cacheable: false, // depends on the config, not just the call text
  module: "@typesugar/core",
  exportName: "when", // config.when is the "when" property of config
  description: "Conditional compilation based on configuration",

  expand: (ctx, callExpr, args) =>
    expandConditionalExpression(ctx, callExpr, args, "config.when", evaluate),
});

export const configWhenAttrMacro = defineAttributeMacro({
  name: "config.when",
  cacheable: false, // depends on the config, not just the call text
  module: "@typesugar/core",
  exportName: "when",
  description: "Conditionally include a declaration based on configuration",
  validTargets: ["class", "method", "property", "function"] as AttributeTarget[],

  expand(ctx, decorator, target: ts.Declaration, args) {
    return expandConditionalDeclaration(ctx, decorator, target, args, "config.when", evaluate);
  },
});

globalRegistry.register(configWhenMacro);
globalRegistry.register(configWhenAttrMacro);
