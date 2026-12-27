/**
 * Specialization — zero-cost typeclass abstraction via compile-time inlining
 *
 * The core philosophy of typesugar is zero-cost abstractions: you write generic,
 * typeclass-polymorphic code, and the transformer eliminates the abstraction
 * overhead at compile time — no dictionary passing, no indirect dispatch, no
 * closure allocation at runtime.
 *
 * ## How it works
 *
 * Specialization is a transparent compiler optimization (PEP-053), not an API —
 * there is no macro to call. Every call site that passes a known typeclass
 * dictionary is a candidate: the transformer inlines the dictionary's methods
 * directly, eliminating the indirection.
 *
 * ```typescript
 * // Generic (has runtime cost: dictionary passing, indirect dispatch)
 * function double<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> {
 *   return F.map(fa, x => x * 2);
 * }
 *
 * // Auto-specialized at the call site — no annotation needed:
 * const result = double(arrayFunctor, [1, 2, 3]);
 * // Compiles to: [1, 2, 3].map(x => x * 2)
 * ```
 *
 * ## Specialization strategies
 *
 * 1. **Dictionary elimination** — The dictionary parameter is removed from the
 *    function signature. All `F.method(...)` calls are replaced with the
 *    concrete implementation from the dictionary.
 *
 * 2. **Method inlining** — When the dictionary's methods are simple enough
 *    (single expression bodies), they're inlined directly at the call site.
 *
 * 3. **Type narrowing** — `Kind<F, A>` in the signature is replaced with the
 *    concrete type (e.g., `Array<A>`, `Option<A>`).
 *
 * A method whose body can't be an expression (a loop, try/catch) is called, not
 * inlined, and a call that can't be specialized soundly keeps passing the
 * instance: the code you wrote, semantically unchanged. Use `// @no-specialize` on a
 * call to opt it out explicitly.
 *
 * @module
 */

import * as ts from "typescript";
import { MacroContext } from "@typesugar/core";
import {
  stripCommentsDeep,
  cloneNodeDeep,
  assignmentTargets,
  isSyntheticNode,
  skipErasures,
  getProgramTypeRewrites,
  getTypeRewritesWithin,
} from "@typesugar/core";
import { HygieneContext } from "@typesugar/core";
import { sharedAcrossBuilds } from "@typesugar/core";
import {
  eqBigint,
  eqBoolean,
  eqNumber,
  eqString,
  hashBigint,
  hashBoolean,
  hashNumber,
  hashString,
  ordBigint,
  ordBoolean,
  ordNumber,
  ordString,
  showBigint,
  showBoolean,
  showNumber,
  showString,
} from "./primitives.js";
import { canChange, constantName, isConstantName } from "./can-change.js";

// ============================================================================
// Specialization Deduplication Cache
// ============================================================================

/**
 * Entry in the specialization cache representing a hoisted specialized function.
 */
export interface SpecCacheEntry {
  /** The identifier referencing the hoisted function */
  ident: ts.Identifier;
  /** The declaration of the function, for the top of the module */
  declaration: ts.Statement;
}

/**
 * Cache for deduplicated specializations within a single file.
 *
 * When multiple call sites specialize the same function with the same dictionary,
 * this cache ensures only one specialized version is generated. The specialized
 * function is hoisted to module scope and reused at all call sites.
 *
 * Key format: `fnSymbolId×dict1,dict2,...` where each entry identifies the
 * dictionary passed at that position — the resolved instance declaration, not
 * merely its type brand (two `Show<Point>` instances must not share a
 * specialization), in argument order (`pair(a, b)` ≠ `pair(b, a)`). Keying by
 * the function's symbol handles aliased imports (different local names, same
 * function). (deep review 1.0, tc#9)
 */
/**
 * Replace every character that cannot appear in an identifier with `_`.
 * A dictionary's brand can be a type's printed text (`Functor<any[]>` gives
 * the brand "any[]"), which used to leak into the hoisted name and make the
 * output unparseable (`const __double_any[]_0__ = ...`).
 */
function toIdentifierText(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    out += ts.isIdentifierPart(code, ts.ScriptTarget.ESNext) ? ch : "_";
  }
  return out;
}

export class SpecializationCache {
  private cache = new Map<string, SpecCacheEntry>();
  private hoistedDeclarations: ts.Statement[] = [];

  /**
   * Compute a cache key for a specialization.
   *
   * @param fnSymbolId - The TypeScript symbol ID of the function
   * @param dictIdentities - One identity per dictionary argument, in argument
   *   order (position-qualified instance identities; order is significant)
   * @returns Cache key string
   */
  static computeKey(fnSymbolId: string | number, dictIdentities: string[]): string {
    return `${fnSymbolId}×${dictIdentities.join(",")}`;
  }

  /**
   * Generate a hygienic name for a hoisted specialized function.
   *
   * @param fnName - The original function name
   * @param dictBrands - Array of dictionary brand names
   * @param hygiene - Hygiene context for name mangling
   * @returns A unique identifier for the specialized function
   */
  static generateHoistedName(
    fnName: string,
    dictBrands: string[],
    hygiene: HygieneContext
  ): ts.Identifier {
    const sortedBrands = [...dictBrands].sort();
    const baseName = `__${fnName}_${sortedBrands.join("_")}`;
    return hygiene.createIdentifier(toIdentifierText(baseName));
  }

  /**
   * Check if a specialization is already cached.
   */
  has(key: string): boolean {
    return this.cache.has(key);
  }

  /**
   * Get a cached specialization entry.
   */
  get(key: string): SpecCacheEntry | undefined {
    return this.cache.get(key);
  }

  /**
   * Store a new specialization in the cache.
   *
   * @param key - The cache key
   * @param ident - The identifier for the hoisted function
   * @param declaration - The declaration to hoist
   */
  set(key: string, ident: ts.Identifier, declaration: ts.Statement): void {
    this.cache.set(key, { ident, declaration });
    this.hoistedDeclarations.push(declaration);
  }

  /**
   * Hoist a specialization no other call may share (its callee has no
   * symbol identity to key the cache by).
   */
  hoistUncached(_ident: ts.Identifier, declaration: ts.Statement): void {
    this.hoistedDeclarations.push(declaration);
  }

  /**
   * Get all declarations that need to be hoisted to module scope.
   * Call this once when processing the source file to get statements to prepend.
   */
  getHoistedDeclarations(): ts.Statement[] {
    return this.hoistedDeclarations;
  }

  /**
   * Clear the cache and hoisted declarations.
   * Call this when starting to process a new file.
   */
  clear(): void {
    this.cache.clear();
    this.hoistedDeclarations = [];
  }

  /**
   * Get the number of cached specializations.
   */
  get size(): number {
    return this.cache.size;
  }
}

/**
 * The declaration of a specialized function: `function __fnName_Brand(…) { … }`.
 *
 * A function declaration and not a `const`: it exists before any code of the
 * module runs, also when an import cycle calls an exported function first.
 * Bundlers drop it when nothing calls it.
 */
export function createHoistedSpecialization(
  factory: ts.NodeFactory,
  ident: ts.Identifier,
  fn: ts.ArrowFunction
): ts.FunctionDeclaration {
  return factory.createFunctionDeclaration(
    fn.modifiers,
    undefined,
    ident,
    fn.typeParameters,
    fn.parameters,
    fn.type,
    ts.isBlock(fn.body)
      ? fn.body
      : factory.createBlock([factory.createReturnStatement(fn.body)], true)
  );
}

// ============================================================================
// Result Algebra System
// ============================================================================

/**
 * A declaration named by where it comes from. Return-type-driven
 * specialization resolves it through the checker and compares symbols, alias
 * imports followed; it never compares type or function names (PEP-062: a
 * third-party `Result`, such as neverthrow's, must not be taken for a
 * registered one).
 *
 * - `{ module, name }`: the export `name` of the module `module`, resolved
 *   from the file being transformed. A dotted `name` names a member:
 *   `"Result.ok"` is the static `ok` of the exported class or namespace
 *   `Result`.
 * - `{ global }`: the global the TypeScript lib declares under that name
 *   (`Promise`); a module's own declaration of the same name is not it.
 */
export type DeclarationRef =
  | { readonly module: string; readonly name: string }
  | { readonly global: string };

/**
 * A Result type that return-type-driven specialization may rewrite: the type
 * a function returns and the functions that construct its success and
 * failure values. Only calls that resolve to one of these constructors are
 * rewritten.
 */
export interface ResultSource {
  /** Name of the source, for registration and diagnostics. */
  name: string;
  /** The Result type (an interface, class or type alias). */
  type: DeclarationRef;
  /** Constructors of a success value: `ok(value)`, `Result.ok(value)`. */
  ok: readonly DeclarationRef[];
  /** Constructors of a failure value: `err(error)`, `Result.err(error)`. */
  err: readonly DeclarationRef[];
}

/**
 * A Result algebra defines how to rewrite `ok()` and `err()` constructors
 * when specializing a Result-returning function to a target type.
 *
 * This enables polymorphic Result functions to be specialized to different
 * target types (Option, Either, bare T) without manual intervention.
 */
export interface ResultAlgebra {
  /** Name of the algebra (e.g., "Option", "Either", "Unsafe") */
  name: string;

  /**
   * The types this algebra targets, by declaration. When the contextual
   * type is one of these (or an alias import of one), this algebra is used.
   * e.g., `[{ module: "@typesugar/fp", name: "Option" }]`
   */
  targetTypes: readonly DeclarationRef[];

  /**
   * Rewrite rule for `ok(value)` calls.
   * The function receives the value expression and returns the rewritten expression.
   */
  rewriteOk: (ctx: MacroContext, value: ts.Expression) => ts.Expression;

  /**
   * Rewrite rule for `err(error)` calls.
   * The function receives the error expression and returns the rewritten expression.
   */
  rewriteErr: (ctx: MacroContext, error: ts.Expression) => ts.Expression;

  /**
   * Whether this algebra preserves the error type information.
   * true for Either (keeps error in Left), false for Option (discards error)
   */
  preservesError: boolean;
}

/**
 * The registration key of a declaration reference: the module specifier plus
 * export name (or the global name), the same pair `resolveDeclarationRef`
 * resolves through the checker. Not a name lookup: two algebras or sources
 * that share a `name` but target different declarations are distinct.
 */
function declarationRefKey(ref: DeclarationRef): string {
  return "global" in ref ? `global:${ref.global}` : `module:${ref.module}#${ref.name}`;
}

/**
 * The key a Result algebra is registered under: the declarations it targets
 * (sorted, so the order they are listed in doesn't matter). Re-registering an
 * algebra for the same target declarations replaces it; its `name` is only a
 * label for diagnostics. Also the algebra's identity in specialization cache
 * keys.
 */
export function resultAlgebraKey(algebra: ResultAlgebra): string {
  return algebra.targetTypes.map(declarationRefKey).sort().join("|");
}

/** The key a Result source is registered under: its Result type's declaration. */
export function resultSourceKey(source: ResultSource): string {
  return declarationRefKey(source.type);
}

/**
 * Registered Result algebras, keyed by the declarations they target
 * ({@link resultAlgebraKey}). Filled at package load (fp's and std's
 * `./macros` entries) and by third-party macro packages, never while a file
 * is transformed, and matched against a call by declaration identity
 * (`refIsAmong` in transformer-core), so transform order doesn't matter.
 */
const resultAlgebraRegistry = sharedAcrossBuilds(
  "resultAlgebras@1",
  () => new Map<string, ResultAlgebra>()
);

/**
 * Registered Result sources, keyed by their Result type's declaration
 * ({@link resultSourceKey}). Both registries are shared by the CJS and ESM
 * builds of this package: a `./macros` entry registers into the CJS build,
 * the transformer reads the ESM one (F20).
 */
const resultSourceRegistry = sharedAcrossBuilds(
  "resultSources@1",
  () => new Map<string, ResultSource>()
);

/**
 * Register a Result algebra for use in return-type-driven specialization.
 * An algebra already registered for the same target declarations is replaced.
 */
export function registerResultAlgebra(algebra: ResultAlgebra): void {
  resultAlgebraRegistry.set(resultAlgebraKey(algebra), algebra);
}

/** Every registered Result algebra. */
export function getResultAlgebras(): readonly ResultAlgebra[] {
  return [...resultAlgebraRegistry.values()];
}

/**
 * Register a Result type whose functions return-type-driven specialization
 * may rewrite. A Result type that isn't registered is never rewritten. A
 * source already registered for the same Result type declaration is replaced.
 */
export function registerResultSource(source: ResultSource): void {
  resultSourceRegistry.set(resultSourceKey(source), source);
}

/** Every registered Result source. */
export function getResultSources(): readonly ResultSource[] {
  return [...resultSourceRegistry.values()];
}

// Built-in Result algebras (Option, Either, Promise) are registered by
// their owning packages' own `./macros` entries, not seeded here — PEP-055
// Phase D relocation. `optionResultAlgebra`/`eitherResultAlgebra` live in
// `@typesugar/fp/macros` (`packages/fp/src/macros.ts`); `promiseResultAlgebra`
// lives in `@typesugar/std/macros` (`packages/std/src/macros/index.ts`).
// `registerResultAlgebra` and `registerResultSource` remain the extension
// points for third-party result types — this file calls neither itself.
// No package registers a Result SOURCE today: fp's zero-cost Result was
// removed before 1.0, and PEP-062 Wave 4 replaces this mechanism with
// `ApplicativeError` instances.

// ============================================================================
// Specialization Registry
// ============================================================================

/**
 * Maps dictionary variable names to their known method implementations.
 * Populated by registerInstance() or by analyzing const declarations.
 */
export interface DictMethodMap {
  /** The URI/brand name (e.g., "Array", "Option") */
  brand: string;
  /** Maps method names to their implementation source */
  methods: Map<string, DictMethod>;
}

export interface DictMethod {
  /** The implementation as an AST node — how inlining substitutes the call. */
  node?: ts.Expression;
  /**
   * The method's real (program-attached) declaration, when `node` is a copy
   * of it or may be: what the checker's resolved signature at a call is
   * compared with, by identity, to read the call's type arguments for the
   * method's own type parameters (transformer-core's
   * `instantiatedTypeParameters`). Never inlined from or mutated.
   */
  declaration?: ts.Node;
  /** Parameter names for the method */
  params: string[];
  /**
   * For methods extracted from source with a TypeChecker: each identifier the
   * body references outside itself, mapped to the symbol it resolves to where
   * the method is defined. Call sites must resolve every name to the SAME
   * symbol before inlining (a call-site local named like a module-level helper
   * would otherwise capture it — deep review 1.0, tc#18).
   */
  freeSymbols?: ReadonlyMap<string, ts.Symbol>;
  /**
   * Likewise for the type names the method's annotations and assertions use
   * (`Option<A>`, `as Acc<B>`), its own type parameters excluded. An inlined
   * body keeps a type name where it resolves to the same symbol at the call
   * site; one the call site doesn't import is named through an import type
   * (`import("./ord.js").P`), and a call whose body names a type that can't
   * be named there (the method's own `A`) is not inlined. Never `any`.
   */
  typeSymbols?: ReadonlyMap<string, ts.Symbol>;
}

/**
 * The methods of known typeclass instances, keyed by the instance's
 * declaration: two unrelated instances that share a name (different files)
 * are distinct. Keyed by the ORIGINAL declaration node
 * (`ts.getOriginalNode`), so a visited/updated copy of a declaration finds
 * the same entry. Per Program too: a watch rebuild reuses the SourceFile of an
 * unchanged file, but an edit to another can change what its instance's
 * methods need (an operator that now has an instance).
 *
 * There is no lookup by name: a reference is resolved through the checker to
 * its declaration first (transformer-core's `resolveDictForIdentifier`).
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): written by
 * `@impl` while its file is transformed, and by source extraction
 * (`tryExtractInstanceFromSource`) when it reads an instance's declaration.
 * Neither writes an instance that something may change (a `let`,
 * `inst.show = ...`): its declaration doesn't say what a call does.
 * It is a cache, not the source of truth: every consumer extracts from the
 * declaration first and reads this only when that fails, so the order files
 * are transformed in doesn't change what is found for a declaration that can
 * be read.
 */
const instanceMethodsByDeclaration = new WeakMap<ts.Program, WeakMap<ts.Node, DictMethodMap>>();
/** The files of those declarations; undefined for one that a macro made. */
const filesWithInstanceMethods = new WeakMap<ts.Program, Set<ts.SourceFile | undefined>>();

