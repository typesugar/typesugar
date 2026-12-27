/**
 * config.when
 *
 * Compile-time conditionals based on the unified configuration system.
 * Uses config.evaluate() from @typesugar/core for condition evaluation.
 *
 * @example
 * ```typescript
 * import { config } from "@typesugar/core";
 *
 * const debug = config.when("debug", () => collectDebugInfo());
 * const mode = config.when("contracts.mode == 'full'", "verbose", "quiet");
 * ```
 */

import {
  config,
  defineExpressionMacro,
  defineRetiredDecorator,
  globalRegistry,
} from "@typesugar/core";
import { expandConditionalExpression } from "./cfg.js";

export const configWhenMacro = defineExpressionMacro({
  name: "config.when",
  module: "@typesugar/core",
  description: "Conditional compilation based on configuration",

  expand: (ctx, callExpr, args) =>
    expandConditionalExpression(ctx, callExpr, args, "config.when", (condition) =>
      config.evaluate(condition)
    ),
});

// It never ran: the decorator was left in the output, where it does nothing.
export const configWhenAttribute = defineRetiredDecorator({
  name: "config.when",
  module: "@typesugar/core",
  instead: 'write `/** @cfgAttr("condition") */`',
  help:
    "`@cfgAttr` asks about the `cfgConfig` option. For a condition on the typesugar config, choose " +
    "a value: `const Feature = config.when(condition, () => class { … })`.",
});

globalRegistry.register(configWhenMacro);
globalRegistry.register(configWhenAttribute);
