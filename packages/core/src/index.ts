/**
 * Core module exports for @typesugar/core
 *
 * This package provides:
 * - Macro system infrastructure (types, registry, context)
 * - Runtime safety primitives (invariant, unreachable, debugOnly)
 */

// First: it checks which TypeScript this package got, and the modules after it
// use the compiler API while they load. Every host also checks the TypeScript
// it is given.
export {
  assertSupportedTypeScript,
  assertProgramOfSupportedTypeScript,
  getUnsupportedTypeScriptReason,
  UnsupportedTypeScriptError,
  SUPPORTED_TYPESCRIPT_RANGE,
  TYPESCRIPT_SUPPORT_URL,
} from "./typescript-version.js";

export * from "./types.js";
export * from "./registry.js";
export * from "./context.js";

// Runtime Safety Primitives
export {
  invariant,
  unreachable,
  debugOnly,
  invariantMacro,
  unreachableMacro,
  debugOnlyMacro,
} from "./safety.js";

// Configuration System
export {
  config,
  defineConfig,
  type TypesugarConfig,
  type ContractsConfig,
  type SecurityConfig,
  type ConfigSnapshot,
} from "./config.js";
export { ConfigConditionError, evaluateConfigCondition } from "./config-condition.js";

// Re-export commonly used types for convenience
export type {
  MacroKind,
  MacroContext,
  ComptimeValue,
  MacroDefinition,
  ExpressionMacro,
  AttributeMacro,
  DeriveMacro,
  TaggedTemplateMacroDef,
  TypeMacro,
  LabeledBlockMacro,
  MacroRegistry,
  DeriveTypeInfo,
  DeriveFieldInfo,
  DeriveVariantInfo,
  StandaloneExtensionInfo,
  OfferedMethod,
} from "./types.js";

// Standalone extension call builder (which extension a call uses is decided
// per file, from its imports and its own @extension declarations)
export { buildStandaloneExtensionCall } from "./registry.js";

// Generic Registry<K, V> abstraction
export {
  createGenericRegistry,
  type GenericRegistry,
  type RegistryOptions,
  type DuplicateStrategy,
} from "./registry.js";

// Diagnostics System
export * from "./diagnostics.js";
export * from "./diagnostic-data.js";
export * from "./retired-form.js";
export * from "./retired-decorator.js";
export * from "./import-fixes.js";
export * from "./project-source.js";
export { fileImportsOf, type FileImports } from "./file-imports.js";

// Resolution Scope Tracking
export {
  globalResolutionScope,
  scanImportsForScope,
  hasInlineOptOut,
  isInOptedOutScope,
  isMacroOptedOut,
  ResolutionScopeTracker,
  OPT_OUT_FEATURES,
  type OptOutFeature,
  type FileResolutionScope,
  resolveMarkerTypeclass,
  type UnresolvedSyntaxMarker,
} from "./resolution-scope.js";

// Labels a file imports (PEP-066 §6)
export {
  computeFileLabelScope,
  type LabelBinding,
  type LabelScopeProblem,
  type ImportSpan,
  importSpanOf,
  moduleExportsLabel,
  type FileLabelScope,
} from "./label-scope.js";
export { labelsOfMacro } from "./types.js";
export {
  labelValueTag,
  isLabelValueTag,
  mayContainLabelValueTag,
  startsWithLabelValueTag,
  isLabelValueWrapper,
  enclosingFunction,
} from "./label-value.js";

// Syntax Marker Fallback (PEP-052 Wave 6)
// `clearSyntaxMarkerFallbackRegistry` is deliberately NOT re-exported here:
// it is test-only (see its doc comment), and clearing it in a process that
// already loaded a provider's registrations (std, fp) would permanently
// deactivate their fallbacks — those registrations run once, at module load,
// and never rerun. Internal tests import it directly from
// `./syntax-marker-fallback.js`.
export {
  registerSyntaxMarkerFallback,
  getSyntaxMarkerFallback,
  findSyntaxMarkerSpecifiers,
  type SyntaxMarkerFallbackEntry,
  type TypeclassKey,
} from "./syntax-marker-fallback.js";

// Typeclass identity by declaration (PEP-060 item 13)
export {
  TypeclassRefSet,
  sameTypeclassRef,
  followTypeclassSymbol,
  typeclassKeyName,
  typeclassRefOfSymbol,
  typeclassModuleOf,
  isDeclaredOnlyInDefaultLib,
  isDefaultLibFile,
  packageNameOfSourceFile,
  packageEntriesOf,
  packageFolderOf,
  packageVersionOfSourceFile,
  registerProgramHost,
  resolveModuleFileName,
  resolveModuleInProgram,
  unresolvedImportRef,
  packageNameOfSpecifier,
  typeclassPackageOfSpecifier,
  sameTypeclassDeclaration,
  type PackageJsonHost,
  type TypeclassRef,
} from "./typeclass-ref.js";

