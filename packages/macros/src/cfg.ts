/**
 * Conditional Compilation Macros
 *
 * Provides Rust-style `#[cfg(...)]` conditional compilation for TypeScript:
 * - `cfg(condition, value)` — include value only when condition is true
 * - `cfgAttr` — attribute macro to conditionally include declarations
 *
 * Conditions are evaluated against the values the transformer was given:
 * - the `cfgConfig` option of the bundler plugin or transformer:
 *   `{ debug: true, platform: "node" }`
 * - without that option, environment variables: `TYPESUGAR_CFG_DEBUG=1`
 *
 * Config files are not read. `config.when()` (config-when.ts) shares the
 * expansion below and evaluates against them instead.
 *
 * Inspired by: Rust `#[cfg(...)]`, C `#ifdef`, Zig `@import("builtin")`
 *
 * @example
 * ```typescript
 * import { cfg } from "typesugar";
 *
 * // Expression-level: evaluates to the expression or undefined
 * const debugInfo = cfg("debug", () => collectDebugInfo());
 *
 * // With complex conditions (&&, ||, !, ===/!== or ==/!=, parentheses)
 * const result = cfg("platform === 'node' && !test", () => {
 *   return initNodeServer();
 * });
 * ```
 */

import * as ts from "typescript";
import {
  checkAsWritten,
  defineExpressionMacro,
  defineAttributeMacro,
  globalRegistry,
  isSyntheticNode,
  typeToPortableTypeNode,
} from "@typesugar/core";
import { MacroContext, AttributeTarget } from "@typesugar/core";
import { stripDecorator, evaluateConditionExpr, isJSDocTagDecorator } from "@typesugar/core";

// =============================================================================
// Configuration Store
// =============================================================================

/**
 * Global configuration for conditional compilation.
 * Populated from `TYPESUGAR_CFG_*` environment variables and the transformer's
 * `cfgConfig` option; config files are not read (that is `config.when()`).
 */
let cfgConfig: Record<string, unknown> = {};
let cfgInitialized = false;

/**
 * Set the configuration for conditional compilation.
 * Called by the transformer during initialization.
 */
export function setCfgConfig(config: Record<string, unknown>): void {
  cfgConfig = { ...config };
  cfgInitialized = true;
}

/**
 * Get the current cfg configuration.
 */
export function getCfgConfig(): Record<string, unknown> {
  if (!cfgInitialized) {
    initializeFromEnvironment();
  }
  return cfgConfig;
}

/**
 * Initialize cfg configuration from environment variables.
 * Environment variables prefixed with TYPESUGAR_CFG_ are included.
 * E.g., TYPESUGAR_CFG_DEBUG=1 → { debug: true }
 */
function initializeFromEnvironment(): void {
  cfgInitialized = true;

  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("TYPESUGAR_CFG_")) {
      const cfgKey = key.slice("TYPESUGAR_CFG_".length).toLowerCase().replace(/__/g, ".");

      // Parse value: "1", "true" → true; "0", "false" → false; else string
      if (value === "1" || value === "true") {
        setNestedValue(cfgConfig, cfgKey, true);
      } else if (value === "0" || value === "false" || value === "") {
        setNestedValue(cfgConfig, cfgKey, false);
      } else {
        setNestedValue(cfgConfig, cfgKey, value);
      }
    }
  }
}

/**
 * Set a nested value in a config object using dot notation.
 * E.g., setNestedValue(obj, "platform.node", true) → obj.platform.node = true
 */
function setNestedValue(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current: Record<string, unknown> = obj;

  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (typeof current[part] !== "object" || current[part] === null) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }

  current[parts[parts.length - 1]] = value;
}

// =============================================================================
// Condition Evaluator
// =============================================================================