/**
 * Register a typeclass instance's methods for specialization using AST nodes.
 * Called by `@impl` and by source extraction, keyed by the instance's
 * `VariableDeclaration` ({@link getInstanceMethodsForDeclaration}); only for
 * one whose methods are never replaced. With no methods, it has no entry.
 */
export function registerInstanceMethodsFromAST(
  program: ts.Program,
  declaration: ts.Node,
  brand: string,
  methods: Map<string, DictMethod>
): void {
  let entries = instanceMethodsByDeclaration.get(program);
  if (!entries) instanceMethodsByDeclaration.set(program, (entries = new WeakMap()));
  const original = ts.getOriginalNode(declaration);
  if (methods.size === 0) {
    entries.delete(original);
    return;
  }
  entries.set(original, { brand, methods });
  let files = filesWithInstanceMethods.get(program);
  if (!files) filesWithInstanceMethods.set(program, (files = new Set()));
  files.add(original.getSourceFile() as ts.SourceFile | undefined);
}

/**
 * Can {@link getInstanceMethodsForDeclaration} have something for a declaration in `file`? To ask
 * before the declaration is read, which can need the file to be parsed (PEP-072).
 */
export function mayHaveInstanceMethods(program: ts.Program, file: ts.SourceFile): boolean {
  const files = filesWithInstanceMethods.get(program);
  return files !== undefined && (files.has(file) || files.has(undefined));
}

/**
 * The methods registered for exactly this instance declaration (see
 * {@link registerInstanceMethodsFromAST}), or undefined if it was not
 * registered.
 */
export function getInstanceMethodsForDeclaration(
  program: ts.Program,
  declaration: ts.Node
): DictMethodMap | undefined {
  return instanceMethodsByDeclaration.get(program)?.get(ts.getOriginalNode(declaration));
}

/**
 * Resolve an object-literal member that is not a direct function expression —
 * a property-access reference (`map: optionFunctor.map`), an identifier
 * reference (`map: mapOption`), or a shorthand property (`{ map }`) — to the
 * underlying method implementation. Supplied by the source-extraction layer,
 * which has TypeChecker access (PEP-053 Wave 2 gap 4).
 */
export type MemberMethodResolver = (expr: ts.Expression | ts.Identifier) => DictMethod | undefined;

/**
 * Extract method implementations from an object literal expression.
 * Used by @impl and @derive to register instances for specialization.
 *
 * @param objLiteral - The object literal containing method implementations
 * @param hygiene - Optional hygiene context for generating safe placeholder names
 * @param resolveMember - Optional resolver for indirect members (property-access,
 *   identifier, shorthand); without it those members are skipped as before
 * @returns A map of method names to their DictMethod info
 */
export function extractMethodsFromObjectLiteral(
  objLiteral: ts.ObjectLiteralExpression,
  hygiene?: HygieneContext,
  resolveMember?: MemberMethodResolver
): Map<string, DictMethod> {
  const methods = new Map<string, DictMethod>();

  const makeParamPlaceholder = (index: number): string => {
    return hygiene ? hygiene.mangleName(`param_${index}`) : `__param${index}`;
  };

  for (const prop of objLiteral.properties) {
    // Handle property assignments: { methodName: (a, b) => ... }
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
      const methodName = prop.name.text;
      const initializer = prop.initializer;

      // Skip non-method properties (like URI)
      if (methodName === "URI") continue;

      if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
        const params = initializer.parameters.map((p, i) => {
          if (ts.isIdentifier(p.name)) {
            return p.name.text;
          }
          // Handle destructuring patterns by using a placeholder
          return makeParamPlaceholder(i);
        });

        methods.set(methodName, {
          node: initializer,
          params,
        });
      } else if (
        resolveMember &&
        (ts.isPropertyAccessExpression(initializer) || ts.isIdentifier(initializer))
      ) {
        // Indirect member: `map: optionFunctor.map` or `map: mapOption`
        const resolved = resolveMember(initializer);
        if (resolved) {
          methods.set(methodName, resolved);
        }
      }
    }

    // Handle method declarations: { methodName(a, b) { ... } }
    if (ts.isMethodDeclaration(prop) && ts.isIdentifier(prop.name)) {
      const methodName = prop.name.text;

      // Skip non-method properties
      if (methodName === "URI") continue;

      const params = prop.parameters.map((p, i) => {
        if (ts.isIdentifier(p.name)) {
          return p.name.text;
        }
        return makeParamPlaceholder(i);
      });

      // Convert method declaration to arrow function expression for storage
      // We store the method body and params; inlineMethod will handle it
      methods.set(methodName, {
        node: prop as unknown as ts.Expression, // Store the method declaration
        params,
      });
    }

    // Handle shorthand property: { methodName } where methodName is a function variable
    if (ts.isShorthandPropertyAssignment(prop)) {
      if (prop.name.text === "URI") continue;
      if (resolveMember) {
        const resolved = resolveMember(prop.name);
        if (resolved) {
          methods.set(prop.name.text, resolved);
        }
      }
      // Without a resolver we can't extract the implementation from shorthand - skip
      continue;
    }
  }

  return methods;
}

// ---------------------------------------------------------------------------
// Primitive intrinsic registry — separate from the declaration-keyed instance
// map above so tryAutoSpecialize doesn't pick up primitives as specializable
// instances. Only tryInlineDerivedInstanceCall consults this registry.
//
// Keyed by the export name of a fixed typesugar primitive, not by declaration:
// this registry's contents aren't per-compilation state at all — it's
// populated exactly once, at module load, by reflecting primitives.ts's fixed,
// unchanging exports (loadPrimitiveIntrinsicsFromReflection, below). The same
// 16 entries are correct for every ts.Program that will ever exist in this
// process, and callers check that the name resolves to the typesugar
// primitive (`isTypesugarPrimitive`) before using an entry.
// ---------------------------------------------------------------------------

const primitiveIntrinsicRegistry = new Map<string, DictMethodMap>();

/**
 * Look up instance methods from the primitive intrinsic registry only —
 * i.e. NOT the per-file `@impl`-derived registry. Callers that inline by
 * bare identifier name (`eqNumber.eq(a, b)`) need to distinguish this
 * source: a well-known intrinsic name like `eqNumber` has no corresponding
 * user declaration in a correct program (it's a synthetic reference the
 * transformer itself injects), so a caller can safely treat any resolvable
 * user declaration for that identifier as shadowing — see
 * `tryInlineDerivedInstanceCall` in transformer-core/specialization.ts.
 */
export function getPrimitiveIntrinsicMethods(dictName: string): DictMethodMap | undefined {
  return primitiveIntrinsicRegistry.get(dictName);
}

// ============================================================================
// Built-in instance registrations — REMOVED (PEP-053 Wave 4)
// ============================================================================
//
// The ~28 static registerInstanceMethods(...) builtins (source-code-as-strings
// copies of the fp/std/effect instances) are gone. Instance method bodies now
// come exclusively from source extraction (instance-extraction.ts): same rules
// for std/fp/effect as for user instances — no builtin magic. Instances whose
// bodies reference their module's local helpers or imports fall back to
// dictionary passing at cross-module call sites (always correct).

// ============================================================================
// Primitive Typeclass Intrinsics — inline to native operators (PEP-052 Wave 7)
// ============================================================================
//
// eqNumber.equals(a, b) → a === b, ordNumber.compare(a, b) → a < b ? -1 : …,
// etc. These used to be hand-written source strings restating primitives.ts's
// real instances — an independently-maintained copy that had drifted for 6 of
// 16 entries (e.g. showString's escaping, ordString's locale-dependence — both
// fixed in primitives.ts directly rather than perpetuated here).
//
// Rather than hand-typing them a second time OR re-reading primitives.ts's
// source text from disk (tried and reverted — this package's specialize.ts
// gets bundled into @typesugar/playground's browser-target IIFE build via
// runtime-entry.ts, where Node's fs/path/url modules don't exist; a
// filesystem read here broke that build), this imports the REAL, live
// primitives.ts values — an ordinary import, works in any environment — and
// reflects each method's own source text via `Function.prototype.toString()`,
// which is standard JS, not a Node API. That text is parsed into a real AST
// node (DictMethod.node), so the registry still holds the same shape
// extractMethodsFromObjectLiteral produces for real user/std/fp/effect
// instances (instance-extraction.ts) — just derived from a live value's
// reflection instead of a call site's Program/TypeChecker.
//
// Single source of truth, automatically: since these are the actual
// primitives.ts functions (not a copy), there is nothing left to drift.
//
// Safe-by-construction, with an explicit guard for the one way this can go
// wrong: a primitive's real body may call ANOTHER primitives.ts export as a
// module-scope helper (e.g. hashNumber/hashBigint both fall back to
// hashString.hash for non-trivial inputs) — a reference that's correctly
// bound when the function actually RUNS (closed over its own module), but
// would be an unbound free identifier if its text were inlined verbatim at
// a user's call site. `hasOnlySafeFreeIdentifiers` below rejects any body
// referencing anything other than its own parameters or a small allowlist
// of real JS globals, so such methods are simply never registered — the
// call falls through to an ordinary (correct) function call instead of
// generating a ReferenceError. Every other skip path (parse failure, parse
// errors, non-arrow node, non-identifier params) degrades the same way:
// only the inlining optimization is lost, never correctness.
//
// A second, distinct environment hazard: @typesugar/playground's
// runtime-entry.ts (the sandboxed-iframe bundle used to EVALUATE already-
// transformed code, separate from browser.ts which TRANSFORMS it) stubs
// `typescript` out entirely via an esbuild plugin — that stub doesn't even
// export `createSourceFile`, so calling it there throws immediately at this
// module's top-level load. `loadPrimitiveIntrinsicsFromReflection`'s
// top-level try/catch exists for exactly this: an environment where parsing
// isn't available at all degrades to "no intrinsics registered," not a
// crash that takes down every other export this package provides.

/** Named one by one: with `import * as`, a bundler keeps all of primitives.ts in every program that has `implicit`. */
const PRIMITIVE_INSTANCES = {
  number: { eqNumber, ordNumber, showNumber, hashNumber },
  string: { eqString, ordString, showString, hashString },
  boolean: { eqBoolean, ordBoolean, showBoolean, hashBoolean },
  bigint: { eqBigint, ordBigint, showBigint, hashBigint },
};

const SAFE_GLOBALS = new Set([
  "JSON",
  "String",
  "Number",
  "Math",
  "Array",
  "Boolean",
  "Object",
  "RegExp",
  "isNaN",
  "isFinite",
  "parseInt",
  "parseFloat",
  "undefined",
  "NaN",
  "Infinity",
]);

/**
 * Names bound ANYWHERE within the body — `let`/`const`/`var` declarations,
 * catch clause bindings, nested function parameters. Not full lexical-scope
 * analysis (no shadowing/TDZ precision) — deliberately coarse, since this
 * only ever runs over the 16 small, non-nested, self-contained primitives in
 * primitives.ts, not arbitrary user code. Good enough to distinguish a
 * method's own locals (e.g. hashString's `let hash`/`for (let i …)`) from a
 * genuine free reference to something outside it.
 */