// Resolution Tracing
export {
  globalResolutionTracer,
  ResolutionTracer,
  formatResolutionTrace,
  generateHelpFromTrace,
  type ResolutionKind,
  type ResolutionRecord,
  type FileSummary,
  type ResolutionAttempt,
  type ResolutionTrace,
} from "./resolution-trace.js";

// Coherence Checking
export {
  CoherenceChecker,
  SOURCE_PRIORITY,
  type InstanceSource,
  type InstanceLocation,
  type InstanceConflict,
} from "./coherence.js";

// Library Manifest System
export {
  loadManifest,
  validateManifest,
  type LibraryManifest,
  type ManifestTypeclass,
  type ManifestInstance,
  type ManifestExtension,
  type ManifestOperator,
  type ManifestDerive,
} from "./manifest.js";

// Import Suggestions System
export {
  getExportIndex,
  resetExportIndex,
  registerExport,
  getSuggestionsForSymbol,
  getSuggestionsForMethod,
  getSuggestionsForTypeclass,
  getSuggestionsForMacro,
  formatSuggestionsMessage,
  generateImportFix,
  createModuleExportIndex,
  type ModuleExportIndex,
  type ExportedSymbol,
  type ExportKind,
  type ImportSuggestion,
} from "./import-suggestions.js";

// Source Map Utilities
export {
  preserveSourceMap,
  ExpansionTracker,
  globalExpansionTracker,
  type RawSourceMap,
  type ExpansionRecord,
} from "./source-map.js";

export { getOrCreateWeak } from "./weak-cache.js";
export { addToList } from "./lists.js";

// What the checker knows and its public API doesn't tell (PEP-072)
export {
  arrayTypeOf,
  booleanLiteralValue,
  declarationsWithCode,
  declaringFileOf,
  fileOfModule,
  hasRestParameter,
  declaredOnceAt,
  declaringFiles,
  declaresGlobals,
  hasUnknownKeys,
  isComputedReadonly,
  mappedTypeSource,
  isErrorType,
  isInstantiable,
  isMappedType,
  isMissingMarker,
  isShortCircuitUndefined,
  mappedTypeConstraint,
  setSymbolOfPrintedName,
  symbolOfPrintedName,
  symbolsAtLocations,
  usesParameter,
} from "./checker-internals.js";
export {
  collectedFrom,
  fileImported,
  fileRead,
  hostOf,
  fileNameImported,
  isAlsoGlobal,
  modulesDeclaredIn,
} from "./program-internals.js";
export { importModeOf, isNode10Resolution } from "./import-mode.js";

// Files macros read during expansion (PEP-067 Wave 1)
export { tagParts, type TagParts } from "./member-tag.js";
export {
  recordFileDependency,
  recordAnswer,
  recordImport,
  recordProjectRead,
  recordNotCacheable,
  answerNow,
  collectFileDependencies,
  type ExpansionReads,
  type ResolvedImport,
  type Question,
  type RecordedAnswer,
} from "./file-dependencies.js";
export { hashFileOnDisk, settledFileStamp } from "./file-hash.js";
export { isWithinDirectory, projectRoots } from "./project-roots.js";

// AST Utilities
export {
  hasModifier,
  hasExportModifier,
  namespaceStatements,
  isInstantiatedModule,
  preservesConstEnums,
  stripDecorator,
  isSyntheticNode,
  isInDeclaration,
  symbolReadBy,
  hasSourceText,
  ownTestFunctionInScope,
  stripPositions,
  stripCommentsDeep,
  cloneWithoutPositions,
  cloneMoved,
  cloneWithoutComments,
  cloneNodeDeep,
  forEachDescendant,
  pathsTo,
  isAssignment,
  VALUE_ERROR_CODES,
  valueReportedAt,
  jsValueToExpression,
  numberToExpression,
  bigintToExpression,
  getPrinter,
  getDummySourceFile,
  printNode,
  splitTopLevel,
  findMatchingParen,
  getNestedValue,
  evaluateConditionExpr,
  createRemoveExpression,
  isRemoveExpression,
  getRemoveComment,
  isInCommentLine,
  isJSDocTagAtLineStart,
  mayHaveTag,
  mentions,
  jsDocTagPosition,
  textBesideTag,
  tagsOfEarlierComments,
  deriveTagNames,
  parseDeriveList,
  argumentType,
  type JsValueContext,
} from "./ast-utils.js";
export { createCodePrinter, typeScriptParentheses, withParentheses } from "./code-printer.js";
export {
  isWrittenChain,
  moveSourceOfText,
  recordSourceOfText,
  sourceRangeOf,
  writtenImportsOf,
  sourceTextOf,
  type SourceOfText,
} from "./source-text.js";
export {
  isJSDocDeriveActive,
  appliedDeriveTagNames,
  deriveNamesOf,
  fileImportsModule,
} from "./derive-activation.js";
export {
  decoratorCallee,
  decoratorMacro,
  isDeriveName,
  isTypesugarModule,
  isMacroCallee,
  macroCalleeName,
  typesugarDecoratorName,
  deriveMacroAt,
  hasDeriveMacro,
  type DecoratorMacro,
  type MacroCallee,
} from "./decorator-macro.js";
export { isImportUsedByJSDocTag, jsDocTagSpelledNames } from "./jsdoc-tag-imports.js";

