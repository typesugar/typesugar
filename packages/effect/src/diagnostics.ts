/**
 * Effect-TS Diagnostics
 *
 * Package-local diagnostic codes for Effect-specific errors and warnings.
 * These complement the core typesugar diagnostics (TS9xxx) with Effect-aware
 * messaging for service resolution, error completeness, layer dependencies,
 * schema drift, and type simplification.
 *
 * Exported from `@typesugar/effect/macros` only: this module imports
 * `@typesugar/core`, which loads TypeScript, so the main entry must not reach it.
 *
 * ## Diagnostic Code Ranges
 *
 * - EFFECT001-003: Service/layer resolution
 * - EFFECT010-011: Error completeness checking
 * - EFFECT020-021: Layer dependencies/cycles
 * - EFFECT030: Schema drift detection
 * - EFFECT040: Type simplification suggestions
 *
 * @module
 */

import {
  DiagnosticCategory,
  type DiagnosticBuilder,
  type DiagnosticDescriptor,
  type MacroContext,
} from "@typesugar/core";

// ============================================================================
// Effect Diagnostic Category
// ============================================================================

export enum EffectDiagnosticCategory {
  ServiceResolution = "service-resolution",
  ErrorCompleteness = "error-completeness",
  LayerDependency = "layer-dependency",
  SchemaDrift = "schema-drift",
  TypeSimplification = "type-simplification",
}

// ============================================================================
// Effect Diagnostic Descriptor
// ============================================================================

export interface EffectDiagnosticDescriptor {
  /** Unique error code (EFFECT001-EFFECT040) */
  readonly code: string;

  /** Numeric code for tooling compatibility */
  readonly numericCode: number;

  /** Default severity */
  readonly severity: "error" | "warning" | "info";

  /** Category for filtering */
  readonly category: EffectDiagnosticCategory;

  /** Message template with {placeholders} */
  readonly messageTemplate: string;

  /** Long-form explanation */
  readonly explanation: string;

  /** URL to documentation */
  readonly seeAlso?: string;
}

// ============================================================================
// Service/Layer Resolution (EFFECT001-003)
// ============================================================================

/**
 * EFFECT001: No layer provides the required service
 *
 * Emitted when Effect.provide() is called but no layer provides a required service.
 */
export const EFFECT001: EffectDiagnosticDescriptor = {
  code: "EFFECT001",
  numericCode: 9901,
  severity: "error",
  category: EffectDiagnosticCategory.ServiceResolution,
  messageTemplate: "No layer provides `{service}`",
  explanation: `The Effect requires a service that no layer in scope provides.

Effect<{successType}, {errorType}, {requirements}> needs:
- {service} (no layer found)

To fix:
1. Define a layer for the service:
   const {serviceLower}Live = layer<{service}>({ ... })
   or: @layer({service})
       const {serviceLower}Live = { ... }

2. Or provide the service directly:
   Effect.provideService(program, {service}, impl)

resolveLayer<R>() only uses layer consts (layer<Service>(...), or @layer) declared
in this file or imported into it. If the layer is in another module, import it.`,
  seeAlso: "https://typesugar.org/errors/EFFECT001",
};

/**
 * EFFECT002: Layer provides wrong service type
 *
 * Emitted when a layer claims to provide a service but the implementation
 * doesn't match the service interface.
 */
export const EFFECT002: EffectDiagnosticDescriptor = {
  code: "EFFECT002",
  numericCode: 9902,
  severity: "error",
  category: EffectDiagnosticCategory.ServiceResolution,
  messageTemplate: "Layer `{layer}` provides `{service}` but implementation is incompatible",
  explanation: `The layer declares it provides {service}, but its implementation
doesn't satisfy the service interface.

Missing methods:
{missingMethods}

Mismatched signatures:
{mismatchedSignatures}

Ensure the layer implementation matches the @service interface exactly.`,
  seeAlso: "https://typesugar.org/errors/EFFECT002",
};

/**
 * EFFECT003: Ambiguous layer resolution
 *
 * Emitted when more than one candidate layer provides a service that
 * `resolveLayer<R>()` needs (among the layers this file can name), or when
 * two arguments of `layerMake<R>(...)` provide the same service.
 */