/**
 * Evaluate a cfg condition string against the current configuration.
 *
 * Supports:
 * - Simple key: "debug" → truthy check on config.debug
 * - Negation: "!test" → falsy check
 * - Dotted path: "platform.node" → config.platform.node
 * - AND: "debug && !production"
 * - OR: "debug || test"
 * - Equality: "platform === 'browser'" (or `==`)
 * - Inequality: "platform !== 'node'" (or `!=`)
 * - Literals: 'strings', "strings", numbers, true/false/null/undefined
 * - Parentheses: "(debug || test) && !production"
 *
 * A condition outside this grammar throws `ConfigConditionError` (from
 * `@typesugar/core`); the cfg macros report it at the call site.
 */
export function evaluateCfgCondition(condition: string): boolean {
  const config = getCfgConfig();
  return evaluateConditionExpr(condition.trim(), config);
}

/**
 * Evaluate a condition for a macro call site. A `ConfigConditionError`
 * (unsupported condition syntax) is reported as an error on `node` and
 * yields `undefined`, so the caller can leave the code untouched instead of
 * silently picking a branch. Other errors propagate.
 *
 * Matched by `name` rather than `instanceof` so a duplicated copy of
 * `@typesugar/core` in node_modules still matches.
 */
export function evaluateConditionOrReport(
  ctx: MacroContext,
  node: ts.Node,
  condition: string,
  evaluate: (condition: string) => boolean
): boolean | undefined {
  try {
    return evaluate(condition);
  } catch (error) {
    if (error instanceof Error && error.name === "ConfigConditionError") {
      ctx.reportError(node, error.message);
      return undefined;
    }
    throw error;
  }
}

// =============================================================================
// Expansion shared by cfg() / @cfgAttr and config.when()
// =============================================================================

/** The text of a string literal condition, or undefined for anything else. */
function conditionText(arg: ts.Expression): string | undefined {
  return ts.isStringLiteralLike(arg) ? arg.text : undefined;
}

/**
 * Expand `name(condition, thenValue, elseValue?)` to the selected value, or to
 * `undefined`. A function value is called, so only the selected branch runs.
 */
export function expandConditionalExpression(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  args: readonly ts.Expression[],
  name: string,
  evaluate: (condition: string) => boolean
): ts.Expression {
  if (args.length < 2 || args.length > 3) {
    ctx.reportError(
      callExpr,
      `${name} expects 2-3 arguments: ${name}(condition, thenValue, elseValue?)`
    );
    return callExpr;
  }

  const condition = conditionText(args[0]);
  if (condition === undefined) {
    ctx.reportError(callExpr, `${name}: first argument must be a string literal condition`);
    return callExpr;
  }

  const isActive = evaluateConditionOrReport(ctx, callExpr, condition, evaluate);
  if (isActive === undefined) return callExpr;

  const selected = isActive ? args[1] : args[2];
  const leftOut = new Map(
    args
      .filter((a) => a !== selected)
      .map((a) => [a, a === args[0] ? a : somethingLike(ctx, a)] as const)
  );
  const { factory } = ctx;
  if (!selected) return checkAsWritten(factory.createIdentifier("undefined"), leftOut);
  if (ts.isArrowFunction(selected) || ts.isFunctionExpression(selected)) {
    const called = factory.createParenthesizedExpression(selected);
    return checkAsWritten(factory.createCallExpression(called, undefined, []), leftOut);
  }
  // A node of its own: what is said of `selected`, the source's, would outlive this pass.
  return checkAsWritten(factory.createPartiallyEmittedExpression(selected), leftOut);
}

/** `null! as T`, for the check, in place of the branch `e`, which isn't expanded. */
function somethingLike(ctx: MacroContext, e: ts.Expression): ts.Expression {
  const { factory, program, typeChecker: checker, sourceFile } = ctx;
  const type = isSyntheticNode(e)
    ? undefined
    : typeToPortableTypeNode(program, checker, sourceFile, checker.getTypeAtLocation(e), e);
  return factory.createAsExpression(
    factory.createNonNullExpression(factory.createNull()),
    type ?? factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)
  );
}

/**
 * Expand `@name(condition)`: the declaration without the decorator, or an empty
 * statement in its place when the condition is false.
 */