function collectLocallyDeclaredNames(body: ts.Node, names: Set<string>): void {
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      names.add(node.name.text);
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      names.add(node.name.text);
    } else if (
      ts.isCatchClause(node) &&
      node.variableDeclaration &&
      ts.isIdentifier(node.variableDeclaration.name)
    ) {
      names.add(node.variableDeclaration.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
}

function hasOnlySafeFreeIdentifiers(body: ts.Node, paramNames: ReadonlySet<string>): boolean {
  const boundNames = new Set(paramNames);
  collectLocallyDeclaredNames(body, boundNames);

  let safe = true;
  const visit = (node: ts.Node): void => {
    if (!safe) return;
    if (ts.isPropertyAccessExpression(node)) {
      visit(node.expression); // `.name` is a member, not a free reference
      return;
    }
    if (ts.isIdentifier(node)) {
      if (!boundNames.has(node.text) && !SAFE_GLOBALS.has(node.text)) safe = false;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return safe;
}

function parseAsStandaloneExpression(text: string): ts.Expression | undefined {
  // Arrow functions parse fine as a bare ExpressionStatement, so the paren
  // wrap isn't load-bearing for them — but a `function` expression or
  // method-shorthand form at statement-start position is NOT unambiguous
  // (`function`/an identifier there starts a declaration), so wrapping is
  // kept as cheap defense-in-depth for any reflected text that isn't an
  // arrow (the `ts.isArrowFunction` check below rejects those anyway).
  const sourceFile = ts.createSourceFile("intrinsic.ts", `(${text})`, ts.ScriptTarget.Latest, true);
  const diagnostics = (sourceFile as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
  if (diagnostics && diagnostics.length > 0) return undefined;
  const [stmt] = sourceFile.statements;
  if (!stmt || !ts.isExpressionStatement(stmt)) return undefined;
  const expr = stmt.expression;
  return ts.isParenthesizedExpression(expr) ? expr.expression : expr;
}

function loadPrimitiveIntrinsicsFromReflection(): void {
  // `ts.createSourceFile` isn't available everywhere this package's compiled
  // output loads: @typesugar/playground's runtime-entry.ts (the sandboxed
  // iframe bundle used to EVALUATE already-transformed code, as opposed to
  // the separate browser.ts bundle that TRANSFORMS it) stubs `typescript`
  // out entirely via an esbuild plugin, since that sandbox never needs real
  // macro expansion — its stub doesn't even export `createSourceFile`, so
  // calling it throws immediately. A single top-level try/catch around the
  // whole load — rather than the environment failing the same way on every
  // one of the 16×N iterations — is enough: if parsing isn't available at
  // all, nothing gets registered, calls fall through to real (correct)
  // function calls, and every OTHER export from this module still loads
  // normally instead of the whole package failing to import.
  try {
    for (const [brand, instances] of Object.entries(PRIMITIVE_INSTANCES)) {
      for (const [dictName, dict] of Object.entries(instances)) {
        const methods = new Map<string, DictMethod>();
        for (const [methodName, fn] of Object.entries<Function>(dict)) {
          const node = parseAsStandaloneExpression(fn.toString());
          if (!node || !ts.isArrowFunction(node)) continue;
          // Reject destructuring params outright rather than fabricating a
          // placeholder name that could never be substituted. NOTE: this only
          // checks `p.name` is a plain identifier — it does NOT reject rest
          // params or defaulted params (both still have an identifier name),
          // and a defaulted param's initializer expression is never scanned by
          // hasOnlySafeFreeIdentifiers (only node.body is). None of the 16 real
          // primitives use rest/default params today, so this is a latent gap
          // for a hypothetical future primitives.ts rewrite, not a live one.
          if (!node.parameters.every((p) => ts.isIdentifier(p.name))) continue;
          const params = node.parameters.map((p) => (p.name as ts.Identifier).text);
          if (!hasOnlySafeFreeIdentifiers(node.body, new Set(params))) continue;

          methods.set(methodName, { node: cloneNodeDeep(node), params });
        }

        if (methods.size > 0) {
          primitiveIntrinsicRegistry.set(dictName, { brand, methods });
        }
      }
    }
  } catch {
    // See comment above: an environment without a working `typescript`
    // parser degrades to "no intrinsic inlining," not a load-time crash.
  }
}

loadPrimitiveIntrinsicsFromReflection();

// ============================================================================
// Safe method inlining
// ============================================================================
//
// Inlining `inst.method(a1, a2)` replaces a call with the method's body, with
// each parameter reference replaced by its argument. That is only a pure
// optimization when it cannot change behaviour (deep review 1.0, tc#1-#4).
//
// `inlineMethod` DECLINES (returns undefined — the caller keeps the ordinary
// call) when the body depends on its receiver or activation: `this`, `super`,
// `arguments` or `new.target` outside a nested non-arrow function, its own
// `await`/`yield`, or an async/generator method.
//
// Otherwise it substitutes arguments directly into the body when ALL of the
// following hold, and else falls back to applying the method as an IIFE,
// `((a, b) => body)(arg1, arg2)` — arguments evaluated once, in order, into
// the body's own scope, i.e. exactly the call's semantics minus the
// dictionary lookup:
//
// - The parameters are plain identifiers with no default or rest, and the
//   call passes exactly one non-spread argument per parameter.
// - No binding declared anywhere in the body (locals, nested parameters,
//   catch variables) has the name of a parameter (substitution would reach
//   the shadowed inner references) or of any identifier used in an argument
//   (the inlined argument would be captured by the body's local).
// - No parameter is assigned to or updated in the body.
// - Arguments keep their evaluation semantics:
//     * literals: unrestricted;
//     * arrow/function expressions: referenced at most once (no duplication);
//     * identifiers, `this`, property-access chains on those ("stable"):
//       any number of references, but a reference inside a nested function
//       (evaluated later, not at call time) is only allowed for an identifier
//       bound to a const/function/class/enum/import declaration;
//     * anything else ("effectful", e.g. calls): referenced exactly once,
//       not inside a nested function or a conditionally-evaluated position
//       (`&&`/`||`/`??` right side, `?:` branches, optional chains, code after
//       an `if`), with no call/assignment/update/delete/await/yield evaluated
//       in the body before it, effectful arguments referenced in argument
//       order, and every stable argument to its left read before it and every
//       stable argument to its right read after it.
//   An argument the body reads after an operation that can write to it is
//   evaluated first instead (see argumentsReadLate).
//
// Substitution replaces only identifier REFERENCES — never property names,
// object-literal keys, method names, binding-pattern property names or
// labels — and expands a shorthand property `{ a }` to `{ a: <arg> }`.
// Arguments that are not primary expressions are parenthesized.
//
// Known residuals (documented, not checked):
// - A getter, or a conversion (`valueOf`) an operator runs, that has an effect
//   is taken for a plain read, so its effect can move, repeat or not happen.
// - What a value's type hides is not seen: an array whose
//   iterator writes.
// - A function argument that a nested function of the body reads
//   (`xs.map((ys) => ys.map(g))`) is made each time that runs, so it is not
//   the same function each time. Binding `g` first would lose the types of its
//   parameters.
// - An effectful argument is evaluated after what the body reads before its
//   parameter: `(o, x) => [o.v, x]` called with `(b, ++b.v)` reads `b.v`
//   first. Evaluating every such argument first would put a `const` or a
//   wrapper around ordinary operator chains (`a + scale(b)`).

type InlineableFunction =
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.MethodDeclaration
  | ts.FunctionDeclaration;

function asInlineableFunction(node: ts.Node): InlineableFunction | undefined {
  if (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isFunctionDeclaration(node)
  ) {
    return node;
  }
  return undefined;
}

interface WalkState {
  /** Inside a nested function: not evaluated at call time. */
  nestedFn: boolean;
  /** Inside a nested non-arrow function or class: `this`/`arguments` rebound. */
  nonArrow: boolean;
  /** Possibly not evaluated (short-circuit RHS, ?: branch, optional chain, after a statement that can leave). */
  cond: boolean;
}

interface Alternative {
  walk(): void;
  leaves: boolean;
}

interface WalkHooks {
  /** An identifier in a reference (read or write) position. */
  ref?(id: ts.Identifier, st: WalkState, isWrite: boolean): void;
  /** `node`, which can have an effect or run other code, completed (post-order). */
  effect?(st: WalkState, node: ts.Node): void;
  /** Only one of `first` and `second`, which walk them, runs. `leaves`: does nothing after them run then? */
  either?(first: Alternative, second: Alternative): void;
  /** `this`/`super`/`arguments`/`new.target` bound to the inlined function. */
  receiver?(): void;
  /** `await`/`yield` belonging to the inlined function. */
  suspend?(): void;
  /** Any binding name declared within the walked node. */
  binding?(name: string): void;
  /** A construct the analysis doesn't model. */
  unsupported?(node: ts.ClassLikeDeclaration, st: WalkState): void;
}

const LOGICAL_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function isAssignmentOperatorKind(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** Evaluates its left operand, then its right one, always both. */
function isPlainOperator(kind: ts.SyntaxKind): boolean {
  return !LOGICAL_OPERATORS.has(kind) && !isAssignmentOperatorKind(kind);
}

function walkBindingName(name: ts.BindingName, st: WalkState, h: WalkHooks): void {
  if (ts.isIdentifier(name)) {
    h.binding?.(name.text);
    return;
  }
  if (ts.isArrayBindingPattern(name)) h.effect?.(st, name);
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) walkNode(element, st, h);
  }
}

function walkFunction(
  fn: ts.SignatureDeclaration & { body?: ts.Node },
  st: WalkState,
  h: WalkHooks
): void {
  const inner: WalkState = {
    nestedFn: true,
    nonArrow: st.nonArrow || !ts.isArrowFunction(fn),
    cond: st.cond,
  };
  if ((ts.isFunctionExpression(fn) || ts.isFunctionDeclaration(fn)) && fn.name) {
    h.binding?.(fn.name.text);
  }
  for (const p of fn.parameters) walkNode(p, inner, h);
  if (fn.body) walkNode(fn.body, inner, h);
}

/** Erased as a whole. `ts.isTypeNode` also accepts `f<T>`, a value with type arguments. */
function isTypeSyntax(node: ts.Node): boolean {
  return (
    (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isTypeParameterDeclaration(node)
  );
}

/**
 * Walk a method body in evaluation order, distinguishing identifier
 * references from non-reference identifier positions (property names, keys,
 * labels, types). Shared by the inliner's analysis and the free-name scan.
 */
function walkNode(node: ts.Node, st: WalkState, h: WalkHooks): void {
  const go = (n: ts.Node | undefined, s: WalkState = st): void => {
    if (n) walkNode(n, s, h);
  };
  const condSt: WalkState = { ...st, cond: true };
  const either = (...branches: [ts.Node, ts.Node | undefined]): void => {
    const [first, second] = branches.map((n) => ({
      walk: () => go(n, condSt),
      leaves:
        !!n &&
        ts.isStatement(n) &&
        !canCompleteNormally([n]) &&
        !findStatement(n, ts.isBreakStatement),
    }));
    if (h.either) h.either(first, second);
    else for (const branch of [first, second]) branch.walk();
  };

  if (isTypeSyntax(node)) return;

  if (ts.isIdentifier(node)) {
    if (node.text === "arguments" && !st.nonArrow) h.receiver?.();
    h.ref?.(node, st, false);
    return;
  }
  switch (node.kind) {
    case ts.SyntaxKind.ThisKeyword:
    case ts.SyntaxKind.SuperKeyword:
      if (!st.nonArrow) h.receiver?.();
      return;
  }
  if (ts.isMetaProperty(node)) {
    if (!st.nonArrow) h.receiver?.();
    return;
  }
  if (ts.isPropertyAccessExpression(node)) {
    go(node.expression);
    return;
  }
  if (ts.isQualifiedName(node)) return;
  if (ts.isPropertyAssignment(node)) {
    if (ts.isComputedPropertyName(node.name)) go(node.name);
    go(node.initializer);
    return;
  }
  if (ts.isShorthandPropertyAssignment(node)) {
    h.ref?.(node.name, st, false);
    go(node.objectAssignmentInitializer, condSt);
    return;
  }
  if (ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
    if (ts.isComputedPropertyName(node.name)) go(node.name);
    walkFunction(node, st, h);
    return;
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
    walkFunction(node, st, h);
    return;
  }
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    h.unsupported?.(node, st);
    return;
  }
  if (ts.isBindingElement(node)) {
    if (node.propertyName && ts.isComputedPropertyName(node.propertyName)) go(node.propertyName);
    go(node.initializer, condSt);
    walkBindingName(node.name, st, h);
    return;
  }
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
    go(node.initializer);
    walkBindingName(node.name, st, h);
    return;
  }
  if (ts.isCatchClause(node)) {
    if (node.variableDeclaration) walkBindingName(node.variableDeclaration.name, st, h);
    go(node.block);
    return;
  }
  if (ts.isLabeledStatement(node)) {
    go(node.statement);
    return;
  }
  if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) return;
  if (ts.isSpreadElement(node)) {
    go(node.expression);
    h.effect?.(st, node);
    return;
  }
  if (ts.isJsxAttribute(node)) {
    go(node.initializer);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (LOGICAL_OPERATORS.has(op)) {
      go(node.left);
      go(node.right, condSt);
      if (isAssignmentOperatorKind(op)) h.effect?.(st, node);
      return;
    }
    if (isAssignmentOperatorKind(op)) {
      if (ts.isArrayLiteralExpression(node.left) || ts.isObjectLiteralExpression(node.left)) {
        // A pattern's defaults and computed keys are evaluated after the
        // value, with assignments and an iterator's steps between them.
        go(node.right);
        h.effect?.(st, node);
        for (const t of assignmentTargets(node)) if (ts.isIdentifier(t)) h.ref?.(t, st, true);
        go(node.left);
        return;
      }
      if (ts.isIdentifier(node.left)) {
        h.ref?.(node.left, st, true);
      } else {
        go(node.left);
      }
      go(node.right);
      h.effect?.(st, node);
      return;
    }
    // Down the left side in a loop: `a + b + c + ...` nests once per term.
    const rights: ts.Expression[] = [];
    let left: ts.Expression = node;
    while (ts.isBinaryExpression(left) && isPlainOperator(left.operatorToken.kind)) {
      rights.push(left.right);
      left = left.left;
    }
    go(left);
    for (const right of rights.reverse()) go(right);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    go(node.condition);
    either(node.whenTrue, node.whenFalse);
    return;
  }
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    const isUpdate =
      node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken;
    if (isUpdate && ts.isIdentifier(node.operand)) {
      h.ref?.(node.operand, st, true);
    } else {
      go(node.operand);
    }
    if (isUpdate) h.effect?.(st, node);
    return;
  }
  if (ts.isDeleteExpression(node)) {
    go(node.expression);
    h.effect?.(st, node);
    return;
  }
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    go(node.expression);
    const argSt = ts.isOptionalChain(node) ? condSt : st;
    for (const a of node.arguments ?? []) go(a, argSt);
    h.effect?.(st, node);
    return;
  }
  if (ts.isElementAccessExpression(node)) {
    go(node.expression);
    go(node.argumentExpression, ts.isOptionalChain(node) ? condSt : st);
    return;
  }
  if (ts.isTaggedTemplateExpression(node)) {
    go(node.tag);
    go(node.template);
    h.effect?.(st, node);
    return;
  }
  if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) {
    if (!st.nestedFn) h.suspend?.();
    go(node.expression);
    h.effect?.(st, node);
    return;
  }
  if (ts.isIfStatement(node)) {
    go(node.expression);
    either(node.thenStatement, node.elseStatement);
    return;
  }
  if (ts.isBlock(node)) {
    let s = st;
    for (const stmt of node.statements) {
      go(stmt, s);
      if (!ts.isVariableStatement(stmt) && !ts.isExpressionStatement(stmt)) s = condSt;
    }
    // Leaving the block disposes of what it holds.
    if (node.statements.some(isUsingStatement)) h.effect?.(st, node);
    return;
  }
  if (ts.isCaseBlock(node)) {
    // `default` runs after every `case` was compared, wherever it is written.
    for (const c of node.clauses) if (ts.isCaseClause(c)) go(c.expression, condSt);
    for (const c of node.clauses) for (const stmt of c.statements) go(stmt, condSt);
    if (node.clauses.some((c) => c.statements.some(isUsingStatement))) h.effect?.(st, node);
    return;
  }
  if (ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    go(node.expression);
    h.effect?.(st, node);
    for (const t of assignmentTargets(node)) if (ts.isIdentifier(t)) h.ref?.(t, st, true);
    go(node.initializer);
    go(node.statement);
    return;
  }
  ts.forEachChild(node, (child) => {
    walkNode(child, st, h);
  });
}

/** The first statement in `node`, itself included, that `is` accepts; none of a nested function's. */
function findStatement(node: ts.Node, is: (n: ts.Node) => boolean): ts.Node | undefined {
  if (is(node)) return node;
  if (ts.isExpression(node) || ts.isFunctionLike(node) || ts.isClassLike(node)) return undefined;
  return ts.forEachChild(node, (child) => findStatement(child, is));
}

function isUsingStatement(s: ts.Statement): boolean {
  return ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Using) !== 0;
}

const TOP_LEVEL_STATE: WalkState = { nestedFn: false, nonArrow: false, cond: false };

/**
 * Names a method body references that are not its own parameters — i.e. the
 * identifiers that must resolve to the same declarations wherever the body is
 * inlined. Coarse by design: a body-local name is included too (checking it
 * at the call site is harmless).
 */
export function collectMethodFreeNames(methodNode: ts.Node): Set<string> {
  const names = new Set<string>();
  forEachMethodFreeReference(methodNode, (id) => names.add(id.text));
  return names;
}

/**
 * Visit every identifier REFERENCE in a function's parameter defaults and
 * body whose name is not one of its own parameters (property names, keys and
 * labels are not references). Body-local names are included — callers that
 * have a checker can tell them apart by declaration position.
 */
export function forEachMethodFreeReference(
  methodNode: ts.Node,
  cb: (id: ts.Identifier) => void
): void {
  const fn = asInlineableFunction(methodNode);
  if (!fn) return;
  const params = new Set<string>();
  for (const p of fn.parameters) if (ts.isIdentifier(p.name)) params.add(p.name.text);
  const hooks: WalkHooks = {
    ref: (id) => {
      if (!params.has(id.text)) cb(id);
    },
  };
  for (const p of fn.parameters) if (p.initializer) walkNode(p.initializer, TOP_LEVEL_STATE, hooks);
  if (fn.body) walkNode(fn.body, TOP_LEVEL_STATE, hooks);
}

/**
 * Every name a function binds inside itself: its parameters (destructured
 * ones included), and the variables, functions and catch bindings of its
 * body and nested functions. Syntactic and coarse, like
 * {@link collectMethodFreeNames}: a name bound anywhere inside counts. Used
 * where no checker symbol was recorded for a free name, to tell a body-local
 * name (travels with the body) from one the body needs from its own module
 * (does not).
 */
export function collectMethodLocalBindings(methodNode: ts.Node): Set<string> {
  const names = new Set<string>();
  const fn = asInlineableFunction(methodNode);
  if (!fn) return names;
  const hooks: WalkHooks = { binding: (name) => names.add(name) };
  walkFunction(fn, TOP_LEVEL_STATE, hooks);
  return names;
}

/**
 * Like {@link methodDependsOnReceiver}, but an `async` method that awaits is
 * accepted: its body can still move into an `async` function that returns
 * its result (inlineMethodAsStatements); the expression inliner keeps
 * declining it through methodDependsOnReceiver.
 */
export function methodDependsOnReceiverExceptAsync(methodNode: ts.Node): boolean {
  const fn = asInlineableFunction(methodNode);
  if (!fn) return true;
  if (fn.asteriskToken) return true;
  const isAsync = !!fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
  let depends = false;
  const hooks: WalkHooks = {
    receiver: () => (depends = true),
    suspend: () => {
      if (!isAsync) depends = true;
    },
  };
  for (const p of fn.parameters) walkNode(p, TOP_LEVEL_STATE, hooks);
  if (fn.body) walkNode(fn.body, TOP_LEVEL_STATE, hooks);
  return depends;
}

/**
 * Does this method body depend on its receiver/activation (`this`, `super`,
 * `arguments`, `new.target`, own `await`/`yield`), or is it async/a
 * generator? Such bodies change meaning when moved to a call site (tc#2).
 */
export function methodDependsOnReceiver(methodNode: ts.Node): boolean {
  const fn = asInlineableFunction(methodNode);
  if (!fn) return true;
  if (fn.asteriskToken) return true;
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return true;
  let depends = false;
  const hooks: WalkHooks = {
    receiver: () => (depends = true),
    suspend: () => (depends = true),
  };
  for (const p of fn.parameters) walkNode(p, TOP_LEVEL_STATE, hooks);
  if (fn.body) walkNode(fn.body, TOP_LEVEL_STATE, hooks);
  return depends;
}

/** Does this function use the `this` or `arguments` of where it is written? */
function usesReceiver(fn: ts.Node): boolean {
  let uses = false;
  walkNode(fn, TOP_LEVEL_STATE, { receiver: () => (uses = true) });
  return uses;
}

type ArgClass = "literal" | "pure" | "stable" | "effectful";

/** The value `expr` is, for deciding on it: no parentheses, nothing erased around it. */
const unwrapParens = skipErasures;