// The literal arguments of a JSDoc macro tag
export {
  isJSDocTagWithoutList,
  isJSDocTagDecorator,
  readJSDocTagArguments,
  type JSDocTagArguments,
} from "./jsdoc-tag-args.js";

// JSDoc tags left behind by an attribute macro
export { hasJsDocTag, tagsNamed, withJsDocTag, withJsDocTags } from "./jsdoc-tags.js";

// What an assignment, `++` or loop header writes to
export {
  assignmentTargets,
  isConstVariable,
  isOwnTarget,
  isWriteTarget,
  writeOf,
  isPrimitive,
  isStructuredClone,
  skipWrappers,
} from "./assignment-targets.js";

// The labeled statements of a function body, at any depth
export { labeledStatementsIn } from "./labeled-statements.js";

// Checks that read a whole file, registered by a package's ./macros entry
export { registerFileCheck, runFileChecks, type FileCheck } from "./file-checks.js";
export {
  UNUSED_EXPECT_ERROR,
  acceptsError,
  commentDirectives,
  isUnchecked,
  parseAsWritten,
  directiveAbove,
  lineCoveredBy,
  usedDirectivesIn,
  withoutUsedDirectives,
  type CommentDirective,
} from "./expected-errors.js";

// Uses of a package's exports in a file, by identity
export { ImportedUses } from "./imported-uses.js";

// Is a type a `Refined` type (@typesugar/type-system)?
export { excludesRefined, isFrozenType, refinedBrandOf } from "./refined-brand.js";

// What the contracts prover did, for `typesugar check --contracts-report`
export {
  recordContractCondition,
  recordUncheckedRoute,
  recordContractCall,
  countContractCalls,
  contractsReportFor,
  type ContractsReport,
  type ContractConditionRecord,
  type ContractCallRecord,
  type CallSiteCounts,
  type PublishedRequires,
  type UncheckedRouteRecord,
  type TrustedFact,
  type ReportSite,
  trustedCallee,
  type TrustedCallee,
} from "./contracts-report.js";

// Facts one file is expanded with from another, for a host that keeps output
export {
  followCrossFileFacts,
  canUseCrossFileFacts,
  startCrossFileReads,
  recordCrossFileRead,
  packageModule,
  recordExpanded,
  crossFileReadsOf,
  type CrossFileReads,
} from "./cross-file-facts.js";

// Receiver vs. an extension function's first parameter (transformer + suppression)
export {
  receiverMatchesFirstParam,
  acceptsArgumentCount,
  takesExtensionCall,
  eraseGenericReturnType,
  inferredFrom,
  rewrittenArgumentCount,
  type TypeArguments,
} from "./extension-receiver.js";
export { filesOfImport } from "./import-steps.js";
export {
  packageNameOfFile,
  packageFolderOfFile,
  packageOfSpecifier,
  isFileOfPackage,
  isInNodeModules,
  clearPackageIdentityCache,
  declaredExportOf,
} from "./package-identity.js";

// Type String Utilities (pure string, no TS dependency)
export {
  extractTypeArgumentsContent,
  stripTypeArguments,
  splitTopLevelTypeArgs,
  parseTypeInstantiation,
} from "./type-string-utils.js";

// Hygiene System
export {
  HygieneContext,
  globalHygiene,
  FileBindingCache,
  KNOWN_GLOBALS,
  type PendingAliasEntry,
  type ImportBinding,
  type ImportBindingKind,
} from "./hygiene.js";

// Re-export markPure and CreateMacroContextOptions from context
export { markPure, type CreateMacroContextOptions } from "./context.js";

// Macro Composition Pipeline
export {
  pipeline,
  parenthesize,
  voidify,
  awaitify,
  assertType,
  debugStep,
  MacroPipeline,
  type PipelineStep,
} from "./pipeline.js";