export function expandConditionalDeclaration(
  ctx: MacroContext,
  decorator: ts.Decorator,
  target: ts.Declaration,
  args: readonly ts.Expression[],
  name: string,
  evaluate: (condition: string) => boolean
): ts.Node {
  if (args.length !== 1) {
    ctx.reportError(decorator, `@${name} expects exactly one argument: @${name}(condition)`);
    return target;
  }

  const condition = conditionText(args[0]);
  if (condition === undefined) {
    ctx.reportError(decorator, `@${name}: argument must be a string literal condition`);
    return target;
  }

  const isActive = evaluateConditionOrReport(ctx, decorator, condition, evaluate);
  if (isActive === undefined) return target;
  return isActive ? stripDecorator(ctx, target, decorator) : ctx.factory.createEmptyStatement();
}

// =============================================================================
// cfg() — Expression-level conditional compilation
// =============================================================================

export const cfgMacro = defineExpressionMacro({
  name: "cfg",
  module: "typesugar",
  description:
    "Conditional compilation: include an expression only when a condition is true at compile time.",

  expand: (ctx, callExpr, args) =>
    expandConditionalExpression(ctx, callExpr, args, "cfg", evaluateCfgCondition),
});

// =============================================================================
// @cfgAttr — Attribute-level conditional compilation
// =============================================================================

function isStaticMember(member: ts.MethodDeclaration): boolean {
  return !!member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
}

function hasOverloads(target: ts.Declaration): boolean {
  // A tag expanded before this one may have replaced the parsed declaration.
  const declared = ts.getOriginalNode(target);
  let sameName: Array<ts.FunctionDeclaration | ts.MethodDeclaration>;
  if (ts.isMethodDeclaration(declared) && ts.isClassLike(declared.parent)) {
    const name = declared.name.getText();
    const isStatic = isStaticMember(declared);
    sameName = declared.parent.members
      .filter(ts.isMethodDeclaration)
      .filter((m) => m.name.getText() === name && isStaticMember(m) === isStatic);
  } else if (ts.isFunctionDeclaration(declared)) {
    const { parent } = declared;
    if (!ts.isSourceFile(parent) && !ts.isModuleBlock(parent) && !ts.isBlock(parent)) return false;
    sameName = parent.statements
      .filter(ts.isFunctionDeclaration)
      .filter((s) => s.name?.text === declared.name?.text);
  } else {
    return false;
  }
  // Several bodies and no signature: alternatives, each with its own condition.
  return sameName.length > 1 && sameName.some((f) => !f.body);
}

export const cfgAttrMacro = defineAttributeMacro({
  name: "cfgAttr",
  module: "typesugar",
  description: "Conditionally include a declaration based on a compile-time condition.",
  validTargets: ["class", "method", "property", "function"] as AttributeTarget[],
  form: "tag",
  expandsTaggedMembers: true,
  takesTagArguments: true,

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node {
    // A decorator can't be written on a variable, a JSDoc tag can.
    if (ts.isVariableDeclaration(target)) {
      ctx.reportError(
        decorator,
        "@cfgAttr can't remove a variable. Use cfg(condition, value) for its value."
      );
      return target;
    }
    if (
      ts.isClassElement(target) &&
      !ts.isMethodDeclaration(target) &&
      !ts.isAccessor(target) &&
      !ts.isPropertyDeclaration(target)
    ) {
      ctx.reportError(decorator, "@cfgAttr goes on a method, an accessor or a field of a class.");
      return target;
    }
    // Only this signature or body would go: the others would stay.
    if (isJSDocTagDecorator(decorator) && hasOverloads(target)) {
      ctx.reportError(decorator, "@cfgAttr can't remove a function that has overloads.");
      return target;
    }
    return expandConditionalDeclaration(
      ctx,
      decorator,
      target,
      args,
      "cfgAttr",
      evaluateCfgCondition
    );
  },
});

// =============================================================================
// Register macros
// =============================================================================

globalRegistry.register(cfgMacro);
globalRegistry.register(cfgAttrMacro);