/** `expr` without its parentheses, for copying it (what was erased around it stays). */
function withoutParens(expr: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

/** A literal, a function or a name: evaluating it does nothing, unlike `o.v`, which may be a getter. */
function isPlainValue(arg: ts.Expression): boolean {
  const kind = classifyArgument(arg);
  return kind === "literal" || kind === "pure" || ts.isIdentifier(unwrapParens(arg));
}

function classifyArgument(arg: ts.Expression): ArgClass {
  const e = unwrapParens(arg);
  if (readAtCallTime.has(e)) return "effectful";
  if (
    ts.isNumericLiteral(e) ||
    ts.isStringLiteral(e) ||
    ts.isBigIntLiteral(e) ||
    ts.isNoSubstitutionTemplateLiteral(e) ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword ||
    e.kind === ts.SyntaxKind.NullKeyword
  ) {
    return "literal";
  }
  if (
    ts.isPrefixUnaryExpression(e) &&
    (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken) &&
    (ts.isNumericLiteral(e.operand) || ts.isBigIntLiteral(e.operand))
  ) {
    return "literal";
  }
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return "pure";
  if (isStableReference(e)) return "stable";
  return "effectful";
}

function isStableReference(e: ts.Expression): boolean {
  e = unwrapParens(e);
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (ts.isPropertyAccessExpression(e)) return isStableReference(e.expression);
  return false;
}

/**
 * May this argument be read lazily (from inside a nested function in the
 * inlined body) instead of once at call time? Only for literals and
 * identifiers bound to declarations that can never be reassigned.
 */
function isClosureStable(ctx: MacroContext, arg: ts.Expression, cls: ArgClass): boolean {
  if (cls === "literal" || cls === "pure") return true;
  const e = unwrapParens(arg);
  if (isConstantName(e)) return true;
  if (!ts.isIdentifier(e) || e.pos < 0) return false;
  const checker = (ctx as Partial<MacroContext>).typeChecker;
  if (!checker) return false;
  let symbol: ts.Symbol | undefined;
  try {
    symbol = checker.getSymbolAtLocation(e);
  } catch {
    return false;
  }
  const decls = symbol?.declarations;
  if (!decls || decls.length === 0) return false;
  return decls.every((d) => {
    if (d.getSourceFile().isDeclarationFile) return true;
    if (ts.isVariableDeclaration(d)) {
      return ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) !== 0;
    }
    return (
      ts.isFunctionDeclaration(d) ||
      ts.isClassDeclaration(d) ||
      ts.isEnumDeclaration(d) ||
      ts.isImportSpecifier(d) ||
      ts.isImportClause(d) ||
      ts.isNamespaceImport(d)
    );
  });
}

function collectIdentifierTexts(node: ts.Node, out: Set<string>): void {
  if (ts.isIdentifier(node)) out.add(node.text);
  ts.forEachChild(node, (c) => collectIdentifierTexts(c, out));
}

function needsParens(arg: ts.Expression): boolean {
  // Prints as what is inside it.
  while (ts.isPartiallyEmittedExpression(arg)) arg = arg.expression;
  return !(
    ts.isIdentifier(arg) ||
    ts.isPropertyAccessExpression(arg) ||
    ts.isElementAccessExpression(arg) ||
    ts.isCallExpression(arg) ||
    ts.isParenthesizedExpression(arg) ||
    ts.isArrayLiteralExpression(arg) ||
    ts.isTemplateExpression(arg) ||
    ts.isNoSubstitutionTemplateLiteral(arg) ||
    ts.isStringLiteral(arg) ||
    ts.isNumericLiteral(arg) ||
    ts.isBigIntLiteral(arg) ||
    arg.kind === ts.SyntaxKind.ThisKeyword ||
    arg.kind === ts.SyntaxKind.TrueKeyword ||
    arg.kind === ts.SyntaxKind.FalseKeyword ||
    arg.kind === ts.SyntaxKind.NullKeyword
  );
}

interface RefEvent {
  kind: "ref";
  param: number;
  nested: boolean;
  nonArrow: boolean;
  cond: boolean;
}
interface EffectEvent {
  kind: "effect";
}

/**
 * Can the body's `index`-th operation with an effect write to what an argument
 * reads? They are counted as {@link walkNode} gives them, nested functions
 * left out: the body that is inlined is a copy, and no step before
 * substitution adds an operation or takes one away.
 */
type WritesAt = (index: number) => boolean;

/**
 * Any operation can, except a call of a known instance's method that has none
 * that can (most instances are built from others), and spreading an array.
 * Read from the method's declaration, where the checker knows what each name
 * is.
 */
function writesOf(
  ctx: MacroContext,
  method: ts.Node,
  methodsOf: InlineOptions["methodsOf"]
): WritesAt {
  let known = methodWrites.get(ctx);
  if (!known) methodWrites.set(ctx, (known = new Map()));
  const answers = known;
  const canWrite = (operation: ts.Node): boolean => {
    if (ts.isSpreadElement(operation)) return !isArray(ctx, operation.expression);
    const callee = ts.isCallExpression(operation) && skipErasures(operation.expression);
    if (!callee || !ts.isPropertyAccessExpression(callee) || isSyntheticNode(callee)) return true;
    const receiver = skipErasures(callee.expression);
    const called = ts.isIdentifier(receiver)
      ? methodsOf?.(receiver)?.methods.get(callee.name.text)
      : undefined;
    const fn = called && (called.declaration ?? called.node);
    if (!fn) return true;
    let answer = answers.get(fn);
    if (answer === undefined) {
      // Until there is an answer: a method that can reach itself is not followed.
      answers.set(fn, true);
      answers.set(fn, (answer = operationsOf(fn, true)?.some(canWrite) ?? true));
    }
    return answer;
  };
  let operations: readonly ts.Node[] | undefined;
  const writes: boolean[] = [];
  return (index) => {
    operations ??= operationsOf(method, false) ?? [];
    return (writes[index] ??= index >= operations.length || canWrite(operations[index]));
  };
}

/** Follows a walk over the body: has something run by now that can write? */
class WriteTracker {
  written = false;
  private operations = 0;
  constructor(private readonly writesAt: WritesAt) {}

  readonly hooks: Pick<WalkHooks, "effect" | "either"> = {
    effect: (st) => {
      if (!st.nestedFn && this.writesAt(this.operations++)) this.written = true;
    },
    either: (first, second) => {
      const before = this.written;
      let after = before;
      for (const branch of [first, second]) {
        this.written = before;
        branch.walk();
        if (!branch.leaves) after ||= this.written;
      }
      this.written = after;
    },
  };
}

/** Spreading an array only reads it; another iterable can run code. */
function isArray(ctx: MacroContext, e: ts.Expression): boolean {
  const { typeChecker } = ctx as Partial<MacroContext>;
  if (!typeChecker || isSyntheticNode(e)) return false;
  const type = typeChecker.getTypeAtLocation(e);
  return typeChecker.isArrayType(type) || typeChecker.isTupleType(type);
}

/** Per context (one per file): can calling this instance method write? */
const methodWrites = new WeakMap<MacroContext, Map<ts.Node, boolean>>();

/** The operations with an effect that a call of `method` runs; undefined for a body not understood. */
function operationsOf(method: ts.Node, withParameters: boolean): ts.Node[] | undefined {
  const fn = asInlineableFunction(method);
  if (!fn?.body || fn.asteriskToken) return undefined;
  const found: ts.Node[] = [];
  let understood = true;
  const hooks: WalkHooks = {
    effect: (st, node) => {
      if (!st.nestedFn) found.push(node);
    },
    unsupported: () => (understood = false),
  };
  if (withParameters) for (const p of fn.parameters) walkNode(p, TOP_LEVEL_STATE, hooks);
  walkNode(fn.body, TOP_LEVEL_STATE, hooks);
  return understood ? found : undefined;
}

/**
 * The arguments that substitution would read too late: each can change, and
 * the body reads its parameter after an operation that can write to it.
 */
function argumentsReadLate(
  ctx: MacroContext,
  body: ts.Node,
  names: readonly string[],
  callArgs: readonly ts.Expression[],
  writesAt: WritesAt
): Set<number> {
  const late = new Set<number>();
  const changing = callArgs.map((a) => classifyArgument(a) === "stable" && canChange(ctx, a));
  if (!changing.includes(true)) return late;
  const tracker = new WriteTracker(writesAt);
  walkNode(body, TOP_LEVEL_STATE, {
    ...tracker.hooks,
    ref: (id) => {
      const i = names.indexOf(id.text);
      if (changing[i] && tracker.written) late.add(i);
    },
  });
  return late;
}

/**
 * Decide whether substituting `callArgs` for `fn`'s parameters preserves the
 * call's semantics (see the section comment). Returns the parameter names on
 * success, undefined to decline.
 */
function checkInlineSafety(
  ctx: MacroContext,
  fn: InlineableFunction,
  body: ts.Node,
  callArgs: readonly ts.Expression[],
  writesAt: WritesAt
): string[] | undefined {
  if (methodDependsOnReceiver(fn)) return undefined;

  const names: string[] = [];
  for (const p of fn.parameters) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) return undefined;
    names.push(p.name.text);
  }
  if (callArgs.length !== names.length) return undefined;
  if (callArgs.some((a) => ts.isSpreadElement(a))) return undefined;

  const paramIndex = new Map(names.map((n, i) => [n, i] as const));
  const events: Array<RefEvent | EffectEvent> = [];
  const bound = new Set<string>();
  let unsafe = false;
  let operations = 0;
  walkNode(body, TOP_LEVEL_STATE, {
    ref: (id, st, isWrite) => {
      const i = paramIndex.get(id.text);
      if (i === undefined) return;
      if (isWrite) unsafe = true;
      const { nestedFn: nested, nonArrow, cond } = st;
      events.push({ kind: "ref", param: i, nested, nonArrow, cond });
    },
    effect: (st, node) => {
      if (st.nestedFn) return;
      const index = operations++;
      if (ts.isSpreadElement(node) && !writesAt(index)) return;
      events.push({ kind: "effect" });
    },
    binding: (n) => bound.add(n),
    unsupported: () => (unsafe = true),
  });
  if (unsafe) return undefined;

  // A named function expression can refer to itself; that name is not bound
  // at the call site.
  if (ts.isFunctionExpression(fn) && fn.name) bound.add(fn.name.text);

  // Shadowing: a nested binding with a parameter's name.
  if (names.some((n) => bound.has(n))) return undefined;
  // Capture: a body binding with the name of an identifier used in an argument.
  const argIdents = new Set<string>();
  for (const a of callArgs) collectIdentifierTexts(a, argIdents);
  for (const n of argIdents) if (bound.has(n)) return undefined;
  if (argumentsReadLate(ctx, body, names, callArgs, writesAt).size > 0) return undefined;

  const classes = callArgs.map(classifyArgument);
  const refsOf = (i: number): number[] =>
    events.flatMap((e, idx) => (e.kind === "ref" && e.param === i ? [idx] : []));

  let lastEffectfulPos = -1;
  for (let i = 0; i < callArgs.length; i++) {
    const cls = classes[i];
    const refIdx = refsOf(i);
    const refs = refIdx.map((idx) => events[idx] as RefEvent);
    if (cls === "literal") continue;
    if (cls === "pure") {
      if (refs.length > 1) return undefined;
      if (refs.some((r) => r.nonArrow) && usesReceiver(callArgs[i])) return undefined;
      continue;
    }
    if (cls === "stable") {
      if (
        refs.some((r) => r.nested) &&
        (!isClosureStable(ctx, callArgs[i], cls) || canChange(ctx, callArgs[i]))
      ) {
        return undefined;
      }
      continue;
    }
    // effectful
    if (refs.length !== 1 || refs[0].nested || refs[0].cond) return undefined;
    const pos = refIdx[0];
    if (pos < lastEffectfulPos) return undefined; // effectful args out of order
    lastEffectfulPos = pos;
    for (let k = 0; k < pos; k++) if (events[k].kind === "effect") return undefined;
    for (let j = 0; j < callArgs.length; j++) {
      if (j === i || classes[j] !== "stable") continue;
      const other = refsOf(j);
      if (j < i && other.some((idx) => idx > pos)) return undefined;
      if (j > i && other.some((idx) => idx < pos)) return undefined;
    }
  }

  return names;
}

// ============================================================================
// Object-literal argument projection (scalar replacement)
// ============================================================================
//
// `a + b + c` on a product type rewrites to `V.add(V.add(a, b), c)`. The inner
// call inlines to an object literal, `{ x: a.x + b.x, y: a.y + b.y }`, which
// is not a "stable" argument, and the outer body reads it twice (`a.x`,
// `a.y`), so plain substitution would duplicate it and the inliner used to
// fall back to `((a, b) => ({ ... }))({ ... }, c)`: an IIFE per level, with
// every intermediate object allocated. Instead, when the outer body reads
// that parameter only as `p.name`, each read is replaced by the literal's
// `name` initializer, and the object is never built:
// `{ x: (a.x + b.x) + c.x, y: (a.y + b.y) + c.y }`.
//
// When that is safe:
// - the literal has only `name: init` / shorthand properties with plain
//   names (no spread, method, accessor, computed or duplicate name,
//   `__proto__`), and every initializer is free of effects (literals, reads,
//   operators; see isEffectFreeInitializer), so reading it later, at its
//   use, or not at all, or (when it is rereadable) more than once, is
//   indistinguishable from evaluating it once up front, unless something in
//   the body can change it before it is read there (it is then bound first,
//   like a stable argument);
// - every reference to the parameter in the body is `p.name` for a property
//   the literal has, not written, deleted, updated or called as a method
//   (`p.m()` would lose its receiver), and not inside a nested function
//   (read later, when the initializer's operands may have changed);
// - no other argument is effectful (a call evaluated before the body reads
//   the literal's operands could change them; e.g. `add({ x: a.x }, bump())`),
//   and no body binding has the name of an identifier in a projected
//   initializer (it would capture it).
// A property read more than once whose initializer is not rereadable
// (`a.d * b.d` in a rational's `add`) is evaluated once, not duplicated:
// into a `const` declared before the enclosing statement when the caller
// allows it (InlineOptions.hoistConst; then nothing is left to wrap), and
// otherwise into a new parameter, the remaining function being inlined by
// the ordinary rules, which apply it as an IIFE over those values if they
// must (no intermediate object either way). The parameters are
// renamed to fresh names first, so an initializer's identifiers can never be
// mistaken for a remaining parameter (`add({ x: b.x }, a)` with params
// `a, b`).

/**
 * The values that projection gave a parameter of their own only because the
 * body reads them too late, not because it reads them more than once.
 */
const boundBecauseLate = new WeakSet<ts.Expression>();

function isEffectFreeInitializer(e: ts.Expression): boolean {
  e = unwrapParens(e);
  const cls = classifyArgument(e);
  if (cls === "literal" || cls === "stable") return true;
  if (ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) {
    return isEffectFreeInitializer(e.expression);
  }
  if (ts.isTypeAssertionExpression(e)) return isEffectFreeInitializer(e.expression);
  if (ts.isPropertyAccessExpression(e)) {
    return !e.questionDotToken && isEffectFreeInitializer(e.expression);
  }
  if (ts.isElementAccessExpression(e)) {
    return (
      !e.questionDotToken &&
      isEffectFreeInitializer(e.expression) &&
      isEffectFreeInitializer(e.argumentExpression)
    );
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (isAssignmentOperatorKind(op) || op === ts.SyntaxKind.CommaToken) return false;
    return isEffectFreeInitializer(e.left) && isEffectFreeInitializer(e.right);
  }
  if (ts.isPrefixUnaryExpression(e)) {
    if (
      e.operator === ts.SyntaxKind.PlusPlusToken ||
      e.operator === ts.SyntaxKind.MinusMinusToken
    ) {
      return false;
    }
    return isEffectFreeInitializer(e.operand);
  }
  if (ts.isTypeOfExpression(e) || ts.isVoidExpression(e)) {
    return isEffectFreeInitializer(e.expression);
  }
  if (ts.isConditionalExpression(e)) {
    return (
      isEffectFreeInitializer(e.condition) &&
      isEffectFreeInitializer(e.whenTrue) &&
      isEffectFreeInitializer(e.whenFalse)
    );
  }
  if (ts.isTemplateExpression(e)) {
    return e.templateSpans.every((span) => isEffectFreeInitializer(span.expression));
  }
  return false;
}

