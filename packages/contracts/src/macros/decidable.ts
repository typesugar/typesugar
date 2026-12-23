/**
 * @decidable — Decidability Annotation Attribute Macro
 *
 * Annotates a refined type alias with its decidability level, enabling the
 * prover to emit warnings when a compile-time predicate falls back to runtime
 * checking.
 *
 * The prover reads the decorator from the type alias's declaration, per
 * program (`prover/refinement-index.ts`). This macro validates its arguments
 * and replaces it with the equivalent JSDoc tag (`@decidable compile-time
 * constant`), which is valid TypeScript and survives into the emitted `.ts`
 * and `.d.ts`, so a library's published refined types keep their
 * decidability as well as their `@refinement` predicate.
 *
 * Inspired by Coq's termination and decidability requirements.
 *
 * @example
 * ```typescript
 * // Annotate a custom refinement type
 * @decidable("compile-time", "constant")
 * type PositiveEven = Refined<number, "PositiveEven">;
 *
 * // The prover now knows:
 * // - PositiveEven should be provable at compile-time
 * // - Prefer constant evaluation strategy
 * // - Warn if falling back to runtime
 *
 * // The same as a JSDoc tag, which is valid TypeScript:
 * // /** @decidable("compile-time", "constant") *\/
 *
 * // Mark as runtime-only (no warnings on fallback)
 * @decidable("runtime", "algebra")
 * type DynamicCheck = Refined<string, "DynamicCheck">;
 * ```
 */

import * as ts from "typescript";
import {
  defineAttributeMacro,
  globalRegistry,
  isJSDocTagDecorator,
  MacroContext,
  withJsDocTag,
} from "@typesugar/core";
import type { Decidability, ProofStrategy } from "../prover/type-facts.js";

/**
 * Valid decidability levels.
 */
const VALID_DECIDABILITY: readonly Decidability[] = [
  "compile-time",
  "decidable",
  "runtime",
  "undecidable",
];

/**
 * Valid proof strategies.
 */
const VALID_STRATEGIES: readonly ProofStrategy[] = ["constant", "type", "algebra", "linear"];

export const decidableAttribute = defineAttributeMacro({
  name: "decidable",
  module: "@typesugar/contracts",
  description:
    "Annotates a refinement type with its decidability level and preferred proof strategy.",
  validTargets: ["type"],

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    const isTag = isJSDocTagDecorator(decorator);
    // `@decidable compile-time constant`: the prover reads and checks the words.
    if (isTag && args.length === 0) return target;

    // Validate arguments: @decidable(decidability, strategy?)
    if (args.length < 1 || args.length > 2) {
      ctx.reportError(
        decorator,
        '@decidable expects 1-2 arguments: @decidable("compile-time" | "decidable" | "runtime" | "undecidable", strategy?)'
      );
      return stripDecorator(ctx, target, decorator);
    }

    // Parse decidability level
    const decidabilityArg = args[0];
    if (!ts.isStringLiteral(decidabilityArg)) {
      ctx.reportError(decorator, "@decidable first argument must be a string literal");
      return stripDecorator(ctx, target, decorator);
    }

    const decidability = decidabilityArg.text as Decidability;
    if (!VALID_DECIDABILITY.includes(decidability)) {
      ctx.reportError(
        decorator,
        `@decidable: invalid decidability "${decidability}". Must be one of: ${VALID_DECIDABILITY.join(", ")}`
      );
      return stripDecorator(ctx, target, decorator);
    }

    // Parse optional strategy
    let strategy: ProofStrategy = "algebra"; // default
    let strategyGiven = false;
    if (args.length >= 2) {
      strategyGiven = true;
      const strategyArg = args[1];
      if (!ts.isStringLiteral(strategyArg)) {
        ctx.reportError(decorator, "@decidable second argument must be a string literal");
        return stripDecorator(ctx, target, decorator);
      }
      strategy = strategyArg.text as ProofStrategy;
      if (!VALID_STRATEGIES.includes(strategy)) {
        ctx.reportError(
          decorator,
          `@decidable: invalid strategy "${strategy}". Must be one of: ${VALID_STRATEGIES.join(", ")}`
        );
        return stripDecorator(ctx, target, decorator);
      }
    }

    if (!ts.isTypeAliasDeclaration(target)) {
      ctx.reportError(decorator, "@decidable applies to a refined type alias");
      return stripDecorator(ctx, target, decorator);
    }
    // The prover reads the tag as it is written, here and in the `.d.ts`.
    if (isTag) return target;
    return withJsDocTag(
      stripDecoratorFromTypeAlias(ctx, target, decorator),
      target,
      `@decidable ${decidability}${strategyGiven ? ` ${strategy}` : ""}`
    );
  },
});

// ============================================================================
// Helpers
// ============================================================================

function stripDecorator(
  ctx: MacroContext,
  target: ts.Declaration,
  decoratorToRemove: ts.Decorator
): ts.Node {
  if (ts.isClassDeclaration(target)) {
    const remainingDecorators =
      ts.getDecorators(target)?.filter((d) => d !== decoratorToRemove) ?? [];
    const otherModifiers = ts.canHaveModifiers(target) ? (ts.getModifiers(target) ?? []) : [];

    return ctx.factory.updateClassDeclaration(
      target,
      [...remainingDecorators, ...otherModifiers],
      target.name,
      target.typeParameters,
      target.heritageClauses,
      target.members
    );
  }

  if (ts.isFunctionDeclaration(target)) {
    // Function declarations in standard TS don't have decorators, but in the
    // macro system they can. We use type assertion since we know the decorator
    // was applied by the macro system.
    const hasDecorators = target as unknown as ts.HasDecorators;
    const remainingDecorators =
      ts.getDecorators(hasDecorators)?.filter((d) => d !== decoratorToRemove) ?? [];
    const otherModifiers = ts.canHaveModifiers(target) ? (ts.getModifiers(target) ?? []) : [];

    return ctx.factory.updateFunctionDeclaration(
      target,
      [...remainingDecorators, ...otherModifiers],
      target.asteriskToken,
      target.name,
      target.typeParameters,
      target.parameters,
      target.type,
      target.body
    );
  }

  // Fallback: return as-is
  return target;
}

function stripDecoratorFromTypeAlias(
  ctx: MacroContext,
  target: ts.TypeAliasDeclaration,
  decoratorToRemove: ts.Decorator
): ts.TypeAliasDeclaration {
  // Type aliases can't have decorators in standard TS, but with macros they can.
  // We use type assertion since we know the decorator was applied by the macro system.
  const hasDecorators = target as unknown as ts.HasDecorators;
  const remainingDecorators =
    ts.getDecorators(hasDecorators)?.filter((d) => d !== decoratorToRemove) ?? [];
  const otherModifiers = ts.canHaveModifiers(target) ? (ts.getModifiers(target) ?? []) : [];

  return ctx.factory.updateTypeAliasDeclaration(
    target,
    [...remainingDecorators, ...otherModifiers],
    target.name,
    target.typeParameters,
    target.type
  );
}

// Register the macro
globalRegistry.register(decidableAttribute);
