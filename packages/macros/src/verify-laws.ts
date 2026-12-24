/**
 * @verifyLaws Macro — Typeclass Law Verification, a retired form (TS9232): it
 * has never verified anything. Write `laws(instance, …, { arbitrary })` in a test.
 *
 * An attribute macro that verifies typeclass law compliance at compile time
 * or generates property-based tests for runtime verification.
 *
 * This is a cats-specific wrapper around @typesugar/contracts generic @laws macro,
 * adding automatic typeclass detection and law generator inference.
 *
 * ## Usage
 *
 * ```typescript
 * // With explicit law generator
 * @verifyLaws(semigroupLaws, { eq: eqNumber, arbitrary: arbNumber })
 * const semigroupSum: Semigroup<number> = { combine: (x, y) => x + y };
 *
 * // On an instance (auto-detects typeclass)
 * /** @impl Monad<OptionF> *\/
 * @verifyLaws
 * const optionMonad: Monad<OptionF> = { ... };
 * ```
 *
 * ## Verification Modes
 *
 * Controlled by `cats.verifyLaws` config option (or a per-decorator
 * `{ mode }` option, which takes precedence):
 *
 * - `false` (default): Decorator is erased completely — zero cost
 * - `"compile-time"` / `"property-test"`: NOT IMPLEMENTED. The decorator is
 *   erased and a diagnostic says no verification was performed (an error with
 *   `{ strict: true }`, otherwise a warning). Earlier versions emitted code for
 *   these modes that verified nothing (compile-time) or spliced test-framework
 *   `describe`/`it` blocks into the production module (property-test); both
 *   were removed rather than shipped as silent no-ops.
 *
 * ## Zero-Cost Guarantee
 *
 * When disabled:
 * - The @verifyLaws decorator vanishes from emitted code
 * - Law definition files are tree-shaken (never imported at runtime)
 * - No runtime overhead whatsoever
 *
 * ## Generic vs Cats-Specific
 *
 * This macro extends `@typesugar/contracts`' generic `@laws` macro with:
 * - Typeclass detection from the type annotation, by identity: the
 *   annotation's typeclass is the declaration it resolves to (PEP-060 item 13)
 * - Built-in law generator inference for std's and fp's typeclasses, keyed
 *   by `(module, name)`
 *
 * For non-typeclass use cases, use `@laws` from `@typesugar/contracts` directly.
 *
 * @module
 */

import * as ts from "typescript";
import { defineAttributeMacro, globalRegistry, reportRetiredForm } from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";
import { config } from "@typesugar/core";
import { stripDecorator, isSyntheticNode, type TypeclassRef } from "@typesugar/core";
import { typeclassRefFromTypeName } from "./typeclass-identity.js";
import { typeclassKeyOf, type TypeclassKey } from "./auto-derive.js";
// Inlined from @typesugar/contracts to avoid a cross-package dependency.
// Keep in sync with packages/contracts/src/laws/types.ts.
type VerificationMode = false | "compile-time" | "property-test";
type UndecidableAction = "error" | "warn" | "fallback" | "ignore";

// ============================================================================
// Types
// ============================================================================

interface VerifyLawsConfig {
  mode: VerificationMode;
  onUndecidable: UndecidableAction;
  propertyTestIterations: number;
}

// ============================================================================
// Configuration
// ============================================================================

function getVerifyLawsConfig(): VerifyLawsConfig {
  return {
    mode: config.get<false | "compile-time" | "property-test">("cats.verifyLaws") ?? false,
    onUndecidable:
      config.get<"error" | "warn" | "fallback" | "ignore">("cats.onUndecidable") ?? "warn",
    propertyTestIterations: config.get<number>("cats.propertyTestIterations") ?? 100,
  };
}

// ============================================================================
// @verifyLaws Attribute Macro
// ============================================================================