/** Plain property name -> initializer, or undefined when the literal can't be projected. */
function projectableProperties(arg: ts.Expression): Map<string, ts.Expression> | undefined {
  const lit = unwrapParens(arg);
  if (!ts.isObjectLiteralExpression(lit)) return undefined;
  const props = new Map<string, ts.Expression>();
  for (const p of lit.properties) {
    let name: string;
    let init: ts.Expression;
    if (ts.isPropertyAssignment(p)) {
      if (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name) && !ts.isNumericLiteral(p.name)) {
        return undefined;
      }
      name = p.name.text;
      init = p.initializer;
    } else if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer) {
      name = p.name.text;
      init = p.name;
    } else {
      return undefined;
    }
    if (name === "__proto__" || props.has(name) || !isEffectFreeInitializer(init)) {
      return undefined;
    }
    props.set(name, init);
  }
  return props;
}

/** A read is rereadable when doing it twice costs nothing and gives the same value. */
function isRereadableInitializer(e: ts.Expression): boolean {
  const cls = classifyArgument(e);
  return cls === "literal" || cls === "stable";
}

// ============================================================================
// Parameter shapes direct substitution can't take (audit F5/F6/F8)
// ============================================================================

/**
 * The method rewritten with plain parameters only, and call-site arguments
 * that mean the same, so the ordinary rules can inline it instead of
 * applying it as an IIFE (audit/FABLE-AUDIT-2026-11.md F5, F6, F8):
 *
 * - a defaulted parameter with no argument gets its default, when the
 *   default is a literal (which means the same at the call site; anything
 *   else could name the instance module's bindings); a literal argument
 *   other than an omitted one is passed as is (`null` doesn't trigger a
 *   default, and a literal is never `undefined`);
 * - a rest parameter (last) gets an array literal of the remaining
 *   arguments;
 * - an object pattern `{ x, y: b }` over a stable argument (an identifier or
 *   property chain) becomes one parameter per binding, given `arg.x` /
 *   `arg.y`, in pattern order — reads that count as effectful arguments
 *   ({@link readAtCallTime}), so they are substituted only where that is
 *   exact and bound first otherwise;
 * - a TypeScript `this` parameter is dropped.
 *
 * Undefined when no parameter needs this, or one can't be rewritten (an
 * array or nested pattern, a pattern default or rest, a computed key, a
 * non-literal default, a non-literal argument for a defaulted parameter, a
 * missing argument without a default, extra or spread arguments): the
 * caller then applies the ordinary rules, i.e. the IIFE.
 */
function normalizeParameterShapes(
  ctx: MacroContext,
  fn: InlineableFunction,
  body: ts.ConciseBody,
  callArgs: readonly ts.Expression[]
): { fn: ts.ArrowFunction; args: ts.Expression[] } | undefined {
  // A TypeScript `this` parameter (`equals(this: void, a, b)`) takes no
  // argument; dropping it is what aligns the real ones (it never reaches the
  // emitted arrow, where `this` can't be a parameter).
  const params = fn.parameters.filter((p) => !isThisParameter(p));
  if (
    params.length === fn.parameters.length &&
    params.every((p) => ts.isIdentifier(p.name) && !p.initializer && !p.dotDotDotToken)
  ) {
    return undefined;
  }
  if (callArgs.some((a) => ts.isSpreadElement(a))) return undefined;
  const f = ctx.factory;
  const newParams: ts.ParameterDeclaration[] = [];
  const newArgs: ts.Expression[] = [];
  const add = (name: string, arg: ts.Expression): void => {
    newParams.push(f.createParameterDeclaration(undefined, undefined, name));
    newArgs.push(arg);
  };
  let consumed = 0;
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    const arg = callArgs[i] as ts.Expression | undefined;
    if (p.dotDotDotToken) {
      if (!ts.isIdentifier(p.name) || p.initializer || i !== params.length - 1) return undefined;
      add(p.name.text, f.createArrayLiteralExpression(callArgs.slice(i)));
      consumed = callArgs.length;
      break;
    }
    consumed = Math.min(i + 1, callArgs.length);
    if (ts.isIdentifier(p.name)) {
      if (!p.initializer) {
        if (!arg) return undefined;
        add(p.name.text, arg);
      } else if (!arg) {
        if (classifyArgument(p.initializer) !== "literal") return undefined;
        add(p.name.text, p.initializer);
      } else {
        if (classifyArgument(arg) !== "literal") return undefined;
        add(p.name.text, arg);
      }
      continue;
    }
    if (!ts.isObjectBindingPattern(p.name) || p.initializer || !arg) return undefined;
    if (classifyArgument(arg) !== "stable" || p.name.elements.length === 0) return undefined;
    for (const el of p.name.elements) {
      if (el.dotDotDotToken || el.initializer || !ts.isIdentifier(el.name)) return undefined;
      const key = el.propertyName ?? el.name;
      let read: ts.Expression;
      if (ts.isIdentifier(key)) {
        read = f.createPropertyAccessExpression(arg, key.text);
      } else if (ts.isStringLiteral(key) || ts.isNumericLiteral(key)) {
        read = f.createElementAccessExpression(arg, cloneNodeDeep(key));
      } else {
        return undefined;
      }
      // Destructuring reads every property once, at the call, before the
      // body runs: the read is classified like an effectful argument, which
      // the rules below substitute only where that is exact (used once, in
      // order, before anything with an effect) and otherwise bind first.
      readAtCallTime.add(read);
      add(el.name.text, read);
    }
  }
  if (consumed !== callArgs.length) return undefined;
  // The body is not copied here: every path the recursive inlineFromNode
  // takes copies it before changing anything.
  const arrow = f.createArrowFunction(
    undefined,
    undefined,
    newParams,
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    body
  );
  return { fn: arrow, args: newArgs };
}

/**
 * Property reads {@link normalizeParameterShapes} made from a destructured
 * parameter: {@link classifyArgument} treats them as effectful, since moving
 * one past the body's effects, repeating it or dropping it would differ from
 * destructuring at the call. Keyed by the fresh nodes themselves, which live
 * only for one inlining attempt.
 */
const readAtCallTime = new WeakSet<ts.Node>();

function isThisParameter(p: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(p.name) && p.name.escapedText === "this";
}

function projectObjectLiteralArguments(
  ctx: MacroContext,
  fn: InlineableFunction,
  body: ts.Node,
  callArgs: readonly ts.Expression[],
  options: InlineOptions | undefined,
  writesAt: WritesAt
): { fn: ts.ArrowFunction; args: ts.Expression[] } | undefined {
  if (typeof (ctx as Partial<MacroContext>).generateUniqueName !== "function") return undefined;
  const names: string[] = [];
  for (const p of fn.parameters) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken) return undefined;
    names.push(p.name.text);
  }
  if (callArgs.length !== names.length || callArgs.some((a) => ts.isSpreadElement(a))) {
    return undefined;
  }
  const literalProps = callArgs.map(projectableProperties);
  if (literalProps.every((p) => p === undefined)) return undefined;

  // Where each identifier sits: projectable only as `p.name` in a read position.
  type Use = { prop: string } | "other";
  const useOf = new Map<ts.Identifier, Use>();
  const mark = (n: ts.Node, target: boolean): void => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && !n.questionDotToken) {
      useOf.set(n.expression, target ? "other" : { prop: n.name.text });
      return;
    }
    if (ts.isBinaryExpression(n) && isAssignmentOperatorKind(n.operatorToken.kind)) {
      mark(n.left, true);
      mark(n.right, false);
      return;
    }
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      mark(n.operand, true);
      return;
    }
    if (ts.isDeleteExpression(n)) {
      mark(n.expression, true);
      return;
    }
    if (
      (ts.isForInStatement(n) || ts.isForOfStatement(n)) &&
      !ts.isVariableDeclarationList(n.initializer)
    ) {
      mark(n.initializer, true);
      mark(n.expression, false);
      mark(n.statement, false);
      return;
    }
    if (
      (ts.isCallExpression(n) || ts.isTaggedTemplateExpression(n)) &&
      ts.isPropertyAccessExpression(ts.isCallExpression(n) ? n.expression : n.tag)
    ) {
      // `p.m()`: the receiver is the object itself.
      const callee = (ts.isCallExpression(n) ? n.expression : n.tag) as ts.PropertyAccessExpression;
      if (ts.isIdentifier(callee.expression)) useOf.set(callee.expression, "other");
      else mark(callee, target);
      if (ts.isCallExpression(n)) for (const a of n.arguments) mark(a, false);
      else mark(n.template, false);
      return;
    }
    ts.forEachChild(n, (c) => mark(c, target));
  };
  mark(body, false);

  // Per parameter: projectable, and how often each property is read.
  const reads = callArgs.map(() => new Map<string, number>());
  const projectable = literalProps.map((p) => p !== undefined);
  const paramIndex = new Map(names.map((n, i) => [n, i] as const));
  const bound = new Set<string>();
  // The initializers that would be read too late (see argumentsReadLate).
  const late = new Set<ts.Expression>();
  const tracker = new WriteTracker(writesAt);
  let unsafe = false;
  walkNode(body, TOP_LEVEL_STATE, {
    ...tracker.hooks,
    ref: (id, st) => {
      const i = paramIndex.get(id.text);
      if (i === undefined || !projectable[i]) return;
      const use = useOf.get(id);
      if (st.nestedFn || use === undefined || use === "other" || !literalProps[i]!.has(use.prop)) {
        projectable[i] = false;
        return;
      }
      reads[i].set(use.prop, (reads[i].get(use.prop) ?? 0) + 1);
      const init = literalProps[i]!.get(use.prop)!;
      if (tracker.written && canChange(ctx, init)) late.add(init);
    },
    binding: (n) => bound.add(n),
    unsupported: () => (unsafe = true),
  });
  if (unsafe || !projectable.some(Boolean)) return undefined;
  if (ts.isFunctionExpression(fn) && fn.name) bound.add(fn.name.text);
  if (names.some((n) => bound.has(n))) return undefined;
  // An effectful sibling argument would run before the body reads the
  // literal's operands; a body binding would capture them.
  for (let i = 0; i < callArgs.length; i++) {
    if (!projectable[i] && classifyArgument(callArgs[i]) === "effectful") return undefined;
  }
  const projectedIdents = new Set<string>();
  for (let i = 0; i < callArgs.length; i++) {
    if (projectable[i]) collectIdentifierTexts(callArgs[i], projectedIdents);
  }
  for (const n of projectedIdents) if (bound.has(n)) return undefined;

  const f = ctx.factory;
  // 1. Rename every parameter to a fresh name (substituteParamRefs handles
  //    shorthand properties and reference positions).
  const fresh = names.map((n) => ctx.generateUniqueName(n));
  const renamed = substituteParamRefs(ctx, stripCommentsDeep(cloneNodeDeep(body)), names, fresh);

  // 2. Replace `fresh_i.name` with the initializer, or with a new parameter
  //    holding it when it is read too late, or more than once and isn't
  //    rereadable.
  const freshIndex = new Map(fresh.map((id, i) => [id.text, i] as const));
  const temps: { name: ts.Identifier; init: ts.Expression }[] = [];
  const tempOf = new Map<string, ts.Identifier>();
  const canCopy = (i: number, prop: string): boolean =>
    (reads[i].get(prop) ?? 0) <= 1 || isRereadableInitializer(literalProps[i]!.get(prop)!);
  const replacementFor = (i: number, prop: string): ts.Expression => {
    const init = literalProps[i]!.get(prop)!;
    if (!late.has(init) && canCopy(i, prop)) {
      const copy = cloneNodeDeep(withoutParens(init));
      return needsParens(copy) ? f.createParenthesizedExpression(copy) : copy;
    }
    const key = `${i}:${prop}`;
    let temp = tempOf.get(key);
    if (!temp) {
      temp = ctx.generateUniqueName(`${names[i]}_${prop}`);
      tempOf.set(key, temp);
      const value = cloneNodeDeep(withoutParens(init));
      if (options?.hoistConst) options.hoistConst(temp, value);
      else {
        temps.push({ name: temp, init: value });
        if (canCopy(i, prop)) boundBecauseLate.add(value);
      }
    }
    return f.createIdentifier(temp.text);
  };
  const project = (n: ts.Node): ts.Node => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      const i = freshIndex.get(n.expression.text);
      if (i !== undefined && projectable[i]) return replacementFor(i, n.name.text);
    }
    return ts.visitEachChild(n, project, ctx.transformContext);
  };
  const projectedBody = ts.visitNode(renamed, project) as ts.Node;

  const params: ts.ParameterDeclaration[] = [];
  const args: ts.Expression[] = [];
  for (let i = 0; i < names.length; i++) {
    if (projectable[i]) continue;
    params.push(f.createParameterDeclaration(undefined, undefined, fresh[i]));
    args.push(callArgs[i]);
  }
  for (const t of temps) {
    params.push(f.createParameterDeclaration(undefined, undefined, t.name));
    args.push(t.init);
  }
  const arrow = f.createArrowFunction(
    undefined,
    undefined,
    params,
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    ts.isBlock(projectedBody) || !ts.isObjectLiteralExpression(projectedBody)
      ? (projectedBody as ts.ConciseBody)
      : f.createParenthesizedExpression(projectedBody as ts.Expression)
  );
  return { fn: arrow, args };
}

/**
 * Replace parameter references with their arguments. Mirrors `walkNode`'s
 * notion of reference positions; parameters can't be shadowed here
 * (`checkInlineSafety` rejected that), so every matching reference is the
 * parameter.
 */
function substituteParamRefs(
  ctx: MacroContext,
  node: ts.Node,
  names: readonly string[],
  callArgs: readonly ts.Expression[]
): ts.Node {
  const f = ctx.factory;
  const index = new Map(names.map((n, i) => [n, i] as const));
  const replacement = (i: number): ts.Expression => {
    const arg = callArgs[i];
    // Always a fresh synthetic copy: never strip positions off the caller's
    // real nodes in place (a callee body is re-specialized at every call site
    // and must stay checker-resolvable), and never share one node between
    // two positions.
    const node = cloneNodeDeep(arg);
    // cloneNodeDeep severs the copy's `original` link (a callee body may come
    // from another file). An ARGUMENT that is, or copies, a node of the file
    // being transformed keeps that link, so the copy still says which source
    // expression it is (power-assert draws an operand's value at its column).
    const source = ts.getOriginalNode(arg);
    if (!isSyntheticNode(source) && source.getSourceFile?.() === ctx.sourceFile) {
      ts.setOriginalNode(node, source);
    }
    return needsParens(node) ? f.createParenthesizedExpression(node) : node;
  };

  // `body()` where `body` is bound to `() => <expr>` and read nowhere else
  // becomes `(<expr>)`: calling a parameterless, non-async arrow evaluates
  // its expression right there, with the same lexical `this` and
  // `arguments`, so this is the call itself without the closure.
  let refCounts: Map<string, number> | undefined;
  const thunkBody = (i: number): ts.Expression | undefined => {
    const arg = unwrapParens(callArgs[i]);
    if (
      !ts.isArrowFunction(arg) ||
      arg.parameters.length > 0 ||
      arg.typeParameters ||
      arg.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      ts.isBlock(arg.body)
    ) {
      return undefined;
    }
    // The arrow's `this`/`arguments` are the caller's: moved into a nested
    // `function` of the body they would be that function's.
    let lexical = false;
    walkNode(arg.body, TOP_LEVEL_STATE, { receiver: () => (lexical = true) });
    if (lexical) return undefined;
    if (!refCounts) {
      refCounts = new Map();
      const counts = refCounts;
      walkNode(node, TOP_LEVEL_STATE, {
        ref: (id) => counts.set(id.text, (counts.get(id.text) ?? 0) + 1),
      });
    }
    if (refCounts.get(names[i]) !== 1) return undefined;
    const expr = cloneNodeDeep(arg.body);
    return needsParens(expr) ? f.createParenthesizedExpression(expr) : expr;
  };

  // A `body()` whose value is itself called (`body()()`, a tag, `new`) or
  // deleted keeps its call: reduced to `o.m`, the outer call would bind
  // `this` to `o`, and `delete o.m` would delete it.
  const keepCall = new Set<ts.Node>();
  const visit = (n: ts.Node): ts.Node => {
    if (isTypeSyntax(n) || ts.isQualifiedName(n)) return n;
    if (ts.isIdentifier(n)) {
      const i = index.get(n.text);
      return i === undefined ? n : replacement(i);
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) keepCall.add(unwrapParens(n.expression));
    if (ts.isTaggedTemplateExpression(n)) keepCall.add(unwrapParens(n.tag));
    if (ts.isDeleteExpression(n)) keepCall.add(unwrapParens(n.expression));
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      !n.questionDotToken &&
      n.arguments.length === 0 &&
      !keepCall.has(n)
    ) {
      const i = index.get(n.expression.text);
      const reduced = i === undefined ? undefined : thunkBody(i);
      if (reduced) return reduced;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const expr = visit(n.expression) as ts.Expression;
      return ts.isPropertyAccessChain(n)
        ? f.updatePropertyAccessChain(n, expr, n.questionDotToken, n.name)
        : f.updatePropertyAccessExpression(n, expr, n.name);
    }
    if (ts.isPropertyAssignment(n)) {
      const name = ts.isComputedPropertyName(n.name) ? (visit(n.name) as ts.PropertyName) : n.name;
      return f.updatePropertyAssignment(n, name, visit(n.initializer) as ts.Expression);
    }
    if (ts.isShorthandPropertyAssignment(n)) {
      const i = index.get(n.name.text);
      if (i === undefined) return ts.visitEachChild(n, visit, ctx.transformContext);
      return f.createPropertyAssignment(f.createIdentifier(n.name.text), replacement(i));
    }
    if (ts.isMethodDeclaration(n)) {
      return f.updateMethodDeclaration(
        n,
        n.modifiers,
        n.asteriskToken,
        ts.isComputedPropertyName(n.name) ? (visit(n.name) as ts.PropertyName) : n.name,
        n.questionToken,
        n.typeParameters,
        ts.visitNodes(n.parameters, visit) as ts.NodeArray<ts.ParameterDeclaration>,
        n.type,
        n.body ? (visit(n.body) as ts.Block) : undefined
      );
    }
    if (ts.isGetAccessor(n)) {
      return f.updateGetAccessorDeclaration(
        n,
        n.modifiers,
        ts.isComputedPropertyName(n.name) ? (visit(n.name) as ts.PropertyName) : n.name,
        ts.visitNodes(n.parameters, visit) as ts.NodeArray<ts.ParameterDeclaration>,
        n.type,
        n.body ? (visit(n.body) as ts.Block) : undefined
      );
    }
    if (ts.isSetAccessor(n)) {
      return f.updateSetAccessorDeclaration(
        n,
        n.modifiers,
        ts.isComputedPropertyName(n.name) ? (visit(n.name) as ts.PropertyName) : n.name,
        ts.visitNodes(n.parameters, visit) as ts.NodeArray<ts.ParameterDeclaration>,
        n.body ? (visit(n.body) as ts.Block) : undefined
      );
    }
    if (ts.isBindingElement(n)) {
      const propertyName =
        n.propertyName && ts.isComputedPropertyName(n.propertyName)
          ? (visit(n.propertyName) as ts.PropertyName)
          : n.propertyName;
      return f.updateBindingElement(
        n,
        n.dotDotDotToken,
        propertyName,
        visit(n.name) as ts.BindingName,
        n.initializer ? (visit(n.initializer) as ts.Expression) : undefined
      );
    }
    if (ts.isLabeledStatement(n)) {
      return f.updateLabeledStatement(n, n.label, visit(n.statement) as ts.Statement);
    }
    if (ts.isBreakStatement(n) || ts.isContinueStatement(n)) return n;
    if (ts.isJsxAttribute(n)) {
      return f.updateJsxAttribute(
        n,
        n.name,
        n.initializer ? (visit(n.initializer) as ts.JsxAttributeValue) : undefined
      );
    }
    return ts.visitEachChild(n, visit, ctx.transformContext);
  };

  return visit(node);
}