export const EFFECT003: EffectDiagnosticDescriptor = {
  code: "EFFECT003",
  numericCode: 9903,
  severity: "error",
  category: EffectDiagnosticCategory.ServiceResolution,
  messageTemplate: "Multiple layers provide `{service}`",
  explanation: `More than one layer provides {service}, and nothing says which one is meant.

resolveLayer<R>() considers every layer const (layer<Service>(...), or @layer) this file declares or imports. A layer declared
in this file wins over imported ones, as a local declaration shadows an import. Between imported
layers (or several declared in this file) it does not pick: no order between them (program file
order, import order) reflects a choice you made, so it reports this error and lists the
candidates instead.

To resolve:
1. Import only the layer you want into this file (keep the others in files this one doesn't import)
2. Wire the layers explicitly with layerMake<R>(theLayerYouWant, ...)
3. In layerMake<R>(...), pass only one layer for each service`,
  seeAlso: "https://typesugar.org/errors/EFFECT003",
};

// ============================================================================
// Error Completeness (EFFECT010-011)
// ============================================================================

/**
 * EFFECT010: Unhandled error types
 *
 * Emitted when Effect.catchTag or similar doesn't cover all error types.
 */
export const EFFECT010: EffectDiagnosticDescriptor = {
  code: "EFFECT010",
  numericCode: 9910,
  severity: "warning",
  category: EffectDiagnosticCategory.ErrorCompleteness,
  messageTemplate: "Error handler doesn't cover all error types",
  explanation: `The error handler covers some but not all error types in the union.

Handled:
{handledErrors}

Unhandled:
{unhandledErrors}

Sources of unhandled errors:
{errorSources}

To fix:
1. Add handlers for the unhandled types:
   .pipe(
     Effect.catchTag("{unhandledExample}", (e) => ...),
   )

2. Or use Effect.catchAll to handle everything:
   .pipe(Effect.catchAll((e) => ...))

3. Or explicitly let errors propagate (if intentional).`,
  seeAlso: "https://typesugar.org/errors/EFFECT010",
};

/**
 * EFFECT011: Redundant error handler
 *
 * Emitted when catchTag handles an error type that can't occur.
 */
export const EFFECT011: EffectDiagnosticDescriptor = {
  code: "EFFECT011",
  numericCode: 9911,
  severity: "info",
  category: EffectDiagnosticCategory.ErrorCompleteness,
  messageTemplate: "Redundant error handler for `{errorType}` — this error cannot occur",
  explanation: `The error handler for {errorType} will never be triggered because
the Effect's error type doesn't include {errorType}.

Current error type: {actualErrorType}

This could indicate:
1. Dead code that should be removed
2. An earlier handler already caught this error
3. The error was eliminated by a previous operation`,
  seeAlso: "https://typesugar.org/errors/EFFECT011",
};

// ============================================================================
// Layer Dependencies (EFFECT020-021)
// ============================================================================

/**
 * EFFECT020: Circular layer dependency
 *
 * Emitted when layers form a dependency cycle.
 */
export const EFFECT020: EffectDiagnosticDescriptor = {
  code: "EFFECT020",
  numericCode: 9920,
  severity: "error",
  category: EffectDiagnosticCategory.LayerDependency,
  messageTemplate: "Circular layer dependency detected",
  explanation: `The layer dependency graph contains a cycle:

{cycleVisualization}

Layers cannot be composed when they depend on each other (directly or transitively).

To fix:
1. Identify the unnecessary dependency in the cycle
2. Extract shared functionality into a separate layer
3. Use Layer.passthrough for optional dependencies`,
  seeAlso: "https://typesugar.org/errors/EFFECT020",
};

/**
 * EFFECT021: Unused layer in composition
 *
 * Emitted when a layer is provided but not required by any Effect.
 */
