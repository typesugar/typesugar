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
 * // Mark as runtime-only (no warnings on fallback)
 * @decidable("runtime", "algebra")
 * type DynamicCheck = Refined<string, "DynamicCheck">;
 * ```
 */

import * as ts from "typescript";
import {
  defineAttributeMacro,
  globalRegistry,
  isSyntheticNode,
  MacroContext,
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
  description:
    "Annotates a refinement type with its decidability level and preferred proof strategy.",
  validTargets: ["type"],

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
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
    return withDecidableTag(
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

/**
 * `stripped` with `tag` added to the declaration's JSDoc. TypeScript reads
 * only the LAST JSDoc block before a declaration, so the tag is merged into
 * the alias's own block (which holds its `@refinement`), not added as a
 * second one. The leading comments are re-emitted as synthetic comments:
 * the others unchanged, then the merged block last.
 */
function withDecidableTag(
  stripped: ts.TypeAliasDeclaration,
  original: ts.TypeAliasDeclaration,
  tag: string
): ts.TypeAliasDeclaration {
  const text = isSyntheticNode(original) ? undefined : original.getSourceFile().text;
  const ranges = (text !== undefined && ts.getLeadingCommentRanges(text, original.pos)) || [];
  let jsDocIndex = -1;
  ranges.forEach((r, i) => {
    if (r.kind === ts.SyntaxKind.MultiLineCommentTrivia && text!.startsWith("/**", r.pos)) {
      jsDocIndex = i;
    }
  });
  const lines: string[] = [];
  if (jsDocIndex >= 0) {
    const r = ranges[jsDocIndex];
    // The block's lines, without the `/**`, `*/` and leading ` * `.
    for (const line of text!.slice(r.pos + 3, r.end - 2).split(/\r?\n/)) {
      lines.push(line.replace(/^\s*\*? ?/, "").trimEnd());
    }
    while (lines.length > 0 && lines[0].trim() === "") lines.shift();
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  }
  lines.push(tag);

  ts.setEmitFlags(stripped, ts.EmitFlags.NoLeadingComments);
  for (const r of ranges.filter((_, i) => i !== jsDocIndex)) {
    const body =
      r.kind === ts.SyntaxKind.SingleLineCommentTrivia
        ? text!.slice(r.pos + 2, r.end)
        : text!.slice(r.pos + 2, r.end - 2);
    ts.addSyntheticLeadingComment(stripped, r.kind, body, true);
  }
  ts.addSyntheticLeadingComment(
    stripped,
    ts.SyntaxKind.MultiLineCommentTrivia,
    `*\n${lines.map((l) => (l ? ` * ${l}` : " *")).join("\n")}\n `,
    true
  );
  return stripped;
}

// Register the macro
globalRegistry.register(decidableAttribute);