/**
 * Inline a dictionary method call with its concrete implementation.
 *
 * For a method like `(fa, f) => fa.map(f)` called with args `[myArr, myFn]`,
 * produces `myArr.map(myFn)`. Falls back to an IIFE when direct substitution
 * could change evaluation, and returns undefined — keep the ordinary call —
 * when the body depends on its receiver (see "Safe method inlining").
 */
export function inlineMethod(
  ctx: MacroContext,
  method: DictMethod,
  callArgs: ts.Expression[],
  options?: InlineOptions
): ts.Expression | undefined {
  if (!method.node) return undefined;
  if (readsOpaqueMember(ctx, method.declaration ?? method.node)) return undefined;
  const writesAt = writesOf(ctx, method.declaration ?? method.node, options?.methodsOf);
  return inlineFromNode(ctx, method.node, callArgs, options, writesAt);
}

/** Per program: the method bodies {@link readsOpaqueMember} has looked at. */
const opaqueMemberReads = new WeakMap<ts.Program, WeakMap<ts.Node, boolean>>();

/**
 * Does a method or function body read an accessor or call a method of an `@opaque`/`@adt`
 * type (`(a) => Box(a.value * 2)`)? Those don't exist on the erased value;
 * the transformer erases the read where the method is declared, by the type
 * its receiver has there. A copy at a call site has the argument as its
 * receiver and no position to ask the checker about, so it stayed
 * (`21..value`). Such a method is called instead.
 *
 * The receiver's type is matched by its declaration (core's type-rewrite
 * index), not by name.
 */
export function readsOpaqueMember(ctx: MacroContext, method: ts.Node): boolean {
  if (isSyntheticNode(method) || !method.parent || !ctx.program) return false;
  const rewrites = getProgramTypeRewrites(ctx.program);
  if (rewrites.length === 0) return false;
  let cache = opaqueMemberReads.get(ctx.program);
  if (!cache) opaqueMemberReads.set(ctx.program, (cache = new WeakMap()));
  const cached = cache.get(method);
  if (cached !== undefined) return cached;

  const isMember = (receiver: ts.Type, name: string): boolean =>
    getTypeRewritesWithin(ctx.program, receiver).some(
      (e) => e.accessors?.has(name) || e.methods?.has(name)
    );
  const isCandidate = (name: string): boolean =>
    rewrites.some((e) => e.accessors?.has(name) || e.methods?.has(name));
  const visit = (n: ts.Node): boolean => {
    if (ts.isPropertyAccessExpression(n) && !isSyntheticNode(n) && n.expression.parent) {
      const name = n.name.text;
      if (isCandidate(name) && isMember(ctx.typeChecker.getTypeAtLocation(n.expression), name)) {
        return true;
      }
    }
    return ts.forEachChild(n, (c) => visit(c) || undefined) ?? false;
  };
  let reads: boolean;
  try {
    reads = visit(method);
  } catch (error) {
    // Not inlining is always correct; say why (CLAUDE.md).
    ctx.reportWarning(
      method,
      `typesugar did not inline this method: its use of @opaque values could not be checked (${error}).`
    );
    reads = true;
  }
  cache.set(method, reads);
  return reads;
}

/**
 * Inline `return D.m(args)` as the statements of `m`'s block body, for a
 * body the expression inliner can't take (a `try`/`finally`, a loop, several
 * statements before the return). Every `return` in the body is then a return
 * of the enclosing function, which is what `return D.m(args)` did with `m`'s
 * result; a body that can finish without returning gets a trailing
 * `return;`, which is the `undefined` the call would have returned.
 *
 * This is how around-advice written as a typeclass instance becomes zero
 * cost: `T.around("get", () => repo.get(id))` with `around: (op, body) => {
 * const t0 = now(); try { return body(); } finally { log(op, now() - t0); } }`
 * inlines to the `try`/`finally` with `repo.get(id)` in place of `body()`.
 *
 * Arguments are evaluated once, in order, before the body, as the call
 * evaluated them: a literal is substituted; a function argument is
 * substituted only where every use of its parameter is one plain call (`p()`,
 * at most one in the body), so neither its identity nor its name can be
 * observed (a parameterless arrow called that way is beta-reduced, see
 * substituteParamRefs); anything else goes into a fresh `const`, or nowhere
 * when the body never reads it and it has no effect. Every name the body
 * declares gets a fresh name, so it can't capture a name the arguments use.
 * `enclosing.bindings` are the names bound in the function the statements
 * land in: a body free name among them would be captured, so that declines.
 *
 * An `async` method's body goes into `return (async () => { ... })();` after
 * the argument `const`s: exactly the call (synchronous argument errors,
 * rejection for everything after, the same promise timing, and the caller's
 * own `try` never sees the body's throws), minus the dictionary lookup, with
 * the body's arguments substituted.
 *
 * Declines (undefined, keep the dictionary call) for a body that uses its
 * receiver or `arguments`, a generator, labels, destructuring, classes,
 * default/rest/destructured parameters, a parameter that is assigned or
 * redeclared inside the body, a function argument used other than by one
 * plain call, a local named like a global (`undefined`), locals in a method
 * with no recorded free-name symbols, or an argument count that doesn't
 * match.
 */
export function inlineMethodAsStatements(
  ctx: MacroContext,
  method: DictMethod,
  callArgs: readonly ts.Expression[],
  enclosing: { bindings: ReadonlySet<string> }
): ts.Statement[] | undefined {
  if (method.node && readsOpaqueMember(ctx, method.declaration ?? method.node)) return undefined;
  const fn = method.node ? asInlineableFunction(method.node) : undefined;
  if (!fn || !fn.body || !ts.isBlock(fn.body) || fn.asteriskToken) return undefined;
  if (typeof (ctx as Partial<MacroContext>).generateUniqueName !== "function") return undefined;
  const isAsync = !!fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);

  const names: string[] = [];
  for (const p of fn.parameters) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || isThisParameter(p)) {
      return undefined;
    }
    names.push(p.name.text);
  }
  if (callArgs.length !== names.length || callArgs.some((a) => ts.isSpreadElement(a))) {
    return undefined;
  }

  // Receiver, own `await` outside an async method, classes: none of these
  // survive the move. Count each parameter's references, and those that are
  // a plain call (`p()`, `p(x)`; not `p?.()`, not a tag, not `new p`).
  let unsafe = false;
  const paramSet = new Set(names);
  const refs = new Map<string, number>();
  walkNode(fn.body, TOP_LEVEL_STATE, {
    receiver: () => (unsafe = true),
    suspend: () => {
      if (!isAsync) unsafe = true;
    },
    unsupported: () => (unsafe = true),
    ref: (id, _st, isWrite) => {
      if (isWrite && paramSet.has(id.text)) unsafe = true;
      refs.set(id.text, (refs.get(id.text) ?? 0) + 1);
    },
  });
  if (unsafe) return undefined;
  const callRefs = new Map<string, number>();
  let structural = false;
  const scan = (n: ts.Node): void => {
    if (ts.isLabeledStatement(n) || ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) {
      structural = true;
      return;
    }
    // Patterns and loops that assign, which statements can't take over as they are.
    if (
      (ts.isForOfStatement(n) || ts.isForInStatement(n)) &&
      !ts.isVariableDeclarationList(n.initializer)
    ) {
      structural = true;
      return;
    }
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isArrayLiteralExpression(n.left) || ts.isObjectLiteralExpression(n.left))
    ) {
      structural = true;
      return;
    }
    if (
      ts.isCallExpression(n) &&
      !n.questionDotToken &&
      ts.isIdentifier(n.expression) &&
      paramSet.has(n.expression.text)
    ) {
      callRefs.set(n.expression.text, (callRefs.get(n.expression.text) ?? 0) + 1);
    }
    ts.forEachChild(n, scan);
  };
  scan(fn.body);
  if (structural) return undefined;

  const locals = collectMethodLocalBindings(fn);
  // A parameter the body redeclares (`catch (body)`, a nested `(op) => ...`)
  // would need scope-aware substitution.
  for (const n of names) {
    if (locals.has(n) && countDeclarations(fn, n) > 1) return undefined;
    locals.delete(n);
  }
  // Locals are renamed by text: every occurrence of the name, so the name
  // must not also be read from outside the body. The checker recorded the
  // body's real free names where the method is defined; without that record,
  // or for a global with no declaration the record could hold (`undefined`),
  // a local's name can't be told apart from a free one.
  if (locals.size > 0 && !method.freeSymbols) return undefined;
  for (const local of locals) {
    if (method.freeSymbols?.has(local) || UNDECLARED_GLOBALS.has(local)) return undefined;
  }
  for (const name of collectMethodFreeNames(fn)) {
    // A free name the enclosing function binds would be captured once the
    // statements land in it.
    if (!locals.has(name) && enclosing.bindings.has(name)) return undefined;
  }

  const f = ctx.factory;
  const consts: ts.Statement[] = [];
  const subNames: string[] = [];
  const subArgs: ts.Expression[] = [];
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const arg = callArgs[i];
    const e = unwrapParens(arg);
    const uses = refs.get(name) ?? 0;
    subNames.push(name);
    if (classifyArgument(arg) === "literal") {
      subArgs.push(arg);
      continue;
    }
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
      // Only ever called, at most once: substituting the function there is
      // the call. Anything else (stored, compared, `.name`, called twice)
      // would observe a copy or a `const`'s name.
      if (uses > 1 || (uses === 1 && callRefs.get(name) !== 1)) return undefined;
      // An arrow's `this`/`arguments` are the caller's; substituted into a
      // nested `function` of the body they would be that function's.
      let lexical = false;
      if (ts.isArrowFunction(e)) {
        walkNode(e.body, TOP_LEVEL_STATE, { receiver: () => (lexical = true) });
      }
      if (lexical) return undefined;
      subArgs.push(arg);
      continue;
    }
    // A parameter the body never reads, given a value with no effect
    // (`[id]` for an advice's unused `args`): nothing to evaluate.
    if (uses === 0 && isEffectFreeArgument(e)) {
      subArgs.push(f.createIdentifier("undefined"));
      continue;
    }
    const fresh = ctx.generateUniqueName(name);
    consts.push(
      f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [f.createVariableDeclaration(fresh, undefined, undefined, cloneNodeDeep(e))],
          ts.NodeFlags.Const
        )
      )
    );
    subArgs.push(f.createIdentifier(fresh.text));
  }
  for (const local of locals) {
    subNames.push(local);
    subArgs.push(f.createIdentifier(ctx.generateUniqueName(local).text));
  }

  const body = substituteParamRefs(
    ctx,
    stripCommentsDeep(cloneNodeDeep(fn.body)),
    subNames,
    subArgs
  ) as ts.Block;
  // `return (expr);` from a substituted thunk: a return needs no parentheses.
  const unparen = (n: ts.Node): ts.Node =>
    ts.isReturnStatement(n) && n.expression && ts.isParenthesizedExpression(n.expression)
      ? f.updateReturnStatement(n, n.expression.expression)
      : ts.visitEachChild(n, unparen, ctx.transformContext);
  const bodyStatements = body.statements.map((st) => unparen(st) as ts.Statement);
  if (canCompleteNormally(body.statements)) bodyStatements.push(f.createReturnStatement());
  if (!isAsync) return [...consts, ...bodyStatements];
  const asyncArrow = f.createArrowFunction(
    [f.createModifier(ts.SyntaxKind.AsyncKeyword)],
    undefined,
    [],
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    f.createBlock(bodyStatements, true)
  );
  return [
    ...consts,
    f.createReturnStatement(
      f.createCallExpression(f.createParenthesizedExpression(asyncArrow), undefined, [])
    ),
  ];
}

/** Globals with no declaration the checker could record as a free symbol. */
const UNDECLARED_GLOBALS = new Set(["undefined", "NaN", "Infinity", "globalThis", "arguments"]);

/** How many times `fn` binds `name` (its parameters included). */
function countDeclarations(fn: InlineableFunction, name: string): number {
  let n = 0;
  walkFunction(fn, TOP_LEVEL_STATE, {
    binding: (b) => {
      if (b === name) n++;
    },
  });
  return n;
}

/** An effect-free value, or an array literal of them (no spreads). */
function isEffectFreeArgument(e: ts.Expression): boolean {
  e = unwrapParens(e);
  if (ts.isArrayLiteralExpression(e)) {
    return e.elements.every((el) => !ts.isSpreadElement(el) && isEffectFreeArgument(el));
  }
  return isEffectFreeInitializer(e);
}

/**
 * Can control reach the end of this statement list? Conservative: true
 * unless it ends in a `return`/`throw`, a block that can't complete, an `if`
 * whose branches both can't, a `try` whose `try` and `catch` can't (or
 * whose `finally` can't), or an endless loop without a `break`.
 */