export const EFFECT021: EffectDiagnosticDescriptor = {
  code: "EFFECT021",
  numericCode: 9921,
  severity: "info",
  category: EffectDiagnosticCategory.LayerDependency,
  messageTemplate: "Layer `{layer}` is provided but not required",
  explanation: `The layer {layer} (providing {service}) is included in the composition
but no Effect in this scope requires {service}.

This could indicate:
1. Dead code — the layer can be removed
2. Missing usage — an Effect should use {service}
3. Future-proofing — intentionally included for later use

If intentional, add a comment explaining why.`,
  seeAlso: "https://typesugar.org/errors/EFFECT021",
};

// ============================================================================
// Schema Drift (EFFECT030)
// ============================================================================

/**
 * EFFECT030: Schema drift detected
 *
 * Emitted when a type and its Schema definition don't match.
 */
export const EFFECT030: EffectDiagnosticDescriptor = {
  code: "EFFECT030",
  numericCode: 9930,
  severity: "error",
  category: EffectDiagnosticCategory.SchemaDrift,
  messageTemplate: "Schema `{schemaName}` is out of sync with type `{typeName}`",
  explanation: `The Schema definition doesn't match the TypeScript type.

Type fields:
{typeFields}

Schema fields:
{schemaFields}

Differences:
{differences}

To fix:
1. Update the Schema to match the type
2. Or use @derive(EffectSchema) to auto-generate
3. Or use Schema.from(existingSchema).pipe(...) for migrations`,
  seeAlso: "https://typesugar.org/errors/EFFECT030",
};

// ============================================================================
// Type Simplification (EFFECT040)
// ============================================================================

/**
 * EFFECT040: Type could be simplified
 *
 * Suggests simpler Effect type representations.
 */
export const EFFECT040: EffectDiagnosticDescriptor = {
  code: "EFFECT040",
  numericCode: 9940,
  severity: "info",
  category: EffectDiagnosticCategory.TypeSimplification,
  messageTemplate: "Effect type could be simplified",
  explanation: `The Effect type {current} can be expressed more simply as {suggested}.

Common simplifications:
- Effect<A, never, never> → Effect.Effect<A>
- Effect<A, E, never> → Effect.Effect<A, E>
- Effect<void, never, R> → Effect.Effect<void, never, R>

Simpler types improve readability and IDE performance.`,
  seeAlso: "https://typesugar.org/errors/EFFECT040",
};

// ============================================================================
// Diagnostic Catalog
// ============================================================================

/**
 * All Effect diagnostic descriptors for lookup.
 */
export const effectDiagnostics = {
  EFFECT001,
  EFFECT002,
  EFFECT003,
  EFFECT010,
  EFFECT011,
  EFFECT020,
  EFFECT021,
  EFFECT030,
  EFFECT040,
} as const;

/**
 * Get an Effect diagnostic by code.
 */
export function getEffectDiagnostic(code: string): EffectDiagnosticDescriptor | undefined {
  return (effectDiagnostics as Record<string, EffectDiagnosticDescriptor>)[code];
}

// ============================================================================
// Emitting from macros
// ============================================================================

/**
 * Emit an Effect diagnostic from a macro through the core diagnostic
 * pipeline: `reportEffectDiagnostic(ctx, EFFECT001).at(node).withArgs({...}).emit()`.
 *
 * The message is prefixed with the Effect code (`[EFFECT001] No layer
 * provides \`UserRepo\``) and the diagnostic carries the descriptor's
 * numeric code (9901), so `transformCode` results, the CLI and the language
 * service all see it as `TS9901`.
 *
 * Emitted today: EFFECT001 (missing layer, from `layerMake<R>()` and
 * `resolveLayer<R>()`) and EFFECT020 (layer cycle, from both). The other
 * descriptors (EFFECT002/003/010/011/021/030/040) are defined but no macro
 * reports them yet.
 */
export function reportEffectDiagnostic(
  ctx: Pick<MacroContext, "diagnostic">,
  descriptor: EffectDiagnosticDescriptor
): DiagnosticBuilder {
  const core: DiagnosticDescriptor = {
    code: descriptor.numericCode,
    severity: descriptor.severity,
    category: DiagnosticCategory.MacroExpansion,
    messageTemplate: `[${descriptor.code}] ${descriptor.messageTemplate}`,
    explanation: descriptor.explanation,
    seeAlso: descriptor.seeAlso,
  };
  return ctx.diagnostic(core);
}