export const verifyLawsAttribute = defineAttributeMacro({
  name: "verifyLaws",
  module: "typesugar",
  description: "Verify typeclass law compliance at compile time or via property tests",
  validTargets: ["property", "class"],
  form: "retired",

  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    const cfg = getVerifyLawsConfig();

    // Parse macro arguments for law generator and options
    const macroArgs = parseVerifyLawsArgs(ctx, args);
    const instanceInfo = extractInstanceInfo(ctx, target);
    const lawGenName =
      macroArgs.lawGenerator ?? (instanceInfo && inferLawGenerator(instanceInfo.typeclass));
    const instanceName = instanceInfo?.instanceName ?? "instance";
    reportRetiredForm(ctx, decorator, {
      form: "`@verifyLaws`",
      instead: `write \`laws(${instanceName}, ${lawGenName ?? "myLaws"}, { arbitrary })\` in a test file`,
      help:
        "`@verifyLaws` has never verified anything, in any mode. `laws`, from " +
        '"@typesugar/contracts", is one test per law.',
    });
    // A per-decorator `{ mode }` overrides the project-wide config.
    const mode = macroArgs.mode !== undefined ? macroArgs.mode : cfg.mode;

    // === ERASURE MODE ===
    // When verification is disabled, strip the decorator entirely
    if (mode === false) {
      return stripDecorator(ctx, target, decorator);
    }

    if (!instanceInfo) {
      ctx.reportError(
        decorator,
        "@verifyLaws could not determine the instance type. " +
          "Apply to a const declaration with a typeclass type annotation (`: Monoid<number>`)."
      );
      return stripDecorator(ctx, target, decorator);
    }

    const { typeclass, forType } = instanceInfo;
    const typeclassName = typeclass.name;

    if (!lawGenName) {
      ctx.reportError(
        decorator,
        `@verifyLaws: no law generator found for typeclass '${typeclassName}'. ` +
          `Pass one explicitly: @verifyLaws(myLawGenerator, {...})`
      );
      return stripDecorator(ctx, target, decorator);
    }

    // === "compile-time" / "property-test" ===
    // Not implemented: say so, and erase (never emit code into the module).
    const message =
      `@verifyLaws mode '${mode}' is not implemented: no ${typeclassName}<${forType}> ` +
      `laws were verified (law generator '${lawGenName}'). The decorator was erased. ` +
      `Run the laws from a test file instead, e.g. with @typesugar/contracts' verifyLaws().`;
    if (macroArgs.strict) {
      ctx.reportError(decorator, message);
    } else {
      ctx.reportWarning(decorator, message);
    }
    return stripDecorator(ctx, target, decorator);
  },
});

// ============================================================================
// Instance Info Extraction
// ============================================================================

interface InstanceInfo {
  instanceName: string;
  /** The annotation's typeclass, by identity (its declaration, or `(module, name)`). */
  typeclass: TypeclassRef;
  forType: string;
}

/**
 * The instance a `@verifyLaws` const declares, from its `: TC<T>` annotation.
 * The typeclass is the declaration `TC` resolves to through the checker
 * (imports, renames and forwarding aliases followed), never its spelling or
 * the variable's name. Undefined without an identifier name or an annotation
 * with a type argument.
 */