function canCompleteNormally(statements: readonly ts.Statement[]): boolean {
  const last = statements[statements.length - 1];
  if (!last) return true;
  if (ts.isReturnStatement(last) || ts.isThrowStatement(last)) return false;
  if (ts.isBlock(last)) return canCompleteNormally(last.statements);
  if (ts.isIfStatement(last)) {
    return (
      !last.elseStatement ||
      canCompleteNormally([last.thenStatement]) ||
      canCompleteNormally([last.elseStatement])
    );
  }
  if (ts.isTryStatement(last)) {
    if (last.finallyBlock && !canCompleteNormally(last.finallyBlock.statements)) return false;
    return (
      canCompleteNormally(last.tryBlock.statements) ||
      (!!last.catchClause && canCompleteNormally(last.catchClause.block.statements))
    );
  }
  const isEndless =
    (ts.isForStatement(last) && !last.condition) ||
    (ts.isWhileStatement(last) && last.expression.kind === ts.SyntaxKind.TrueKeyword);
  return !isEndless || hasBreakOut(last.statement);
}

/** Has the body of a loop a `break` that may end the loop, and not only a `switch` or loop in it? */
function hasBreakOut(node: ts.Node, isNested = false): boolean {
  if (ts.isBreakStatement(node)) return !isNested || !!node.label;
  if (ts.isExpression(node) || ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  const nested =
    isNested || ts.isSwitchStatement(node) || ts.isIterationStatement(node, /*labels*/ false);
  return !!ts.forEachChild(node, (child) => hasBreakOut(child, nested));
}

/** How {@link inlineMethod} may bind a value it must not compute twice. */
export interface InlineOptions {
  /**
   * The methods of the instance that a name in the source refers to. Whether
   * a call of one can write to an argument is read from its body; without
   * this, any call is taken to.
   */
  methodsOf?: (name: ts.Identifier) => DictMethodMap | undefined;
  /**
   * Declare `const <name> = <init>;` just before the statement the call is
   * in, which the caller has checked evaluates the call unconditionally,
   * once, and with nothing that has an effect evaluated before it in that
   * statement (see the transformer's statement temporaries). Absent: such a
   * value becomes a parameter of an IIFE.
   */
  hoistConst?: (name: ts.Identifier, init: ts.Expression) => void;
  /**
   * `hoistConst` may also take an argument with an effect (`mk()` in
   * `mk() + mk()`): the caller has checked that nothing at all in the
   * statement is evaluated before the call, not even a read of mutable state
   * (a `let`, a property). Without it, only effect-free values (a projected
   * literal's reread property, an argument read too late) are hoisted, and an
   * effectful argument the body can't take directly makes the call an IIFE,
   * which evaluates it in place, after whatever the statement read first.
   */
  hoistEffects?: boolean;
}

/**
 * Inline a method from its AST node representation.
 */
function inlineFromNode(
  ctx: MacroContext,
  methodNode: ts.Expression | ts.Node,
  callArgs: ts.Expression[],
  options: InlineOptions | undefined,
  writesAt: WritesAt
): ts.Expression | undefined {
  const fn = asInlineableFunction(methodNode);
  const body = fn?.body;
  if (!fn || !body) return undefined;
  const taken = argumentsTaken(ctx, fn, callArgs);
  if (!taken) return undefined;
  callArgs = taken;

  // Receiver/activation-dependent bodies can't move to the call site in any
  // form. An `async` one that only awaits is applied in place as an async
  // arrow, which is the call itself (same promise, same timing), minus the
  // dictionary lookup.
  if (methodDependsOnReceiver(fn)) {
    const asyncOnly =
      fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) &&
      !methodDependsOnReceiverExceptAsync(fn);
    return asyncOnly ? applyAsIIFE(ctx, fn, callArgs) : undefined;
  }

  // Below, arguments move into the body. One that throws after a `using` would close what that
  // holds, although the call never ran.
  if (hasUsing(body)) return undefined;

  // Default / rest / destructured parameters: rewritten to plain ones with
  // equivalent arguments when that is exact, then inlined by the rules below.
  const normalized = normalizeParameterShapes(ctx, fn, body, callArgs);
  if (normalized) return inlineFromNode(ctx, normalized.fn, normalized.args, options, writesAt);
  // A `this` parameter normalization couldn't drop would misalign every rule
  // below, which map parameters to arguments by index; the IIFE drops it and
  // evaluates every argument.
  if (fn.parameters.some(isThisParameter)) {
    return isInlineableShape(body) ? applyAsIIFE(ctx, fn, callArgs) : undefined;
  }

  // An object-literal argument read only as `p.name` (an operator chain:
  // `add(add(a, b), c)`, whose inner call inlined to `{ x: ..., y: ... }`):
  // read each property's initializer directly instead of building the object
  // and applying the method as an IIFE (see projectObjectLiteralArguments).
  const projected = projectObjectLiteralArguments(ctx, fn, body, callArgs, options, writesAt);
  if (projected) return inlineFromNode(ctx, projected.fn, projected.args, options, writesAt);

  let names = checkInlineSafety(ctx, fn, body, callArgs, writesAt);
  if (!names && options?.hoistConst) {
    // In statement position, the arguments direct substitution can't take
    // (`mk() + mk()`: each read twice) are evaluated, in order, into `const`s
    // before the statement instead of into an IIFE's parameters: every
    // effectful argument, every stable one to the left of the last of those
    // (read before it, as in the call), and every one the body reads too late.
    const hoisted = hoistArguments(
      ctx,
      fn,
      body,
      callArgs,
      options.hoistEffects ?? false,
      writesAt
    );
    if (hoisted) {
      for (const h of hoisted.consts) options.hoistConst(h.name, h.init);
      callArgs = hoisted.args;
      names = hoisted.names;
    }
  }
  // Direct substitution would change evaluation (duplicated/reordered/dropped
  // arguments, shadowing, missing/default/rest params …): apply the method
  // body as an IIFE instead — the arguments are evaluated exactly once, in
  // order, into the body's own parameter scope, which is exactly the call's
  // semantics without the dictionary lookup.
  if (!names) {
    if (!isInlineableShape(body)) return undefined;
    // Where the only reason is an argument read too late, just that one is
    // bound.
    const inTime = callArgs.map((a) =>
      boundBecauseLate.has(a) ? constantName(ctx.factory.createIdentifier("")) : a
    );
    return checkInlineSafety(ctx, fn, body, inTime, () => false)
      ? applyBinding(ctx, fn, body, callArgs, writesAt)
      : applyAsIIFE(ctx, fn, callArgs);
  }

  // Strip comments from the template body to prevent the printer from emitting
  // stray comments (e.g. JSDoc from the typeclass definition) into inlined code.
  // On a copy: an `@impl` registration (typeclass.ts) stores the instance's
  // real method node, and stripping it in place would corrupt the defining
  // file's AST for the next (watch) build — audit F20.
  const cleanBody = stripCommentsDeep(cloneNodeDeep(body));

  // For block bodies, handle inlining
  if (ts.isBlock(cleanBody)) {
    const substitutedBody = substituteParamRefs(ctx, cleanBody, names, callArgs);
    if (!ts.isBlock(substitutedBody)) {
      return undefined;
    }
    const substitutedBlock = substitutedBody;

    // Check if the block has a single return statement
    const statements = substitutedBlock.statements;
    const firstStmt = statements[0];
    if (statements.length === 1 && ts.isReturnStatement(firstStmt) && firstStmt.expression) {
      return firstStmt.expression;
    }

    // Check for simple single-return pattern (may have bindings before)
    const classification = classifyInlineFailureDetailed(substitutedBlock);

    if (classification.reason === null) {
      // Single return at end - extract it
      for (let i = statements.length - 1; i >= 0; i--) {
        const stmt = statements[i];
        if (ts.isReturnStatement(stmt) && stmt.expression) {
          // If there are bindings, wrap in IIFE
          if (i > 0) {
            return (
              createIIFE(ctx, [...statements.slice(0, i), stmt]) ??
              applyBinding(ctx, fn, body, callArgs, writesAt)
            );
          }
          return stmt.expression;
        }
      }
    }

    // Check if we can flatten early returns to a ternary expression
    if (classification.canFlatten) {
      const flattened = flattenReturnsToExpression(ctx, substitutedBlock);
      if (flattened) return flattened;
      // The body can be flattened, but not around these arguments.
      if (isExpressible(ctx, body)) return applyBinding(ctx, fn, body, callArgs, writesAt);
    }

    // Can't inline block body (loops, try, …) — keep the ordinary call.
    return undefined;
  }

  // Substitute parameters in the expression body
  return substituteParamRefs(ctx, cleanBody, names, callArgs) as ts.Expression;
}

/**
 * The arguments to apply `fn` to in place of the call. An instance's method may take fewer than
 * its typeclass gives it (`equals: () => true`), and TypeScript refuses a function applied to too
 * many. One it doesn't take, and that does nothing, is left out. Undefined where the call has to
 * stay: `m(x, next())`, whose `next()` must still run, and a spread that may hold more than `fn`
 * takes, or fewer than it asks for.
 */
function argumentsTaken(
  ctx: MacroContext,
  fn: InlineableFunction,
  callArgs: ts.Expression[]
): ts.Expression[] | undefined {
  const parameters = fn.parameters.filter((p) => !isThisParameter(p));
  const hasRest = parameters.some((p) => p.dotDotDotToken);
  const taken = parameters.length - (hasRest ? 1 : 0);
  let given = 0;
  let hasSpread = false;
  for (const argument of callArgs) {
    const isSpread = ts.isSpreadElement(argument);
    const length = isSpread ? tupleLength(ctx, argument.expression) : 1;
    // What a rest parameter takes may have any length.
    if (length === undefined) return hasRest && given >= taken ? callArgs : undefined;
    given += length;
    hasSpread ||= isSpread;
  }
  if (hasRest || given <= taken) return callArgs;
  if (hasSpread || !callArgs.slice(taken).every(isPlainValue)) return undefined;
  return callArgs.slice(0, taken);
}

/** How many elements `spread` has, if its type says so: 2 for a `[number, number]`. */
function tupleLength(ctx: MacroContext, spread: ts.Expression): number | undefined {
  const written = ts.getOriginalNode(spread) as ts.Expression;
  // Some callers' context is only enough to build nodes with.
  const { typeChecker: checker }: Partial<MacroContext> = ctx;
  if (!checker || isSyntheticNode(written)) return undefined;
  const type = checker.getTypeAtLocation(written);
  if (!checker.isTupleType(type)) return undefined;
  const { elementFlags } = (type as ts.TupleTypeReference).target;
  // `[number, number?]` and `[number, ...string[]]` have no one length.
  return elementFlags.every((f) => f === ts.ElementFlags.Required)
    ? elementFlags.length
    : undefined;
}

/**
 * The arguments with each one that must be evaluated up front replaced by a
 * fresh name, the `const`s that bind those names, and the parameter names
 * {@link checkInlineSafety} accepts for the new arguments; undefined when it
 * still declines (shadowing, a default or rest parameter, ...) or nothing
 * needs hoisting. Nothing is declared until the caller commits to it.
 */
function hoistArguments(
  ctx: MacroContext,
  fn: InlineableFunction,
  body: ts.Node,
  callArgs: readonly ts.Expression[],
  hoistEffects: boolean,
  writesAt: WritesAt
):
  | {
      args: ts.Expression[];
      consts: { name: ts.Identifier; init: ts.Expression }[];
      names: string[];
    }
  | undefined {
  if (typeof (ctx as Partial<MacroContext>).generateUniqueName !== "function") return undefined;
  if (callArgs.some((a) => ts.isSpreadElement(a))) return undefined;
  const classes = callArgs.map(classifyArgument);
  let last = -1;
  classes.forEach((c, i) => {
    if (c === "effectful") last = i;
  });
  if (last >= 0 && !hoistEffects) return undefined;
  const parameters = fn.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : ""));
  if (parameters.length !== callArgs.length) return undefined;
  const late = argumentsReadLate(ctx, body, parameters, callArgs, writesAt);
  if (last < 0 && late.size === 0) return undefined;
  const consts: { name: ts.Identifier; init: ts.Expression }[] = [];
  const args = callArgs.map((a, i) => {
    const c = classes[i];
    // A function argument stays (a `const` would give it a name).
    if (c === "literal" || c === "pure" || (c === "stable" && i > last && !late.has(i))) return a;
    const name = ctx.generateUniqueName(`arg${i}`);
    consts.push({ name, init: cloneNodeDeep(withoutParens(a)) });
    return constantName(ctx.factory.createIdentifier(name.text));
  });
  const names = checkInlineSafety(ctx, fn, body, args, writesAt);
  return names ? { args, consts, names } : undefined;
}

/**
 * The body applied to the arguments that must be evaluated before it:
 * `((arg0) => <body>)(a0)`. The others stay where the body uses them, so that
 * a function's parameters and a literal get their types from there.
 */
function applyBinding(
  ctx: MacroContext,
  fn: InlineableFunction,
  body: ts.Node,
  callArgs: readonly ts.Expression[],
  writesAt: WritesAt
): ts.Expression | undefined {
  const bound = isExpressible(ctx, body)
    ? hoistArguments(ctx, fn, body, callArgs, true, writesAt)
    : undefined;
  const f = ctx.factory;
  const applied =
    bound &&
    bound.consts.length < callArgs.length &&
    applySubstituted(
      ctx,
      bound.consts.map((c) => f.createParameterDeclaration(undefined, undefined, c.name)),
      substituteParamRefs(
        ctx,
        stripCommentsDeep(cloneNodeDeep(body)),
        bound.names,
        bound.args
      ) as ts.ConciseBody,
      bound.consts.map((c) => c.init)
    );
  return applied || applyAsIIFE(ctx, fn, callArgs);
}

/**
 * `((params) => body)(args)` for a body that arguments were substituted into.
 * Undefined when one of those has an `await` or `yield` of the function the
 * call is in: it can't be inside another function, only in `args`.
 */
function applySubstituted(
  ctx: MacroContext,
  params: ts.ParameterDeclaration[],
  body: ts.ConciseBody,
  args: readonly ts.Expression[]
): ts.Expression | undefined {
  let suspends = false;
  const hooks: WalkHooks = {
    suspend: () => (suspends = true),
    unsupported: (cls, st) => {
      for (const e of evaluatedAround(cls)) walkNode(e, st, hooks);
    },
  };
  walkNode(body, TOP_LEVEL_STATE, hooks);
  return suspends ? undefined : applyArrow(ctx, undefined, params, body, args);
}

/** The expressions of a class that belong to the function around it. */
function evaluatedAround(cls: ts.ClassLikeDeclaration): ts.Expression[] {
  const found: ts.Expression[] = (cls.heritageClauses ?? []).flatMap((c) =>
    c.types.map((t) => t.expression)
  );
  for (const n of [cls, ...cls.members]) {
    if (ts.canHaveDecorators(n))
      for (const d of ts.getDecorators(n) ?? []) found.push(d.expression);
    if (n.name && ts.isComputedPropertyName(n.name)) found.push(n.name.expression);
  }
  return found;
}

function applyArrow(
  ctx: MacroContext,
  modifiers: ts.Modifier[] | undefined,
  params: ts.ParameterDeclaration[],
  body: ts.ConciseBody,
  args: readonly ts.Expression[]
): ts.Expression {
  const f = ctx.factory;
  const arrow = f.createArrowFunction(
    modifiers,
    undefined,
    params,
    undefined,
    f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    ts.isObjectLiteralExpression(body) ? f.createParenthesizedExpression(body) : body
  );
  return f.createCallExpression(f.createParenthesizedExpression(arrow), undefined, args);
}

/** Expression body, or a block simple enough to inline/flatten (no loops, try, …). */
function isInlineableShape(body: ts.Node): boolean {
  if (!ts.isBlock(body)) return true;
  const c = classifyInlineFailureDetailed(body);
  return c.reason === null || c.canFlatten;
}

/** {@link isInlineableShape}, and flattening it works where it is needed. */
function isExpressible(ctx: MacroContext, body: ts.Node): boolean {
  if (!ts.isBlock(body)) return true;
  const c = classifyInlineFailureDetailed(body);
  return c.reason === null || (c.canFlatten && !!flattenReturnsToExpression(ctx, body));
}

/**
 * `((p1, p2) => <body>)(a1, a2)` — the method itself, as an arrow applied to
 * the call's arguments. Only for bodies that don't depend on their receiver
 * (the caller checks `methodDependsOnReceiver`). Type annotations are dropped:
 * they may name the instance module's types or the method's type parameters.
 */
