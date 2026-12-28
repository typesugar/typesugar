/**
 * @typesugar/transformer-core
 *
 * Browser-compatible transformation core for typesugar macro expansion.
 * This package has ZERO Node.js dependencies and can run in any JavaScript environment.
 *
 * Provides:
 * - Core transformation types (TransformResult, TransformDiagnostic)
 * - Source map composition and decoding
 * - Position mapping between original and transformed code
 *
 * Re-exports from @typesugar/core:
 * - ExpansionTracker and globalExpansionTracker
 * - RawSourceMap type
 * - preserveSourceMap utility
 */

// Core types
export {
  type CheckedText,
  type TransformDiagnostic,
  type TransformResult,
  type TransformOptions,
} from "./types.js";

// Source map utilities
export {
  composeSourceMaps,
  composeSourceMapChain,
  decodeSourceMap,
  decodeMappings,
  findOriginalPosition,
  findGeneratedPosition,
  buildReverseSourceMapIndex,
  type ReverseSourceMapIndex,
  type DecodedSourceMap,
  type DecodedSegment,
  type DecodedLine,
  type SourcePosition,
} from "./source-map-utils.js";

// Position mapping — core (no TypeScript dependency, browser-safe)
export {
  createPositionMapperCore,
  SourceMapPositionMapperCore,
  IdentityPositionMapperCore,
  type PositionMapperCore,
  type TextRange,
  type LineIndex,
  buildLineIndex,
  offsetToLineColumn,
  lineColumnToOffset,
} from "./position-mapping-core.js";

// Position mapping — full (extends core with ts.Diagnostic mapping)
export {
  createPositionMapper,
  SourceMapPositionMapper,
  IdentityPositionMapper,
  type PositionMapper,
} from "./position-mapper.js";

// Re-export from @typesugar/core for convenience
export {
  // Expansion tracking
  ExpansionTracker,
  globalExpansionTracker,
  preserveSourceMap,
  type RawSourceMap,
  type ExpansionRecord,
} from "@typesugar/core";

// The `import "typesugar/required"` guard
export {
  REQUIRED_GUARD_MODULE,
  isCoveredByRequiredGuard,
  filesToGuard,
  isRequiredGuardModule,
} from "./required-guard.js";

// MacroTransformer class - the core transformation engine
export { MacroTransformer } from "./transformer.js";

// PEP-052 label-syntax activation gate — the single shared implementation.
// The legacy @typesugar/transformer delegates here instead of keeping a clone.
export {
  getActivatedLabeledBlock,
  emitLabelSyntaxNotActivatedHint,
  labelImportFixes,
  getActivatedTriggerLabel,
  getLabelBinding,
  statementFitsLabelMacro,
  unimportedTriggerLabelOffers,
  namedLabelImports,
  reportLabelImportProblems,
} from "./label-activation.js";
export {
  emitOperatorSyntaxNotActivatedHint,
  findInactiveOperatorMatch,
  operatorActivationSpecifier,
} from "./operator-activation.js";

// Options that keep their tsconfig's place when copied. @internal.
export { copyCompilerOptions } from "./compiler-options.js";

// The expanded-program check (PEP-060 item 3 W1). @internal: shared by the
// CLI, the unplugin pipeline and transformCode; not part of the public API.
export {
  checkExpandedProgram,
  diagnosticAsWritten,
  placementInSource,
  notErasable,
  unerasableSyntax,
  NOT_ERASABLE,
  type CheckExpandedProgramParams,
  type CheckExpandedProgramResult,
  type ExpandedCheckFile,
  type ExpandedDropReason,
  type ExpandedProgram,
  type ExpandedProgramRequest,
  type WrittenText,
  reusableSourceFile,
} from "./expanded-check.js";
export { derivedCodeIn, type DerivedCode } from "./derived-code.js";
export {
  checkWithDerivedCode,
  type CheckWithDerivedCodeResult,
  type HiddenDiagnostic,
  type PlaceWithDerivedCode,
} from "./derived-check.js";
export { survivingMemberDiagnostics } from "./surviving-members.js";
export {
  leftAsMethod,
  NO_SURE_VALUE,
  withInstanceAdvice,
  withOperatorAdvice,
  type LeftAsMethod,
} from "./left-method-calls.js";
export type { ErrorsIfOptional } from "./structural-uses.js";
export { emitResolverOf, type EmitResolver } from "./emit-resolver.js";
export { tagMacroOutput, macroOriginOf, type MacroOrigin, type OriginSpan } from "./origin-tags.js";

// Browser-compatible transform function
export { transformCode, type TransformCodeOptions, type TransformCodeResult } from "./transform.js";

// Specialization pipeline — the single shared implementation (PEP-053 Wave 3).
// The legacy @typesugar/transformer delegates here instead of keeping a clone.
export {
  tryAutoSpecialize,
  tryReturnTypeDrivenSpecialize,
  tryInlineDerivedInstanceCall,
  eliminateDeadDerivedInstances,
  resolveAutoSpecFunctionBody,
  rewriteDictCallsForAutoSpec,
  inlineAutoSpecializeForHoisting,
  specializeForResultAlgebra,
  rewriteResultCalls,
  getContextualTypeForCall,
  isInlinedCallSite,
  hasInlinedCallSites,
} from "./specialization.js";

export { isMacroModuleSpecifier, resolveSymbolToMacro } from "./import-resolution.js";

// JSDoc macro dispatch + derive expansion — the single shared implementation
// (PEP-052 Wave 8). The legacy @typesugar/transformer delegates here instead
// of keeping a clone.
export {
  JSDOC_MACRO_TAGS,
  TYPESUGAR_TAGS,
  isJSDocMacroTargetNode,
  hasJSDocMacroTags,
  isJSDocTagAtLineStart,
  tryExpandJSDocMacros,
  parseJSDocMacroArgs,
  createSyntheticDecorator,
  parseDecorator,
  sortDecoratorsByDependency,
  sortDeriveArgsByDependency,
  expandDeriveDecorator,
  extractTypeInfo,
} from "./macro-helpers.js";

export { skippedTags } from "./skipped-tags.js";

// The built-in type-rewrite providers (@opaque in source and published .d.ts,
// @adt) for @typesugar/core's per-Program index (PEP-060 D2: a type's rewrite
// is found from its declaration, not its name).
export { ensureTypeRewriteProviders } from "./type-rewrite-providers.js";
export { packageOf } from "./module-specifier.js";

// Calls of extensions written as calls of functions, before the program that is
// expanded is made: `p.same(q)` as `same(p, q)`, so that TypeScript infers its types.
export { FunctionCalls, type WrittenFile } from "./function-calls.js";
export { reportOnlyDeclaredIn } from "./std-globals.js";