function extractInstanceInfo(ctx: MacroContext, target: ts.Node): InstanceInfo | undefined {
  let varName: string | undefined;
  let typeNode: ts.TypeNode | undefined;

  if (ts.isVariableStatement(target)) {
    const decl = target.declarationList.declarations[0];
    if (decl && ts.isIdentifier(decl.name)) {
      varName = decl.name.text;
      typeNode = decl.type;
    }
  } else if (ts.isVariableDeclaration(target)) {
    if (ts.isIdentifier(target.name)) {
      varName = target.name.text;
      typeNode = target.type;
    }
  }

  if (!varName || !typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
  const firstArg = typeNode.typeArguments?.[0];
  if (!firstArg) return undefined;
  const typeName = typeNode.typeName;
  const written = ts.isIdentifier(typeName) ? typeName.text : typeName.right.text;
  let typeclass: TypeclassRef = { name: written };
  if (!isSyntheticNode(typeName)) {
    try {
      typeclass = typeclassRefFromTypeName(ctx.typeChecker, typeName);
    } catch (error) {
      ctx.reportWarning(
        typeName,
        `@verifyLaws could not resolve the typeclass '${written}' with the type checker ` +
          `(${error instanceof Error ? error.message : String(error)}); no law generator is inferred for it.`
      );
    }
  }
  return {
    instanceName: varName,
    typeclass,
    forType: isSyntheticNode(firstArg) ? "?" : firstArg.getText(),
  };
}

// ============================================================================
// Argument Parsing
// ============================================================================

interface VerifyLawsArgs {
  lawGenerator?: string;
  eq?: string;
  arbitrary?: string;
  mode?: false | "compile-time" | "property-test";
  strict?: boolean;
}

function parseVerifyLawsArgs(ctx: MacroContext, args: readonly ts.Expression[]): VerifyLawsArgs {
  const result: VerifyLawsArgs = {};

  for (const arg of args) {
    // Law generator identifier: @verifyLaws(semigroupLaws, ...)
    if (ts.isIdentifier(arg)) {
      if (!result.lawGenerator) {
        result.lawGenerator = arg.text;
      }
      continue;
    }

    // Options object: { eq: eqNumber, arbitrary: arbNumber }
    if (ts.isObjectLiteralExpression(arg)) {
      for (const prop of arg.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          const key = prop.name.text;
          const value = prop.initializer;

          if (key === "eq" && ts.isIdentifier(value)) {
            result.eq = value.text;
          } else if (key === "arbitrary" && ts.isIdentifier(value)) {
            result.arbitrary = value.text;
          } else if (key === "mode") {
            if (value.kind === ts.SyntaxKind.FalseKeyword) {
              result.mode = false;
            } else if (ts.isStringLiteral(value)) {
              result.mode = value.text as "compile-time" | "property-test";
            }
          } else if (key === "strict") {
            result.strict = value.kind === ts.SyntaxKind.TrueKeyword;
          }
        }
      }
    }
  }

  return result;
}

// ============================================================================
// Law Generator Inference
// ============================================================================

/**
 * The law generators of std's and fp's typeclasses, by `(module, name)`: a
 * typeclass is inferred only when the annotation resolves to that package's
 * declaration (std's `FlatMap`, the do-notation typeclass, is not fp's).
 */
const LAW_GENERATORS: ReadonlyArray<readonly [TypeclassKey, string]> = [
  [{ module: "@typesugar/std", name: "Eq" }, "eqLaws"],
  [{ module: "@typesugar/std", name: "Ord" }, "ordLaws"],
  [{ module: "@typesugar/std", name: "Semigroup" }, "semigroupLaws"],
  [{ module: "@typesugar/std", name: "Monoid" }, "monoidLaws"],
  [{ module: "@typesugar/std", name: "Show" }, "showLaws"],
  [{ module: "@typesugar/fp", name: "Functor" }, "functorLaws"],
  [{ module: "@typesugar/fp", name: "Apply" }, "applyLaws"],
  [{ module: "@typesugar/fp", name: "Applicative" }, "applicativeLaws"],
  [{ module: "@typesugar/fp", name: "FlatMap" }, "flatMapLaws"],
  [{ module: "@typesugar/fp", name: "Monad" }, "monadLaws"],
  [{ module: "@typesugar/fp", name: "Foldable" }, "foldableLaws"],
  [{ module: "@typesugar/fp", name: "Traverse" }, "traverseLaws"],
  [{ module: "@typesugar/fp", name: "SemigroupK" }, "semigroupKLaws"],
  [{ module: "@typesugar/fp", name: "MonoidK" }, "monoidKLaws"],
  [{ module: "@typesugar/fp", name: "Alternative" }, "alternativeLaws"],
];

/** The law generator of `typeclass`, by its `(module, name)`; none for a bare name. */
function inferLawGenerator(typeclass: TypeclassRef | TypeclassKey): string | undefined {
  const key = typeclassKeyOf(typeclass);
  if (!key) return undefined;
  return LAW_GENERATORS.find(([k]) => k.module === key.module && k.name === key.name)?.[1];
}

// ============================================================================
// Register Macro
// ============================================================================

globalRegistry.register(verifyLawsAttribute);

// ============================================================================
// Exports
// ============================================================================

export { getVerifyLawsConfig };

/**
 * @internal
 * Exposed for unit testing. Not part of the public API.
 */
export {
  extractInstanceInfo,
  parseVerifyLawsArgs,
  inferLawGenerator,
  type VerifyLawsConfig,
  type VerifyLawsArgs,
  type InstanceInfo,
};