function applyAsIIFE(
  ctx: MacroContext,
  fn: InlineableFunction,
  callArgs: readonly ts.Expression[]
): ts.Expression | undefined {
  if (!fn.body) return undefined;
  const f = ctx.factory;
  // A TypeScript `this` parameter takes no argument, and an arrow can't have one.
  const params = fn.parameters
    .filter((p) => !isThisParameter(p))
    .map((p) =>
      f.createParameterDeclaration(
        undefined,
        p.dotDotDotToken,
        cloneNodeDeep(p.name),
        undefined,
        undefined,
        p.initializer ? cloneNodeDeep(p.initializer) : undefined
      )
    );
  return applyArrow(
    ctx,
    fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
      ? [f.createModifier(ts.SyntaxKind.AsyncKeyword)]
      : undefined,
    params,
    stripCommentsDeep(cloneNodeDeep(fn.body)),
    callArgs.map((a) => cloneNodeDeep(a))
  );
}

/** `(() => { ...statements })()`; undefined as for {@link applySubstituted}. */
function createIIFE(ctx: MacroContext, statements: ts.Statement[]): ts.Expression | undefined {
  return applySubstituted(ctx, [], ctx.factory.createBlock(statements, true), []);
}

// ============================================================================
// Inline Failure Classification
// ============================================================================

/**
 * Reasons why a function body cannot be inlined.
 * Used for diagnostic messages.
 */
export type InlineFailureReason =
  | "early return"
  | "early return (flattenable)"
  | "try/catch"
  | "loop"
  | "mutable variable"
  | "throw statement"
  | "no return statement"
  | "expression statement"
  | null;

/**
 * Detailed result of inline failure classification.
 * Includes whether the body can be flattened when early returns are present.
 */
export interface InlineClassification {
  /** The failure reason, or null if inlineable */
  reason: InlineFailureReason;
  /** Whether the body can be flattened to an expression (for early returns) */
  canFlatten: boolean;
}

/**
 * Classify why a block body cannot be inlined, with detailed information
 * about flattenability for early returns.
 *
 * @returns InlineClassification with the failure reason and whether flattening is possible
 */
export function classifyInlineFailureDetailed(body: ts.Block): InlineClassification {
  const statements = body.statements;

  if (statements.length === 0) {
    return { reason: "no return statement", canFlatten: false };
  }

  // Count return statements (including nested ones)
  let returnCount = 0;
  let lastReturnIndex = -1;

  // Helper to count returns in nested blocks
  const countReturnsInStatement = (stmt: ts.Statement): number => {
    let count = 0;
    if (ts.isReturnStatement(stmt)) {
      count++;
    } else if (ts.isIfStatement(stmt)) {
      count += countReturnsInBlock(stmt.thenStatement);
      if (stmt.elseStatement) {
        count += countReturnsInBlock(stmt.elseStatement);
      }
    } else if (ts.isBlock(stmt)) {
      for (const s of stmt.statements) {
        count += countReturnsInStatement(s);
      }
    }
    return count;
  };

  const countReturnsInBlock = (block: ts.Statement): number => {
    if (ts.isBlock(block)) {
      let count = 0;
      for (const stmt of block.statements) {
        count += countReturnsInStatement(stmt);
      }
      return count;
    } else {
      return countReturnsInStatement(block);
    }
  };

  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i];

    const jump = loopOrTryIn(stmt);
    if (jump) return { reason: jump, canFlatten: false };

    // Check for throw statements
    if (ts.isThrowStatement(stmt)) {
      return { reason: "throw statement", canFlatten: false };
    }

    // Check for mutable variable declarations (let, var)
    if (ts.isVariableStatement(stmt)) {
      if (mayBeReassigned(stmt.declarationList)) {
        return { reason: "mutable variable", canFlatten: false };
      }
    }

    // Track return statements (including nested)
    const returnsInStmt = countReturnsInStatement(stmt);
    if (returnsInStmt > 0) {
      returnCount += returnsInStmt;
      lastReturnIndex = i;
    }

    // Check for try-catch/loops nested in if statements
    if (ts.isIfStatement(stmt)) {
      const nestedReason = checkNestedStatements(stmt);
      if (nestedReason) {
        return { reason: nestedReason, canFlatten: false };
      }
    }
  }

  // No return statement found
  if (returnCount === 0) {
    return { reason: "no return statement", canFlatten: false };
  }

  // Multiple returns or return not at the end = early return
  if (returnCount > 1 || lastReturnIndex !== statements.length - 1) {
    // Check if the early returns can be flattened to a ternary expression
    const analysis = analyzeForFlattening(body);
    if (analysis.canFlatten) {
      return { reason: "early return (flattenable)", canFlatten: true };
    }
    return { reason: "early return", canFlatten: false };
  }

  // Single return at the end — inlineable
  return { reason: null, canFlatten: false };
}

/**
 * Classify why a block body cannot be inlined.
 *
 * Returns a human-readable reason string if the body contains patterns
 * that prevent inlining, or `null` if the body is simple enough to inline
 * (single return statement at the end).
 *
 * Note: For early returns, consider using `classifyInlineFailureDetailed()` which
 * also indicates whether the body can be flattened to an expression.
 *
 * Checks for:
 * - Multiple return statements or early returns (return not as last statement)
 * - try/catch/finally blocks
 * - Loop statements (for, while, do..while, for..of, for..in)
 * - Mutable variable declarations (let, var)
 * - Throw statements
 */
export function classifyInlineFailure(body: ts.Block): InlineFailureReason {
  return classifyInlineFailureDetailed(body).reason;
}

/**
 * The loop or `try` that `stmt` is or has in it, at any depth: code that runs
 * again, or goes on after a `throw`, so not in the order it is written.
 */
function loopOrTryIn(stmt: ts.Statement): "loop" | "try/catch" | undefined {
  const found = findStatement(
    stmt,
    (n) => ts.isTryStatement(n) || ts.isIterationStatement(n, false)
  );
  return found && (ts.isTryStatement(found) ? "try/catch" : "loop");
}

/**
 * Recursively check nested statements (in if/else) for non-inlineable patterns.
 * Note: This does NOT check for returns, loops or `try` - that's handled by
 * the main function.
 */
function checkNestedStatements(node: ts.IfStatement): InlineFailureReason {
  const checkBlock = (block: ts.Statement): InlineFailureReason => {
    if (ts.isBlock(block)) {
      for (const stmt of block.statements) {
        if (ts.isThrowStatement(stmt)) return "throw statement";
        if (ts.isVariableStatement(stmt)) {
          if (mayBeReassigned(stmt.declarationList)) {
            return "mutable variable";
          }
        }
        if (ts.isIfStatement(stmt)) {
          const nested = checkNestedStatements(stmt);
          if (nested) return nested;
        }
      }
    } else {
      // Single statement (not a block)
      if (ts.isThrowStatement(block)) return "throw statement";
      if (ts.isIfStatement(block)) {
        return checkNestedStatements(block);
      }
    }
    return null;
  };

  const thenResult = checkBlock(node.thenStatement);
  if (thenResult) return thenResult;

  if (node.elseStatement) {
    return checkBlock(node.elseStatement);
  }

  return null;
}

/** Is it a `let` or `var`? A `using` can't be assigned again, like a `const`. */
function mayBeReassigned(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Using)) === 0;
}

/** Has this body a `using` of its own, not of a nested function? */
function hasUsing(node: ts.Node): boolean {
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  if (ts.isVariableDeclarationList(node)) return (node.flags & ts.NodeFlags.Using) !== 0;
  return ts.forEachChild(node, hasUsing) ?? false;
}

// ============================================================================
// Early-Return Flattening
// ============================================================================

/**
 * Result of analyzing whether a block can be flattened to an expression.
 */
export interface FlattenAnalysis {
  /** Whether the block can be flattened */
  canFlatten: boolean;
  /** Reason if cannot flatten */
  reason?: InlineFailureReason;
  /** Collected const bindings that must be preserved */
  bindings: ts.VariableStatement[];
  /** The flattened expression (if canFlatten is true) */
  expression?: ts.Expression;
}

/**
 * Analyze whether a block body consists of flattenable patterns:
 * - const and using bindings
 * - if (cond) return expr; guards
 * - if (cond) return expr; else return expr2; branches
 * - terminal return expr;
 *
 * Returns analysis result indicating whether flattening is possible.
 */
export function analyzeForFlattening(body: ts.Block): FlattenAnalysis {
  const statements = body.statements;

  if (statements.length === 0) {
    return { canFlatten: false, reason: "no return statement", bindings: [] };
  }

  // Check for blocking patterns first
  for (const stmt of statements) {
    if (ts.isTryStatement(stmt)) {
      return { canFlatten: false, reason: "try/catch", bindings: [] };
    }
    if (
      ts.isForStatement(stmt) ||
      ts.isWhileStatement(stmt) ||
      ts.isDoStatement(stmt) ||
      ts.isForOfStatement(stmt) ||
      ts.isForInStatement(stmt)
    ) {
      return { canFlatten: false, reason: "loop", bindings: [] };
    }
    if (ts.isThrowStatement(stmt)) {
      return { canFlatten: false, reason: "throw statement", bindings: [] };
    }
    if (ts.isVariableStatement(stmt)) {
      if (mayBeReassigned(stmt.declarationList)) {
        return { canFlatten: false, reason: "mutable variable", bindings: [] };
      }
    }
    if (ts.isExpressionStatement(stmt)) {
      // Early-return flattening currently doesn't preserve ExpressionStatements
      // (like console.log or side effects) in the generated ternary/IIFE.
      return { canFlatten: false, reason: "expression statement", bindings: [] };
    }
    // Check nested if statements for blocking patterns
    if (ts.isIfStatement(stmt)) {
      const nestedReason = checkNestedForFlattening(stmt);
      if (nestedReason) {
        return { canFlatten: false, reason: nestedReason, bindings: [] };
      }
    }
  }

  // All patterns are flattenable - collect bindings
  const bindings: ts.VariableStatement[] = [];
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      bindings.push(stmt);
    }
  }

  return { canFlatten: true, bindings };
}

/**
 * Check nested if/else for blocking patterns (loops, try/catch, etc.)
 */
function checkNestedForFlattening(node: ts.IfStatement): InlineFailureReason {
  const check = (block: ts.Statement): InlineFailureReason => {
    if (ts.isBlock(block)) {
      for (const stmt of block.statements) {
        if (ts.isTryStatement(stmt)) return "try/catch";
        if (
          ts.isForStatement(stmt) ||
          ts.isWhileStatement(stmt) ||
          ts.isDoStatement(stmt) ||
          ts.isForOfStatement(stmt) ||
          ts.isForInStatement(stmt)
        ) {
          return "loop";
        }
        if (ts.isThrowStatement(stmt)) return "throw statement";
        if (ts.isVariableStatement(stmt)) {
          if (mayBeReassigned(stmt.declarationList)) {
            return "mutable variable";
          }
        }
        if (ts.isIfStatement(stmt)) {
          const nested = checkNestedForFlattening(stmt);
          if (nested) return nested;
        }
      }
    } else {
      if (ts.isTryStatement(block)) return "try/catch";
      if (
        ts.isForStatement(block) ||
        ts.isWhileStatement(block) ||
        ts.isDoStatement(block) ||
        ts.isForOfStatement(block) ||
        ts.isForInStatement(block)
      ) {
        return "loop";
      }
      if (ts.isThrowStatement(block)) return "throw statement";
      if (ts.isIfStatement(block)) {
        return checkNestedForFlattening(block);
      }
    }
    return null;
  };

  const thenResult = check(node.thenStatement);
  if (thenResult) return thenResult;

  if (node.elseStatement) {
    return check(node.elseStatement);
  }

  return null;
}

/**
 * Flatten a block body with early returns into a single expression.
 *
 * Transforms:
 * ```
 * {
 *   const n = Number(input);
 *   if (isNaN(n)) return err("not a number");
 *   if (n < 0 || n > 150) return err("out of range");
 *   return ok(n);
 * }
 * ```
 *
 * Into:
 * ```
 * (() => {
 *   const n = Number(input);
 *   return isNaN(n) ? err("not a number")
 *        : n < 0 || n > 150 ? err("out of range")
 *        : ok(n);
 * })()
 * ```
 *
 * Or if no bindings are needed:
 * ```
 * isNaN(n) ? err("not a number") : n < 0 || n > 150 ? err("out of range") : ok(n)
 * ```
 *
 * @param ctx - The macro context for AST factory access
 * @param body - The block to flatten
 * @returns The flattened expression, or undefined if flattening fails
 */
export function flattenReturnsToExpression(
  ctx: MacroContext,
  body: ts.Block
): ts.Expression | undefined {
  const analysis = analyzeForFlattening(body);
  if (!analysis.canFlatten) {
    return undefined;
  }
  return flattenStatementList(ctx, body.statements);
}

/**
 * Flatten a statement list that ends in a return into one expression,
 * preserving evaluation order (tc#4):
 *
 * - `return expr;` → terminal expression
 * - `if (cond) return a;` (guard) / `if … else …` → nested ternary
 * - `const` and `using` bindings and expression statements → an IIFE prologue placed at
 *   the position they appear, i.e. only on the path that reaches them:
 *   `if (a == null) return 0; const n = a.length; return n;` becomes
 *   `a == null ? 0 : (() => { const n = a.length; return n; })()` — the
 *   binding is never hoisted above its guard, and side-effecting statements
 *   are kept rather than dropped.
 */
function flattenStatementList(
  ctx: MacroContext,
  statements: readonly ts.Statement[]
): ts.Expression | undefined {
  let result: ts.Expression | undefined;
  let prologue: ts.Statement[] = []; // collected in reverse
  /** False when the prologue can't go into a function. */
  const flushPrologue = (): boolean => {
    if (prologue.length === 0 || result === undefined) return true;
    result = createIIFE(ctx, [...prologue.reverse(), ctx.factory.createReturnStatement(result)]);
    prologue = [];
    return result !== undefined;
  };

  for (let i = statements.length - 1; i >= 0; i--) {
    const stmt = statements[i];
    if (ts.isReturnStatement(stmt)) {
      // Anything after a return is unreachable — not a shape we flatten.
      if (result !== undefined || prologue.length > 0) return undefined;
      result = stmt.expression ?? ctx.factory.createIdentifier("undefined");
    } else if (
      (ts.isVariableStatement(stmt) && !mayBeReassigned(stmt.declarationList)) ||
      ts.isExpressionStatement(stmt)
    ) {
      // Must be followed by the code that produces the value.
      if (result === undefined) return undefined;
      prologue.push(stmt);
    } else if (ts.isIfStatement(stmt)) {
      if (!flushPrologue()) return undefined;
      const flattened = flattenIfStatement(ctx, stmt, result);
      if (!flattened) return undefined;
      result = flattened;
    } else {
      return undefined;
    }
  }
  flushPrologue();
  return result;
}

/**
 * Flatten an if statement into a ternary expression.
 *
 * @param ctx - Macro context
 * @param ifStmt - The if statement to flatten
 * @param continuation - The expression to use if neither branch is taken (for guards without else)
 */
function flattenIfStatement(
  ctx: MacroContext,
  ifStmt: ts.IfStatement,
  continuation: ts.Expression | undefined
): ts.Expression | undefined {
  const condition = ifStmt.expression;

  // Get the "then" expression
  const thenExpr = flattenBranch(ctx, ifStmt.thenStatement);
  if (!thenExpr) {
    return undefined;
  }

  // Get the "else" expression
  let elseExpr: ts.Expression | undefined;

  if (ifStmt.elseStatement) {
    if (ts.isIfStatement(ifStmt.elseStatement)) {
      // else if - recurse
      elseExpr = flattenIfStatement(ctx, ifStmt.elseStatement, continuation);
    } else {
      // else block
      elseExpr = flattenBranch(ctx, ifStmt.elseStatement);
    }
  } else {
    // No else - use continuation (the rest of the function)
    elseExpr = continuation;
  }

  if (!elseExpr) {
    return undefined;
  }

  // Create: condition ? thenExpr : elseExpr
  return ctx.factory.createConditionalExpression(
    condition,
    ctx.factory.createToken(ts.SyntaxKind.QuestionToken),
    thenExpr,
    ctx.factory.createToken(ts.SyntaxKind.ColonToken),
    elseExpr
  );
}

/**
 * Flatten a branch (then/else block) to an expression.
 */
function flattenBranch(ctx: MacroContext, branch: ts.Statement): ts.Expression | undefined {
  if (ts.isReturnStatement(branch)) {
    return branch.expression ?? ctx.factory.createIdentifier("undefined");
  }
  if (ts.isBlock(branch)) {
    return flattenStatementList(ctx, branch.statements);
  }
  if (ts.isIfStatement(branch)) {
    return flattenIfStatement(ctx, branch, undefined);
  }
  return undefined;
}