// Diagnostic Suppression Rules
export {
  registerDiagnosticSuppressionRule,
  registerDiagnosticSuppressionRuleOnce,
  registerOrReplaceDiagnosticSuppressionRule,
  clearDiagnosticSuppressionRules,
  getDiagnosticSuppressionRules,
  getDiagnosticSuppressionAuditLog,
  clearDiagnosticSuppressionAuditLog,
  evaluateDiagnosticSuppression,
  filterDiagnostics,
  isDiagnosticSuppressionAuditEnabled,
  setDiagnosticSuppressionAuditMode,
  type DiagnosticSuppressionRule,
  type DiagnosticSuppressionContext,
  type DiagnosticSuppressionAuditEntry,
  type DiagnosticSuppressionEvalResult,
} from "./diagnostic-suppression.js";

// Built-in diagnostic suppression rules
export { createMacroGeneratedRule, type PositionMapFn } from "./diagnostic-suppression-rules.js";

// Type rewrites (@opaque / @adt, PEP-012): found by declaration identity,
// through a per-Program index fed by providers (PEP-060 D2).
export {
  registerTypeRewriteProvider,
  getProgramTypeRewrites,
  getTypeRewritesDeclaredIn,
  getTypeRewriteForDeclaration,
  getTypeRewriteForSymbol,
  getTypeRewriteForType,
  getMemberRewrites,
  getTypeRewritesWithin,
  getTypeRewriteDeclarations,
  forEachTypeWithin,
  getModuleExportSymbols,
  hasTypeRewriteProviders,
  type TypeRewriteProvider,
  type TypeRewriteDeclaration,
  type TypeRewriteEntry,
  type ConstructorRewrite,
  type AccessorRewrite,
  type MethodInlinePattern,
} from "./type-rewrite-registry.js";

// A type as a type node a given file can contain (declaration annotations,
// match()'s scrutinee assertion)
export {
  exportedAs,
  aliased,
  importOf,
  typeToPortableTypeNode,
  portableTypeNode,
  PORTABLE_NODE_BUILDER_FLAGS,
  sourceSpecifierExtension,
  relativeImportStyleOf,
  type RelativeImportStyle,
} from "./portable-type-node.js";

// Can a name in a type node be written at a place in a file?
export { isTypeNodeNameableAt, canonicalSymbol, leftmostIdentifier } from "./type-node-scope.js";

// The type a JSDoc tag names, without its description
export { modulesNamedIn, typeInTag, type TagType } from "./tag-type.js";

// What an @opaque type's declarations say about its representation: its
// members, what `value` reads, which constructors return their argument
export {
  OPAQUE_IDENTITY_TAG,
  nullishOf,
  onlyValueOf,
  returnsItsParameter,
  valueAccessorOf,
  withoutCasts,
  type Nullish,
} from "./representation.js";
export {
  askMember,
  hasMember,
  isOwnSourceFile,
  keepWithTags,
  programWithInsertions,
  registerProgramWithTexts,
  type HasMember,
  type Insertions,
  type ValueAccessor,
} from "./representation-probe.js";
export {
  bindingOf,
  isDeclaredHere,
  isJavaScript,
  isLocalVariable,
  type Binding,
} from "./bindings.js";
export { keepFor, notedFor, registerKeep, type Keep, type Noted } from "./kept.js";

// Optional chains: their links, and the type each reads from
export {
  isLink,
  isOptionalLink,
  linkedType,
  nextLink,
  questionOf,
  skipNonNull,
  type ChainLink,
} from "./optional-chain.js";

// Erased expressions: `Some(x)` as `x` in the JavaScript and as written in the
// text the type check and the declarations are made from (PEP-060 item 3 W2)
export {
  eraseTo,
  eraseTagName,
  isErased,
  erasedValueOf,
  skipErasures,
  parenthesizedErasure,
  exponentBase,
  withKeptForms,
  writtenFormOf,
  checkAsWritten,
  checkedAsWrittenWith,
  type LeftOut,
  recordJavaScriptOnly,
  eraseStatement,
  findErasedReads,
  type CheckedTree,
  type ErasedReads,
  type KeptImport,
} from "./erased-expression.js";

// Performance profiling (moved from @typesugar/transformer in PEP-056 Wave 3 --
// shared by both the CLI/legacy pipeline and transformer-core, not just one)
export {
  profiler,
  PROFILING_ENABLED,
  type FileTimings,
  type AggregatedStats,
} from "./profiling.js";

export { sharedAcrossBuilds } from "./shared-state.js";
export { recordUndo, undoAfter } from "./pass-state.js";
