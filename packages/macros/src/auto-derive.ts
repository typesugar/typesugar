/**
 * Scala 3-Style Typeclass Derivation
 *
 * This module provides the infrastructure for automatic typeclass derivation
 * via compile-time type mirrors, following the Scala 3 `derives` pattern:
 *
 * ## Scala 3 Model
 *
 * In Scala 3, typeclass derivation works via:
 * 1. `Mirror.ProductOf[T]` — compiler-synthesized structural mirror for case classes
 * 2. `TC.derived` — a given defined in the typeclass companion that uses Mirror
 * 3. `summon[TC[T]]` — resolves the derived instance
 *
 * ```scala
 * case class Point(x: Int, y: Int) derives Show, Eq
 *
 * // The compiler provides Mirror.ProductOf[Point] with:
 * //   MirroredElemTypes = (Int, Int)
 * //   MirroredElemLabels = ("x", "y")
 * //
 * // Show.derived uses this mirror + Show[Int] instances to synthesize Show[Point]
 * ```
 *
 * ## typesugar Equivalent
 *
 * ```typescript
 * // Just define the type — no annotations needed:
 * interface Point { x: number; y: number; }
 *
 * // summon synthesizes the Mirror automatically via the TypeChecker:
 * //   GenericMeta("Point") = {
 * //     kind: "product",
 * //     fieldNames: ["x", "y"],        // ≈ MirroredElemLabels
 * //     fieldTypes: ["number", "number"] // ≈ MirroredElemTypes
 * //   }
 *
 * // Show has a registered derivation strategy (≈ Show.derived):
 * // It requires Show for each element type. Show[number] exists.
 * // Therefore:
 * summon<Show<Point>>() // auto-derived at compile time!
 * ```
 *
 * No `@derive(Generic)` is needed — the TypeChecker provides the Mirror,
 * read from the type's declaration (found by identity, never by name).
 *
 * The same derivation backs `@derive(TC)` and `derived<TC<T>>()` (an
 * instance declared once, for a type you don't own). `summon`'s and
 * `= implicit()`'s use of it, deriving in place when no instance is in scope,
 * is deprecated (TS9009).
 *
 * ## Usage
 *
 * Typeclass authors register a derivation strategy (≈ defining `derived`):
 *
 * ```typescript
 * registerGenericDerivation({ module: "my-package", name: "Show" }, {
 *   typeclassName: "Show",
 *   fieldTypeclass: { module: "my-package", name: "Show" },
 *   hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", ...])),
 *   deriveProduct(ctx, typeName, meta) {
 *     return `{ show: (a: ${typeName}) => ... }`;
 *   },
 * });
 * ```
 *
 * The strategy applies to the typeclass that package declares under that name
 * (PEP-060 item 13): `@derive(Show)` and `derived<Show<Point>>()` resolve
 * `Show` through the checker, and pick the strategy registered for the
 * declaration's package and name. A same-named typeclass of another module
 * has its own strategy, or none.
 *
 * Then `derived<Show<Point>>()` derives if:
 * 1. No explicit instance exists
 * 2. The TypeChecker can inspect Point's structure (always true for visible types)
 * 3. All element types have the required field-level instances
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { isSyntheticNode, typeclassModuleOf } from "@typesugar/core";
import { sharedAcrossBuilds } from "@typesugar/core";
import { type GenericMeta } from "./generic.js";
import type { ResolutionAttempt } from "@typesugar/core";
// Static: instance-resolver imports nothing from this module, so there is no
// cycle (a lazy require() of it doesn't resolve when tests run the sources).
import {
  buildInstanceReference,
  contextIn,
  isDefaultInstantiation,
  resolveInstance,
  scanWarnings,
  servesAnotherType,
} from "./instance-resolver.js";
import {
  sameTypeclassRef,
  typeclassCacheKey,
  typeclassRefOf,
  type TypeclassArg,
  type TypeclassRef,
} from "./typeclass-identity.js";
import { derivedCallOf, derivedTypeclassesOf } from "./instance-scanner.js";
import type { TryDerive } from "./instance-fixes.js";
import {
  DISCRIMINANT_HELP,
  sameTag,
  type Discriminant,
  sharedDiscriminants,
  unionDiscriminant,
  unionMembers,
  unwrittenMembers,
} from "./union-members.js";
import { isBuiltinObjectSymbol, isBuiltinObjectType } from "./derived-in-place.js";

/**
 * Parse cached/generated derivation text (the string cache contract — see the
 * CLAUDE.md exception for this file) into a FULLY synthetic expression.
 *
 * `ctx.parseExpression` resets node positions with `stripPositions`, but that
 * walks with `visitEachChild`, which skips TOKEN children (a binary
 * expression's `===`/`&&`, an arrow's `=>`). Those tokens kept their offsets
 * in the temporary parse file, and the printer then emitted whatever comment
 * the USER's file had at that offset: `a.name === // a < b, ...` (docs
 * review r3 #2). `ts.forEachChild` does visit tokens; the nodes are freshly
 * parsed and owned here, so resetting them in place is safe.
 */
function parseDerivedExpression(ctx: MacroContext, code: string): ts.Expression {
  const expr = ctx.parseExpression(code);
  // NodeArrays too: the printer places a list's closing token, and the
  // comments before it, by the ARRAY's `end` (`v.slice()`'s empty argument
  // list printed the user's `/** @derive(Clone) */` found at that offset).
  const resetArray = (arr: ts.NodeArray<ts.Node>): void => {
    ts.setTextRange(arr, { pos: -1, end: -1 });
    arr.forEach(reset);
  };
  const reset = (n: ts.Node): void => {
    ts.setTextRange(n, { pos: -1, end: -1 });
    ts.setCommentRange(n, { pos: -1, end: -1 });
    ts.forEachChild(n, reset, resetArray);
  };
  reset(expr);
  return expr;
}

// ============================================================================
// Derivation Result (with resolution trace for error diagnostics)
// ============================================================================

/**
 * Result of attempting to derive a typeclass instance via Generic.
 * Includes both the expression (if successful) and a trace of all
 * resolution attempts (for error diagnostics when derivation fails).
 */
export interface DerivationResult {
  /** The derived instance expression, or null if derivation failed */
  expression: ts.Expression | null;
  /** Resolution attempts made, regardless of success/failure */
  trace: ResolutionAttempt[];
  /**
   * When derivation failed because a field has no instance and none can be
   * derived: the first such field (`variant` names the sum-type member it
   * belongs to). `derived<TC<T>>()` reports it as TS9107.
   */
  failedField?: { name: string; type: string; variant?: string };
  /**
   * The fields that hold a function, which the typeclass can't work with
   * (`variant` as in `failedField`): reported as TS9101.
   */
  functionFields?: { name: string; type: string; variant?: string }[];
  /** Why nothing tells the members of the union apart: reported as TS9103 by `@derive`. */
  unionProblem?: string;
  /** The type of every field with no instance (undefined: not known), for the TS9001 fix. */
  failedFieldTypes?: (ts.Type | undefined)[];
  /** The type is a built-in (TypeScript's lib), which is never derived. */
  builtin?: boolean;
}

// ============================================================================
// Derivation Strategy (≈ Scala 3 TC.derived)
// ============================================================================

/**
 * State of a value that `value.name` can't read for any declared name: a
 * `#private` field, a field with a `unique symbol` as its key (`named-symbol`
 * when the file has a name for the symbol), and what an index signature
 * allows (`open-index` when its values can be anything, so a check of them has
 * nothing to look at). A strategy that handles `symbol` or `index` handles the
 * narrower one too. `call`: the values are functions themselves, which may
 * have fields as well.
 */
export type UnnamedPart = "private" | "symbol" | "named-symbol" | "index" | "open-index" | "call";

/**
 * A strategy for deriving a typeclass instance from a type mirror.
 *
 * This is the Scala 3 pattern: the typeclass companion defines `derived`
 * which uses `Mirror.ProductOf[T]` / `Mirror.SumOf[T]` to synthesize
 * an instance from element-level instances.
 *
 * In typesugar, `GenericMeta` is our Mirror and this interface is our `derived`.
 */
export interface GenericDerivation {
  /**
   * The typeclass's name, for messages (e.g., "Show", "Eq", "Read"). Which
   * typeclass the strategy derives is the key it is registered under
   * ({@link registerGenericDerivation}), not this name.
   */
  readonly typeclassName: string;

  /**
   * The typeclass required for each element type (≈ MirroredElemTypes), as
   * `(module, name)`: e.g. std's `Show` for Show derivation, `Get` for Read
   * derivation. Field instances are looked up by that declaration, never by
   * the name alone. null if no per-element typeclass is needed.
   */
  readonly fieldTypeclass: TypeclassKey | null;

  /**
   * Typeclasses whose derive must expand first when a `@derive(...)` list
   * names both (std's `Ord` after `Eq`, `Monoid` after `Semigroup`).
   */
  readonly dependsOn?: readonly TypeclassKey[];

  /**
   * Fields of function type can't be derived (`@derive(Eq)` on a type with a
   * callback field): reported as TS9101 on the derive.
   */
  readonly rejectsFunctionFields?: boolean;

  /**
   * The {@link UnnamedPart}s of a value that this strategy handles itself, or
   * that don't matter to it, in a product and in a union's member. A type that
   * has any other is refused: `meta` doesn't list them. @internal
   */
  readonly handles?: {
    readonly product?: readonly UnnamedPart[];
    readonly variant?: readonly UnnamedPart[];
  };

  /**
   * `deriveSum` takes a union in which two members have the same tag, and
   * gives them one `case`, or refuses. For the others, a union's tags all
   * differ. @internal
   */
  readonly sharesTags?: boolean;

  /**
   * Check whether an element-level instance exists for a given type.
   * Used to determine if derivation is possible before generating code.
   * (≈ checking that given instances exist for each MirroredElemType)
   *
   * @param fieldType - The type string of the element (e.g., "number", "string | null")
   * @returns true if an instance exists or can be derived
   */
  hasFieldInstance(fieldType: string): boolean;

  /**
   * Whether the strategy can build a field of this type, by running its own
   * field generator without side effects. Consulted when
   * {@link hasFieldInstance} rejects the field's type text (an alias of
   * `number[]`, a type with an instance in scope). @internal
   */
  probeField?(ctx: MacroContext, fieldType: ts.Type): boolean;

  /**
   * The sum derivation compares each variant's fields inline, so the field
   * check runs per variant (std's Eq). @internal
   */
  readonly probesSumFields?: boolean;

  /**
   * Generate code for deriving an instance for a product type.
   *
   * @param ctx - The macro context
   * @param typeName - The type being derived for (e.g., "User")
   * @param meta - The Generic metadata (field names, types, etc.)
   * @returns TypeScript code string for the instance, or null if not possible
   */
  deriveProduct(ctx: MacroContext, typeName: string, meta: GenericMeta): string | null;

  /**
   * Generate code for deriving an instance for a sum type.
   * Optional — not all typeclasses support sum type derivation.
   *
   * @param ctx - The macro context
   * @param typeName - The type being derived for
   * @param meta - The Generic metadata (discriminant, variants, etc.)
   * @returns TypeScript code string for the instance, or null if not possible
   */
  deriveSum?(ctx: MacroContext, typeName: string, meta: GenericMeta): string | null;
}

/**
 * A typeclass named outside any program (PEP-060 item 13): the package that
 * declares it (its package.json `name`) and its declared name. A registration
 * applies to the declaration whose own `(module, name)` is this pair
 * (`typeclassModuleOf` and `typeclassKeyName` in `@typesugar/core`).
 */
export interface TypeclassKey {
  readonly module: string;
  readonly name: string;
}

/** The package that declares the built-in derivable typeclasses. */
const STD_MODULE = "@typesugar/std";

/** std's typeclass `name`, as a {@link TypeclassKey}. */
export function stdTypeclass(name: string): TypeclassKey {
  return { module: STD_MODULE, name };
}

function strategyKey(module: string, name: string): string {
  return `${module}\0${name}`;
}

/**
 * The `(module, name)` a typeclass reference names: a declaration's own
 * package (or file, outside a package) and key name; a reference without one
 * by the module it carries. Undefined for a bare name, which names no
 * typeclass (CLAUDE.md "Deciding what a type is: by identity").
 */
export function typeclassKeyOf(tc: TypeclassRef | TypeclassKey): TypeclassKey | undefined {
  const symbol = (tc as TypeclassRef).symbol;
  const module = symbol ? typeclassModuleOf(symbol) : tc.module;
  return module ? { module, name: tc.name } : undefined;
}

// ============================================================================
// Derivation Registry
// ============================================================================

/**
 * The derivation strategies and the state they read, ONE store shared by the
 * CJS and ESM builds of this package (F20): a `./macros` entry runs in the
 * CJS copy, the transformer in the ESM copy, and a strategy registered by one
 * copy may be called by the other, so each must see the same state. One key
 * for both, because a strategy reads the state through its own copy's
 * closure: the table and the state only work as a pair (review of #124).
 *
 * - `strategies`: `(module, name)` of a typeclass -> GenericDerivation. A
 *   registration names the declaration it applies to; lookups go from a
 *   declaration the checker resolved to its `(module, name)`, never from a
 *   name as written.
 * - `mirrorTypes`: the field and variant types behind each Generic mirror.
 * - `scopeDependence`: incremented whenever a derivation's code depends on the
 *   requesting file's SCOPE (an instance resolved from scope or an import
 *   injected). Scope-dependent output is never written to the disk cache,
 *   whose key is structural only.
 * - `structureDependence`: incremented when the output depends on more than
 *   the top-level field type text in the disk-cache key (a nested type's
 *   structure, an alias's target). Such output is not written to the disk
 *   cache.
 * - `lambdaDepth`: nesting depth of generated element lambdas, for fresh
 *   index names.
 */
const derivationStore = sharedAcrossBuilds("derivations@2", () => ({
  strategies: new Map<string, GenericDerivation>(),
  mirrorTypes: new WeakMap<GenericMeta, MirrorTypes>(),
  scopeDependence: 0,
  structureDependence: 0,
  lambdaDepth: 0,
}));
const genericDerivations = derivationStore.strategies;

/**
 * Register a Generic derivation strategy for a typeclass, named by the
 * package that declares it and its declared name.
 *
 * After registration, `@derive(TC)` and `derived<TC<A>>()` derive `TC<A>` when
 * `TC` resolves to that declaration, `A` has Generic metadata and all fields
 * have the required instances.
 */
export function registerGenericDerivation(
  typeclass: TypeclassKey,
  strategy: GenericDerivation
): void {
  if (typeof typeclass !== "object" || !typeclass?.module || !typeclass.name) {
    throw new TypeError(
      `registerGenericDerivation: name the typeclass by the package that declares it, ` +
        `as { module: "<package>", name: "<typeclass>" } (got ${JSON.stringify(typeclass)}). ` +
        `A bare name would apply to every same-named typeclass (PEP-060 item 13).`
    );
  }
  genericDerivations.set(strategyKey(typeclass.module, typeclass.name), strategy);
}

/**
 * Register one of this module's own strategies for std's typeclass `name`,
 * unless a copy of this module already did. (`typesugar` re-exports std's
 * typeclasses as aliases, which identity follows to std's declarations, or,
 * unresolved, to `@typesugar/std` by `typeclassPackageOfSpecifier`.) The registry is shared by the CJS and ESM
 * builds (F20); so is the state the strategies read (`deriveState`), so either
 * copy's strategy works from either copy, and keeping the first one only
 * keeps the table stable while the second copy loads.
 * `registerGenericDerivation` stays last-writer for a package overriding a
 * strategy on purpose.
 */
function registerBuiltinDerivation(name: string, strategy: GenericDerivation): void {
  const key = strategyKey(STD_MODULE, name);
  if (genericDerivations.has(key)) return;
  genericDerivations.set(key, strategy);
  ownBuiltins.add(strategy);
}

/**
 * The built-in strategies THIS copy registered. Only their output goes
 * through the disk cache: its key names the typeclass and the type, not the
 * strategy, so output from a strategy a package registered (or another
 * version's built-in) would outlive an upgrade or removal of that package.
 * Per copy on purpose (review of #124). The cost: only the copy that loaded
 * first owns the built-ins, so when the OTHER copy derives (a `./macros`
 * entry calling into derivation through the CJS build, or a host that
 * require()s this package before the ESM transformer imports it) its
 * derivations skip the disk cache. Speed only; the output is the same.
 */
const ownBuiltins = new WeakSet<GenericDerivation>();

/**
 * The Generic derivation strategy for a typeclass: by its declaration's
 * `(module, name)` ({@link typeclassKeyOf}), or by the `(module, name)` given.
 */
export function getGenericDerivation(
  typeclass: TypeclassRef | TypeclassKey
): GenericDerivation | undefined {
  const key = typeclassKeyOf(typeclass);
  return key ? genericDerivations.get(strategyKey(key.module, key.name)) : undefined;
}

/**
 * Whether a typeclass has a Generic derivation strategy ({@link getGenericDerivation}).
 */
export function hasGenericDerivation(typeclass: TypeclassRef | TypeclassKey): boolean {
  return getGenericDerivation(typeclass) !== undefined;
}

// ============================================================================
// Caches
// ============================================================================
//
// Two in-memory caches deduplicate work within a single compilation:
//
// 1. mirror — avoids re-walking the TypeChecker for the same type DECLARATION
// 2. derivation — avoids re-generating code for the same (file, TC, declaration)
//
// Both are partitioned per `ts.Program` (WeakMap), so a rebuild (watch/LSP,
// or a second `transformCode` in the same process) starts clean without
// anyone having to remember to clear them, and are keyed by the type's
// resolved DECLARATION identity, never by its bare name: two files' unrelated
// `Point` types must not share a mirror or a derived instance. The
// derivation key also includes the requesting file, because the generated
// code references field instances resolved from THAT file's scope.
//
// Registry shape (CLAUDE.md "Resolving things a macro just generated"):
// field instances are resolved through `resolveInstance`, which consults the
// live same-pass `getSynthesized` side-table, so a `@derive(Eq)` companion
// generated earlier in the same pass is visible to a later derivation.
// ============================================================================

/**
 * Salt for the L2 disk-cache key: bump whenever a built-in strategy's output
 * shape changes, so persisted derivations from an older version (e.g. an
 * `Ord` instance with only `compare`) are never served again.
 */
const DERIVATION_OUTPUT_FORMAT = 7;

interface DerivationCaches {
  /** Keyed by the type's symbol, or by the concrete type when one was given. */
  mirror: Map<ts.Symbol | ts.Type, GenericMeta | false>;
  derivation: Map<string, string>;
}

let cachesByProgram = new WeakMap<ts.Program, DerivationCaches>();

function cachesFor(program: ts.Program): DerivationCaches {
  let c = cachesByProgram.get(program);
  if (!c) {
    c = { mirror: new Map(), derivation: new Map() };
    cachesByProgram.set(program, c);
  }
  return c;
}

/**
 * Clear all derivation caches.
 *
 * Caches are already partitioned per `ts.Program` and invalidate on rebuild;
 * this drops every partition (useful in test harnesses that re-use a program).
 */
export function clearDerivationCaches(): void {
  cachesByProgram = new WeakMap();
}

/**
 * Type information the TypeChecker mirror carries alongside the string-only
 * {@link GenericMeta} (which is a public, serializable shape). Lets the
 * builtin strategies resolve field instances from real `ts.Type`s (non-nullable
 * part of an optional field, array element types, sum-variant fields) instead
 * of re-interpreting `typeToString` output.
 */
interface MirrorTypes {
  fieldTypes: ts.Type[];
  optional: boolean[];
  variantTypes?: ts.Type[];
  /** The type the mirror describes (the product, or the union for a sum). */
  self: ts.Type;
  /** Why no field tells all of the union's members apart, if none does. */
  unionProblem?: string;
  /** The other fields that some code may switch on then ({@link sharedDiscriminants}). */
  otherTags?: readonly Discriminant[];
}

/**
 * The state the derivation strategies read (see `derivationStore`).
 */
const deriveState = derivationStore;
const mirrorTypes = deriveState.mirrorTypes;

// ============================================================================
// Compile-Time Derivation (used by summon macro)
// ============================================================================

/** Find the symbol of a type named `typeName` as seen from `ctx.sourceFile`. */
function findTypeSymbol(
  ctx: MacroContext,
  typeName: string,
  node?: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration
): ts.Symbol | undefined {
  const typeChecker = ctx.typeChecker;
  if (node?.name && !isSyntheticNode(node.name)) {
    const sym = typeChecker.getSymbolAtLocation(node.name);
    if (sym) return sym;
  }
  const symbols = typeChecker.getSymbolsInScope(
    ctx.sourceFile,
    ts.SymbolFlags.Type | ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Alias
  );
  for (let sym of symbols) {
    if (sym.name !== typeName) continue;
    if (sym.flags & ts.SymbolFlags.Alias) {
      try {
        sym = typeChecker.getAliasedSymbol(sym);
      } catch {
        continue;
      }
    }
    if (sym.flags & ts.SymbolFlags.Type) return sym;
    // `export class Box` in this file: the local symbol is only the export's
    // stand-in (ExportValue/ExportType); the type is on the export symbol.
    const exported = typeChecker.getExportSymbolOfSymbol(sym);
    if (exported !== sym && exported.flags & ts.SymbolFlags.Type) return exported;
  }
  return undefined;
}

/** Stable identity of a type declaration for cache keys. */
function declKey(sym: ts.Symbol | undefined, typeName: string): string {
  const d = sym?.declarations?.[0];
  return d ? `${d.getSourceFile().fileName}:${d.pos}:${typeName}` : `name:${typeName}`;
}

/**
 * Try to derive a typeclass instance at compile time via Generic.
 *
 * Called by the `summon` macro when no explicit instance is found.
 * Follows the Scala 3 pattern:
 *
 * 1. Obtain the Generic (GenericMeta) for the type
 * 2. Check all element types have the required instances
 * 3. Invoke the derivation strategy to generate the instance code
 *
 * Results are cached at two levels:
 * - L1: in-memory, per program, keyed by (requesting file, TC, declaration)
 * - L2: disk-backed `ctx.expansionCache` — structural fingerprint plus type
 *   name and declaring file; only scope-INDEPENDENT output is stored
 *
 * @param ctx - The macro context
 * @param typeclass - The typeclass to derive, by identity when the caller resolved it ("Show" is a bare name)
 * @param typeName - The type to derive for (e.g., "User")
 * @param node - The type's declaration, when deriving for one (`@derive`)
 * @param concreteType - The type `typeName` denotes at the request site, when
 *   it differs from the symbol's declared type: `summon<Clone<Feature>>()` on
 *   `interface Feature<G = Geometry, P = Props>` means `Feature<Geometry,
 *   Props>`, while the declared type is `Feature<G, P>`, whose fields are
 *   type parameters.
 * @param knownSymbol - The type's symbol, when the caller has it by identity
 *   (resolved at the request site through imports and scopes). Without it the
 *   symbol is looked up by `typeName` among the names in scope at the top of
 *   the file, which is a name match (CLAUDE.md "Deciding what a type is"):
 *   a type declared in a function, or reached as `ns.T`, is not found that way,
 *   and an outer type of the same name is found instead. Callers with a type
 *   node pass it.
 * @returns DerivationResult with expression (if successful) and trace (always)
 */
export function tryDeriveViaGeneric(
  ctx: MacroContext,
  typeclass: TypeclassArg,
  typeName: string,
  node?: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration,
  concreteType?: ts.Type,
  knownSymbol?: ts.Symbol
): DerivationResult {
  const outer = derivingTypeclass;
  derivingTypeclass = typeclassRefOf(typeclass);
  try {
    return deriveViaGeneric(ctx, derivingTypeclass, typeName, node, concreteType, knownSymbol);
  } finally {
    derivingTypeclass = outer;
  }
}

/**
 * Can `typeclass` be derived for a declared type? For `missingInstancesFix`.
 * Undefined when its strategy reads no field instances from scope (Show, Ord,
 * Hash): giving a field's type one would not help.
 */
export function tryDeriveForFix(ctx: MacroContext, typeclass: TypeclassArg): TryDerive | undefined {
  if (!getGenericDerivation(typeclassRefOf(typeclass))?.probeField) return undefined;
  return (_type, { name }) => {
    if (!name) return [];
    const symbol = ctx.typeChecker.getSymbolAtLocation(name);
    const result = tryDeriveViaGeneric(ctx, typeclass, name.text, undefined, undefined, symbol);
    return result.expression ? undefined : (result.failedFieldTypes ?? []);
  };
}

/**
 * The typeclass {@link tryDeriveViaGeneric} is deriving, by identity when the
 * caller resolved it (`@derive`, `summon`, `derived`): a field lookup for the
 * same typeclass ({@link fieldInstanceRef}) finds only instances of that
 * declaration, not of a same-named typeclass of another module. A lookup of
 * another typeclass (Ord's strategy needing Eq) is by the `(module, name)`
 * the strategy names.
 */
let derivingTypeclass: TypeclassRef | undefined;

/** The reference a field lookup of `tc` uses: the derived typeclass's own when it is `tc`. */
function fieldTypeclassRef(tc: TypeclassKey): TypeclassRef {
  const deriving = derivingTypeclass && typeclassKeyOf(derivingTypeclass);
  if (deriving && deriving.module === tc.module && deriving.name === tc.name) {
    return derivingTypeclass!;
  }
  return { name: tc.name, module: tc.module };
}

function deriveViaGeneric(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  typeName: string,
  node: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration | undefined,
  concreteType: ts.Type | undefined,
  knownSymbol: ts.Symbol | undefined
): DerivationResult {
  const typeclassName = typeclass.name;
  const trace: ResolutionAttempt[] = [];

  // Step 1: Check for derivation strategy, by the typeclass's declaration
  const strategy = getGenericDerivation(typeclass);
  if (!strategy) {
    const key = typeclassKeyOf(typeclass);
    trace.push({
      step: "derivation-strategy",
      target: typeclassName,
      result: "not-found",
      reason: key
        ? `no GenericDerivation registered for ${typeclassName} of ${key.module}`
        : `${typeclassName} names no typeclass in scope (import it), so no derivation applies`,
    });
    return { expression: null, trace };
  }

  trace.push({
    step: "derivation-strategy",
    target: typeclassName,
    result: "found",
  });

  const caches = cachesFor(ctx.program);
  // The type's structure always comes from its declaration, through the
  // checker (the mirror below, cached per program by declaration identity).
  // There is no table of structures keyed by type name: one would serve a
  // same-named type from another module, and depend on transform order.
  let typeSymbol: ts.Symbol | undefined;
  if (knownSymbol) {
    typeSymbol = knownSymbol;
  } else {
    try {
      // `Feature<Point>` with its concrete type (derived<Clone<Feature<Point>>>()):
      // the symbol is `Feature`'s; the mirror reads the instantiation.
      const symbolName =
        concreteType && typeName.includes("<")
          ? typeName.slice(0, typeName.indexOf("<"))
          : typeName;
      typeSymbol = findTypeSymbol(ctx, symbolName.trim(), node);
    } catch (e) {
      ctx.reportWarning(
        node ?? ctx.sourceFile,
        `derive ${typeclassName}<${typeName}>: could not resolve '${typeName}' ` +
          `(${e instanceof Error ? e.message : String(e)})`
      );
    }
  }

  // A built-in type (Array, Map, Date, ... from TypeScript's lib) has no
  // fields to derive from: its properties are methods and internals
  // (`__@unscopables@22`, `__@toStringTag@35`), and a "derivation" from them
  // compared those. Decided by the resolved type's own symbol (an interface
  // or class declared in the lib), not its alias: `Readonly<Point>` and
  // `Record<K, V>` are lib ALIASES of ordinary object types and derive from
  // their fields, while `type Nums = number[]` is an Array.
  const subjectType =
    concreteType ??
    (typeSymbol && typeSymbol.flags & ts.SymbolFlags.TypeAlias
      ? ctx.typeChecker.getDeclaredTypeOfSymbol(typeSymbol)
      : undefined);
  if (
    subjectType
      ? isBuiltinObjectType(ctx.program, subjectType)
      : isBuiltinObjectSymbol(ctx.program, typeSymbol)
  ) {
    trace.push({
      step: "generic-meta",
      target: `GenericMeta for ${typeName}`,
      result: "rejected",
      reason:
        `${typeName} is a built-in type (TypeScript's lib): derivation builds an instance ` +
        `from a type's own fields, and a built-in's properties are its methods and internals. ` +
        `A field of this type is handled inside a derived instance; for ${typeName} itself, ` +
        `put an instance in scope (a library's, such as @typesugar/std's instances and ` +
        `instance constructors like eqArray(eqNumber), or your own /** @impl ` +
        `${typeclassName}<${typeName}> */).`,
    });
    return { expression: null, trace, builtin: true };
  }

  // L1 fast path: return in-memory cached derivation
  // The typeclass by identity: a same-named typeclass of another module
  // derives through its own instances.
  const tcKey = typeclassCacheKey(typeclass);
  const memKey =
    `${ctx.sourceFile.fileName}\0${tcKey}\0${declKey(typeSymbol, typeName)}` +
    (concreteType ? "\0concrete" : "");
  const memCached = caches.derivation.get(memKey);
  if (memCached !== undefined) {
    trace.push({
      step: "cache-lookup",
      target: `${typeclassName}<${typeName}>`,
      result: "found",
      reason: "in-memory cache hit",
    });
    return { expression: parseDerivedExpression(ctx, memCached), trace };
  }

  // Step 2: Obtain GenericMeta
  let meta: GenericMeta | undefined | null;
  {
    const mirrorKey = concreteType ?? typeSymbol;
    const mirrorCached = mirrorKey ? caches.mirror.get(mirrorKey) : undefined;
    const noStructure = (symbol: ts.Symbol): DerivationResult => {
      const type = concreteType ?? ctx.typeChecker.getDeclaredTypeOfSymbol(symbol);
      const functionFields =
        strategy.rejectsFunctionFields && !type.isUnion()
          ? functionFieldsIn(ctx, strategy, type)
          : [];
      trace.push({
        step: "generic-meta",
        target: `GenericMeta for ${typeName}`,
        result: "not-found",
        reason: noStructureReason(ctx, type),
      });
      return {
        expression: null,
        trace,
        unionProblem: unionProblemOf(ctx, type),
        functionFields: functionFields.length > 0 ? functionFields : undefined,
      };
    };
    if (!typeSymbol) {
      trace.push({
        step: "generic-meta",
        target: `GenericMeta for ${typeName}`,
        result: "not-found",
        reason: "type not found in scope",
      });
      return { expression: null, trace };
    }
    if (mirrorCached !== undefined) {
      meta = mirrorCached || null;
    } else {
      meta = extractMetaFromSymbol(ctx, typeName, typeSymbol, concreteType);
      caches.mirror.set(mirrorKey!, meta ?? false);
    }
    // Every field is a function, and each has an instance: only for a strategy
    // that takes them, so not in the mirror, which all of them share.
    if (!meta && strategy.rejectsFunctionFields) {
      const self = concreteType ?? ctx.typeChecker.getDeclaredTypeOfSymbol(typeSymbol);
      if (
        !self.isUnion() &&
        functionProperties(ctx, self).length > 0 &&
        functionFieldsIn(ctx, strategy, self).length === 0
      ) {
        meta = { kind: "product", fieldNames: [], fieldTypes: [] };
        mirrorTypes.set(meta, { fieldTypes: [], optional: [], self });
      }
    }
    if (!meta) return noStructure(typeSymbol);
  }

  // Record the successful GenericMeta extraction
  const fieldSummary =
    meta.fieldNames && meta.fieldTypes
      ? `{ ${meta.fieldNames.map((n, i) => `${n}: ${meta.fieldTypes![i]}`).join(", ")} }`
      : meta.kind === "sum"
        ? `sum type with discriminant "${meta.discriminant}"`
        : "unknown structure";

  const genericMetaAttempt: ResolutionAttempt = {
    step: "generic-meta",
    target: `GenericMeta for ${typeName}: ${fieldSummary}`,
    result: "found",
    children: [],
  };

  const types = mirrorTypes.get(meta);
  if (types?.unionProblem && !strategy.sharesTags) {
    genericMetaAttempt.result = "rejected";
    genericMetaAttempt.reason = notApart(types.unionProblem);
    trace.push(genericMetaAttempt);
    return { expression: null, trace, unionProblem: types.unionProblem };
  }
  const unnamed = types && unnamedPartProblem(ctx, strategy, meta, types);
  if (unnamed) {
    genericMetaAttempt.result = "rejected";
    genericMetaAttempt.reason = unnamed;
    trace.push(genericMetaAttempt);
    return { expression: null, trace };
  }
  if (types && strategy.rejectsFunctionFields) {
    const functionFields = functionFieldsOf(ctx, strategy, meta, types);
    if (functionFields.length > 0) {
      genericMetaAttempt.result = "rejected";
      genericMetaAttempt.reason = `${functionFields
        .map((f) => `\`${f.variant ? `${f.variant}.` : ""}${f.name}\``)
        .join(", ")} can hold a function`;
      trace.push(genericMetaAttempt);
      return { expression: null, trace, functionFields };
    }
  }

  // Step 3: Check all fields have the required instances (product types only —
  // sum types are checked per variant during code generation)
  let failedField: DerivationResult["failedField"];
  const failedFieldTypes: (ts.Type | undefined)[] = [];
  /**
   * Whether the strategy can build the field (by the same code that generates
   * it, when the mirror has its `ts.Type`), recorded in the trace. A field's
   * type TEXT is not enough: `Position` is an alias of `number[]`, which Eq
   * compares element by element (F12).
   */
  const checkField = (
    fieldName: string,
    fieldType: string,
    fieldTsType: ts.Type | undefined,
    variant?: string
  ): boolean => {
    const tc = strategy.fieldTypeclass!;
    let hasInstance = strategy.hasFieldInstance(fieldType);
    let via = "";
    if (!hasInstance && fieldTsType && strategy.probeField) {
      hasInstance = strategy.probeField(ctx, fieldTsType);
      // Name the instance the field goes through, when it is one from scope.
      const ref = hasInstance ? fieldInstanceRef(ctx, tc, fieldTsType, true) : undefined;
      if (ref) via = ` (instance ${ref})`;
    }
    genericMetaAttempt.children!.push({
      step: "field-check",
      target: `field \`${variant ? `${variant}.` : ""}${fieldName}\`: ${fieldType}`,
      result: hasInstance ? "found" : "rejected",
      reason: hasInstance ? `${fieldType} has ${tc.name}${via}` : `${fieldType} lacks ${tc.name}`,
    });
    if (!hasInstance) failedFieldTypes.push(fieldTsType);
    if (!hasInstance && !failedField) failedField = { name: fieldName, type: fieldType, variant };
    return hasInstance;
  };

  if (strategy.fieldTypeclass && meta.kind === "product" && meta.fieldTypes && meta.fieldNames) {
    let allFieldsOk = true;
    for (let i = 0; i < meta.fieldTypes.length; i++) {
      if (!checkField(meta.fieldNames[i], meta.fieldTypes[i], types?.fieldTypes[i])) {
        allFieldsOk = false;
      }
    }
    for (const f of strategy.handles?.product?.includes("named-symbol")
      ? unlistedSymbols(ctx, meta)
      : []) {
      if (!checkField(f.name, ctx.typeChecker.typeToString(f.type), f.type)) allFieldsOk = false;
    }
    if (!allFieldsOk) {
      genericMetaAttempt.result = "rejected";
      genericMetaAttempt.reason = "one or more fields lack required instance";
      trace.push(genericMetaAttempt);
      return { expression: null, trace, failedField, failedFieldTypes };
    }
  }

  // Sum types whose strategy compares each variant's fields inline (Eq): the
  // same check per variant, so a failure names the field instead of only
  // "the strategy returned null". A variant with an instance in scope is
  // compared through it.
  if (
    strategy.fieldTypeclass &&
    meta.kind === "sum" &&
    meta.discriminant &&
    types?.variantTypes &&
    strategy.probesSumFields
  ) {
    let allFieldsOk = true;
    types.variantTypes.forEach((vt, vi) => {
      if (memberInstance(ctx, strategy.fieldTypeclass!, vt, types.variantTypes!)) return;
      const variant = meta.variants?.[vi]?.typeName;
      for (const f of variantFields(ctx, vt, meta.discriminant!)) {
        const text = ctx.typeChecker.typeToString(f.type);
        if (!checkField(f.name, text, f.type, variant)) allFieldsOk = false;
      }
    });
    if (!allFieldsOk) {
      genericMetaAttempt.result = "rejected";
      genericMetaAttempt.reason = "one or more variant fields lack required instance";
      trace.push(genericMetaAttempt);
      return { expression: null, trace, failedField, failedFieldTypes };
    }
  }

  trace.push(genericMetaAttempt);

  // L2: disk cache keyed by structure PLUS the type's name and declaring
  // file (the generated code embeds the type name, e.g. `Point(...)`).
  const diskCache = ownBuiltins.has(strategy) ? ctx.expansionCache : undefined;
  const declFile = typeSymbol?.declarations?.[0]?.getSourceFile().fileName ?? "";
  const diskKey = diskCache
    ? diskCache.computeStructuralKey(
        typeclassName,
        JSON.stringify({
          format: DERIVATION_OUTPUT_FORMAT,
          typeName,
          declFile,
          kind: meta.kind,
          fieldNames: meta.fieldNames,
          fieldTypes: meta.fieldTypes,
          // Optionality changes the output (Json's fromJson rejects a missing
          // REQUIRED field), so it must be part of the key.
          optional: mirrorTypes.get(meta)?.optional,
          // Hash guards every field when types don't say what can be null.
          nullsHidden: nullsHidden(ctx),
          discriminant: meta.discriminant,
          variants: meta.variants?.map((v, i) => ({
            tag: v.tag,
            typeName: v.typeName,
            shape: types?.variantTypes && shapeText(ctx, types.variantTypes[i]),
          })),
          shape: types && shapeText(ctx, types.self),
        })
      )
    : undefined;
  if (diskCache && diskKey) {
    const diskCached = diskCache.get(diskKey);
    if (diskCached !== undefined) {
      caches.derivation.set(memKey, diskCached);
      trace.push({
        step: "cache-lookup",
        target: `${typeclassName}<${typeName}>`,
        result: "found",
        reason: "disk cache hit",
      });
      return { expression: parseDerivedExpression(ctx, diskCached), trace };
    }
  }

  // Generate the derivation code
  const before = deriveState.scopeDependence;
  const beforeStructure = deriveState.structureDependence;
  let code: string | null;
  try {
    code = generateDerivationCode(strategy, ctx, typeName, meta);
  } catch (e) {
    if (!isDerivationRefused(e)) throw e;
    trace.push({
      step: "code-generation",
      target: `${typeclassName}<${typeName}>`,
      result: "rejected",
      reason: e.unionProblem ? notApart(e.unionProblem) : e.reason,
    });
    return { expression: null, trace, unionProblem: e.unionProblem };
  }
  const dependsOnScope = deriveState.scopeDependence !== before;
  // Output that depends on nested types' structure isn't determined by the
  // disk-cache key (top-level field type TEXT): in memory only.
  const dependsOnStructure = deriveState.structureDependence !== beforeStructure;
  if (!code) {
    trace.push({
      step: "code-generation",
      target: `${typeclassName}<${typeName}>`,
      result: "rejected",
      reason: `derivation strategy returned null for ${meta.kind} type`,
    });
    return { expression: null, trace };
  }
  const expression = parseDerivedExpression(ctx, code);
  const hidden = strategy.handles && hiddenSymbolKey(expression);
  if (hidden) {
    trace.push({
      step: "code-generation",
      target: `${typeclassName}<${typeName}>`,
      result: "rejected",
      reason:
        `derived code can't read the field '[${hidden}]': it uses the name '${hidden}' ` +
        `itself. Rename the symbol's constant.`,
    });
    return { expression: null, trace };
  }

  // Scope-dependent output (field instances resolved from this file's scope,
  // possibly with an import injected into THIS pass's context) is not cached
  // at all: a cache hit in a later transform of the same file would reuse the
  // reference without re-registering its import.
  if (!dependsOnScope) {
    caches.derivation.set(memKey, code);
    if (diskCache && diskKey && !dependsOnStructure) diskCache.set(diskKey, code);
  }

  trace.push({
    step: "code-generation",
    target: `${typeclassName}<${typeName}>`,
    result: "found",
  });

  return { expression, trace };
}

/**
 * A symbol key ({@link symbolKey}) that `code` reads where a parameter or
 * variable of its own has the same name. The built-in strategies use no other
 * name as a key but the indexes of their loops, `__i0`, `__i1`, ….
 */
function hiddenSymbolKey(code: ts.Expression): string | undefined {
  const visit = (node: ts.Node, own: ReadonlySet<string>): string | undefined => {
    let inside = own;
    if (ts.isFunctionLike(node) || ts.isBlock(node) || ts.isForStatement(node)) {
      const declared = ts.isFunctionLike(node)
        ? node.parameters
        : ts.isBlock(node)
          ? node.statements.flatMap((s) =>
              ts.isVariableStatement(s) ? [...s.declarationList.declarations] : []
            )
          : node.initializer && ts.isVariableDeclarationList(node.initializer)
            ? node.initializer.declarations
            : [];
      inside = new Set([
        ...own,
        ...declared.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : [])),
      ]);
    }
    const key = ts.isElementAccessExpression(node)
      ? node.argumentExpression
      : ts.isComputedPropertyName(node)
        ? node.expression
        : undefined;
    if (key && ts.isIdentifier(key) && inside.has(key.text) && !/^__i\d+$/.test(key.text)) {
      return key.text;
    }
    return ts.forEachChild(node, (child) => visit(child, inside));
  };
  return visit(code, new Set());
}

/**
 * Thrown by a derivation strategy that can see the type cannot be derived
 * soundly (a class with `#private` members has no field-wise Clone): the
 * reason becomes the trace entry, so the TS9106 the caller reports says why.
 */
export class DerivationRefused extends Error {
  constructor(
    readonly reason: string,
    /** When it is that nothing tells two members of the union apart. */
    readonly unionProblem?: string
  ) {
    super(reason);
    this.name = "DerivationRefused";
  }
}

/**
 * Is `e` a {@link DerivationRefused} from ANY build of this package? The
 * strategies are shared by the CJS and ESM builds (F20), so one build may
 * catch the other's class, which `instanceof` doesn't recognise (review of
 * #124). Matched by name, which both builds set.
 */
function isDerivationRefused(e: unknown): e is DerivationRefused {
  return e instanceof Error && e.name === "DerivationRefused" && "reason" in e;
}

/**
 * Generate derivation code using the strategy, dispatching on product/sum kind.
 */
function generateDerivationCode(
  strategy: GenericDerivation,
  ctx: MacroContext,
  typeName: string,
  meta: GenericMeta
): string | null {
  if (meta.kind === "product") {
    return strategy.deriveProduct(ctx, typeName, meta);
  }
  if (meta.kind !== "sum" || !strategy.deriveSum) return null;
  try {
    return strategy.deriveSum(ctx, typeName, meta);
  } catch (e) {
    if (!isDerivationRefused(e) || !e.unionProblem) throw e;
    // Members that share the value of one field may be right for another.
    for (const other of otherwiseTagged(meta)) {
      try {
        return strategy.deriveSum(ctx, typeName, other);
      } catch (again) {
        if (!isDerivationRefused(again) || !again.unionProblem) throw again;
      }
    }
    throw e;
  }
}

/** `meta` with each other field that its members may be told apart by. */
function otherwiseTagged(meta: GenericMeta): GenericMeta[] {
  const types = mirrorTypes.get(meta);
  return (types?.otherTags ?? []).map(({ name, tags }) => {
    const other: GenericMeta = {
      ...meta,
      discriminant: name,
      variants: meta.variants?.map((v, i) => ({ ...v, tag: tags[i] })),
    };
    mirrorTypes.set(other, { ...types!, otherTags: undefined });
    return other;
  });
}

// ============================================================================
// Mirror Synthesis via TypeChecker
// ============================================================================

/** The {@link UnnamedPart} that `prop` is, when `value.name` can't read it. */
function unnamedProperty(prop: ts.Symbol): "private" | "symbol" | undefined {
  // The checker's own names for the two; a name as written never starts so.
  const name = prop.escapedName as string;
  return name.startsWith("__#") ? "private" : name.startsWith("__@") ? "symbol" : undefined;
}

/** A class's `get`/`set` pair: computed from other state, holding none of its own. */
function isComputedProperty(prop: ts.Symbol): boolean {
  // An `accessor` field has the same flag, and so has an interface's getter.
  const decl = prop.valueDeclaration;
  return (
    (prop.flags & ts.SymbolFlags.Accessor) !== 0 &&
    decl !== undefined &&
    ts.isAccessor(decl) &&
    ts.isClassLike(decl.parent)
  );
}

/** Values of this type are functions or constructors. */
function isFunctionType(t: ts.Type): boolean {
  return t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0;
}

/** A data (non-method) property of a type. */
interface DataProperty {
  readonly name: string;
  /** The symbol that is its key, as an expression; its `name` is then for messages. */
  readonly key?: string;
  readonly type: ts.Type;
  readonly optional: boolean;
  /** A class's getter: read through the prototype, never stored on the value. */
  readonly computed: boolean;
}

/** Data properties of a type that `value.name` reads, with their types. */
function dataProperties(ctx: MacroContext, type: ts.Type, warn: boolean): DataProperty[] {
  const checker = ctx.typeChecker;
  const out: DataProperty[] = [];
  for (const prop of type.getProperties()) {
    if (unnamedProperty(prop)) continue;
    const propType = checker.getTypeOfSymbolAtLocation(
      prop,
      prop.valueDeclaration ?? ctx.sourceFile
    );
    // Skip methods — they're behavior, not data.
    if (propType.getCallSignatures().length > 0) continue;
    if (warn && !ctx.isTypeReliable(propType)) {
      ctx.reportWarning(
        prop.valueDeclaration ?? ctx.sourceFile,
        `field '${prop.name}' has type 'any' (possibly unresolved) — derived instance may be incorrect`
      );
    }
    out.push({
      name: prop.name,
      type: propType,
      optional: (prop.flags & ts.SymbolFlags.Optional) !== 0,
      computed: isComputedProperty(prop),
    });
  }
  return out;
}

/** The fields {@link dataProperties} leaves out because their values are functions. */
function functionProperties(
  ctx: MacroContext,
  type: ts.Type
): Array<Pick<DataProperty, "name" | "type">> {
  return type
    .getProperties()
    .filter(
      (p) => !(p.flags & ts.SymbolFlags.Method) && !isComputedProperty(p) && !unnamedProperty(p)
    )
    .map((p) => ({ name: p.name, type: ctx.typeChecker.getTypeOfSymbol(p) }))
    .filter((p) => p.type.getCallSignatures().length > 0);
}

/**
 * {@link functionProperties} of the product that `meta` describes. For a
 * strategy that `rejectsFunctionFields`, each has an instance of its own by
 * the time the code is generated.
 */
function unlistedFunctions(
  ctx: MacroContext,
  meta: GenericMeta
): Array<Pick<DataProperty, "name" | "type">> {
  const types = mirrorTypes.get(meta);
  return types ? functionProperties(ctx, types.self) : [];
}

/** Everything a type declares, as text for a cache key. */
function shapeText(ctx: MacroContext, type: ts.Type): string {
  const checker = ctx.typeChecker;
  return JSON.stringify([
    type
      .getProperties()
      .map((p) => [p.name, p.flags, checker.typeToString(checker.getTypeOfSymbol(p))]),
    checker
      .getIndexInfosOfType(type)
      .map((i) => [checker.typeToString(i.keyType), checker.typeToString(i.type)]),
  ]);
}

/** Why {@link extractMetaFromSymbol} gives nothing for a type. */
function noStructureReason(ctx: MacroContext, type: ts.Type): string {
  if (!type.isUnion()) {
    return unnamedPartsOf(ctx, type)[0]?.reason ?? "type has no data properties";
  }
  const problem = unionProblemOf(ctx, type);
  return problem ? notApart(problem) : "type has no derivable structure";
}

function notApart(problem: string): string {
  return `nothing tells the union's members apart: ${problem}. ${DISCRIMINANT_HELP}`;
}

/** Why no field tells the members of the union `type` apart, if none does. */
function unionProblemOf(ctx: MacroContext, type: ts.Type): string | undefined {
  if (!type.isUnion()) return undefined;
  const found = unionDiscriminant(ctx.typeChecker, unionMembers(ctx.typeChecker, type));
  return "problem" in found ? found.problem : undefined;
}

/** The {@link UnnamedPart}s of a type's values, each with why it can't be read. */
function unnamedPartsOf(
  ctx: MacroContext,
  type: ts.Type
): Array<{ part: UnnamedPart; reason: string }> {
  const checker = ctx.typeChecker;
  const out: Array<{ part: UnnamedPart; reason: string }> = [];
  for (const prop of type.getProperties()) {
    const part = unnamedProperty(prop);
    if (!part || prop.flags & ts.SymbolFlags.Method || isComputedProperty(prop)) continue;
    if (part === "symbol" && isBrandField(checker, prop)) continue;
    const name = checker.symbolToString(prop);
    if (part === "symbol" && symbolKey(ctx, prop)) {
      out.push({
        part: "named-symbol",
        reason: `its field '${name}' has a unique symbol as its key, so the instance would leave it out`,
      });
      continue;
    }
    out.push({
      part,
      reason:
        part === "private"
          ? `its field '${name}' is #private, so code outside the class can't read it`
          : `its field '${name}' has a unique symbol as its key, which derived code can't name`,
    });
  }
  if (isFunctionType(type)) {
    out.push({
      part: "call",
      reason: "its values are functions, and derived code reads only a function's fields",
    });
  }
  const indexes = checker.getIndexInfosOfType(type);
  if (indexes.length > 0) {
    const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
    out.push({
      part: indexes.every((i) => i.type.flags & open) ? "open-index" : "index",
      reason: "its index signature allows fields that it doesn't declare, which would be ignored",
    });
  }
  return out;
}

/** Is a symbol-keyed field only a mark on the type, so that no two values differ in it? */
function isBrandField(checker: ts.TypeChecker, prop: ts.Symbol): boolean {
  const type = checker.getTypeOfSymbol(prop);
  const nothing = ts.TypeFlags.Never | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  const some = (type.isUnion() ? type.types : [type]).filter((t) => !(t.flags & nothing));
  if (some.length === 0) return true;
  if (some.length > 1 || !hasOneValue(checker, some[0])) return false;
  // One possible value: `[brand]: "UserId"`.
  if (type === some[0] && !(prop.flags & ts.SymbolFlags.Optional)) return true;
  // `[brand]?: "UserId"`: present or not is a difference, unless nothing sets
  // it, which is what a key from `declare const` is for. In a declaration file
  // every key is declared that way, so it says nothing there.
  const name = prop.valueDeclaration && ts.getNameOfDeclaration(prop.valueDeclaration);
  if (!name || !ts.isComputedPropertyName(name)) return false;
  let key = checker.getSymbolAtLocation(name.expression);
  if (key && key.flags & ts.SymbolFlags.Alias) key = checker.getAliasedSymbol(key);
  const decl = key?.valueDeclaration;
  return (
    decl !== undefined &&
    ts.isVariableDeclaration(decl) &&
    (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Ambient) !== 0 &&
    !decl.getSourceFile().isDeclarationFile
  );
}

/** A literal, or an object of them (`{ readonly Person: true }`): its values are all alike. */
function hasOneValue(checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean {
  if (type.flags & ts.TypeFlags.Unit) return true;
  const fields = type.getProperties();
  return (
    depth < 3 &&
    (type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0 &&
    fields.length > 0 &&
    !isFunctionType(type) &&
    checker.getIndexInfosOfType(type).length === 0 &&
    fields.every(
      (f) =>
        !(f.flags & ts.SymbolFlags.Optional) &&
        hasOneValue(checker, checker.getTypeOfSymbol(f), depth + 1)
    )
  );
}

/**
 * The expression that names a field's symbol key in the file being
 * transformed (`immerable`, `Symbol.toStringTag`), if one does.
 */
function symbolKey(ctx: MacroContext, prop: ts.Symbol): string | undefined {
  const checker = ctx.typeChecker;
  const decl = prop.valueDeclaration;
  const name = decl && ts.getNameOfDeclaration(decl);
  if (!name || !ts.isComputedPropertyName(name)) return undefined;
  const target = (node: ts.Node): ts.Symbol | undefined => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };
  // By identity: what each name means at the top of this file.
  const nameHere = (symbol: ts.Symbol): string | undefined =>
    checker
      .getSymbolsInScope(ctx.sourceFile, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      .find((s) =>
        s.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(s) === symbol && valueImportOf(ctx.sourceFile, s.name)
          : checker.getExportSymbolOfSymbol(s) === checker.getExportSymbolOfSymbol(symbol)
      )?.name;

  const at = name.expression;
  if (ts.isPropertyAccessExpression(at)) {
    // Only the lib's: another object's member may not exist at run time.
    const owner = target(at.expression);
    const isLib = owner?.declarations?.every((d) =>
      ctx.program.isSourceFileDefaultLibrary(d.getSourceFile())
    );
    const ownerHere = owner && isLib ? nameHere(owner) : undefined;
    return ownerHere && `${ownerHere}.${at.name.text}`;
  }
  const key = target(at);
  const keyDecl = key?.valueDeclaration;
  if (!key || !keyDecl || !ts.isVariableDeclaration(keyDecl)) return undefined;
  // `declare const` may name nothing at run time, unless a class sets the field with it.
  const ambient =
    keyDecl.getSourceFile().isDeclarationFile ||
    (ts.getCombinedModifierFlags(keyDecl) & ts.ModifierFlags.Ambient) !== 0;
  if (ambient && !(ts.isPropertyDeclaration(decl) && decl.initializer)) return undefined;
  return nameHere(key);
}

/** The fields of `type` whose key is a symbol that the file can name ({@link symbolKey}). */
function symbolFields(ctx: MacroContext, type: ts.Type): DataProperty[] {
  const checker = ctx.typeChecker;
  const out: DataProperty[] = [];
  for (const prop of type.getProperties()) {
    if (unnamedProperty(prop) !== "symbol") continue;
    if (prop.flags & ts.SymbolFlags.Method || isComputedProperty(prop)) continue;
    const key = isBrandField(checker, prop) ? undefined : symbolKey(ctx, prop);
    if (key === undefined) continue;
    // The name is this file's.
    deriveState.scopeDependence++;
    out.push({
      name: `[${key}]`,
      key,
      type: checker.getTypeOfSymbol(prop),
      optional: (prop.flags & ts.SymbolFlags.Optional) !== 0,
      computed: false,
    });
  }
  return out;
}

/** {@link symbolFields} of the product that `meta` describes, which leaves them out. */
function unlistedSymbols(ctx: MacroContext, meta: GenericMeta): DataProperty[] {
  const types = mirrorTypes.get(meta);
  return types ? symbolFields(ctx, types.self) : [];
}

/** Is a value of the union member `variant` handled by its own instance, from scope? */
function hasVariantInstance(
  ctx: MacroContext,
  strategy: GenericDerivation,
  variant: ts.Type,
  members: readonly ts.Type[]
): boolean {
  return (
    strategy.fieldTypeclass !== null &&
    memberInstance(ctx, strategy.fieldTypeclass, variant, members) !== undefined
  );
}

/** Why `strategy` would leave part of the type's values out, if it would. */
function unnamedPartProblem(
  ctx: MacroContext,
  strategy: GenericDerivation,
  meta: GenericMeta,
  types: MirrorTypes
): string | undefined {
  const unhandled = (type: ts.Type, handled: readonly UnnamedPart[] = []) =>
    unnamedPartsOf(ctx, type).find(
      (p) =>
        !handled.includes(p.part) &&
        !(p.part === "open-index" && handled.includes("index")) &&
        !(p.part === "named-symbol" && handled.includes("symbol"))
    )?.reason;
  if (meta.kind === "product") return unhandled(types.self, strategy.handles?.product);
  const members = types.variantTypes ?? [];
  for (const [i, variant] of members.entries()) {
    const reason = unhandled(variant, strategy.handles?.variant);
    if (reason && !hasVariantInstance(ctx, strategy, variant, members)) {
      return `in ${meta.variants?.[i]?.typeName ?? "a member"}, ${reason}`;
    }
  }
  return undefined;
}

/** The fields of `type` that can hold a function that `strategy` has no instance for. */
function functionFieldsIn(
  ctx: MacroContext,
  strategy: GenericDerivation,
  type: ts.Type,
  variant?: string
): NonNullable<DerivationResult["functionFields"]> {
  const checker = ctx.typeChecker;
  return type
    .getProperties()
    .filter((p) => !(p.flags & ts.SymbolFlags.Method) && !isComputedProperty(p))
    .map((p) => ({
      name: unnamedProperty(p) ? checker.symbolToString(p) : p.name,
      type: checker.getTypeOfSymbol(p),
    }))
    .filter((p) => holdsFunction(ctx, p.type) && !strategy.probeField?.(ctx, p.type))
    .map((p) => ({ name: p.name, type: checker.typeToString(p.type), variant }));
}

/** {@link functionFieldsIn} the type, or in the members of the union that have no instance. */
function functionFieldsOf(
  ctx: MacroContext,
  strategy: GenericDerivation,
  meta: GenericMeta,
  types: MirrorTypes
): NonNullable<DerivationResult["functionFields"]> {
  if (meta.kind === "product") return functionFieldsIn(ctx, strategy, types.self);
  const members = types.variantTypes ?? [];
  return members.flatMap((variant, i) => {
    const found = functionFieldsIn(ctx, strategy, variant, meta.variants?.[i]?.typeName);
    return found.length > 0 && !hasVariantInstance(ctx, strategy, variant, members) ? found : [];
  });
}

/** Is a value of `type` a function, or an array of them, `null` and `undefined` aside? */
function holdsFunction(ctx: MacroContext, type: ts.Type, depth = 0): boolean {
  const checker = ctx.typeChecker;
  if (depth > 5) return false;
  if (type.isUnion()) return type.types.some((t) => holdsFunction(ctx, t, depth));
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    return checker
      .getTypeArguments(type as ts.TypeReference)
      .some((t) => holdsFunction(ctx, t, depth + 1));
  }
  return isFunctionType(type) || isLibFunction(ctx, type);
}

/** The lib's `Function`, which has no signature. */
function isLibFunction(ctx: MacroContext, type: ts.Type): boolean {
  return type.symbol?.name === "Function" && isLibType(ctx, type);
}

/**
 * Synthesize a Mirror (GenericMeta) from the TypeChecker.
 *
 * Analogous to how Scala 3 automatically provides Mirror.ProductOf for
 * case classes — no annotation needed, the compiler just knows the structure.
 */
function extractMetaFromSymbol(
  ctx: MacroContext,
  typeName: string,
  typeSymbol: ts.Symbol,
  concreteType?: ts.Type
): GenericMeta | null {
  const typeChecker = ctx.typeChecker;
  const type = concreteType ?? typeChecker.getDeclaredTypeOfSymbol(typeSymbol);

  // Discriminated union (sum type). One that nothing tells apart
  // ({@link unionDiscriminant}) is not derivable —
  // treating it as a product of its common properties would compare only
  // those (e.g. only `kind`) and silently call different values equal.
  if (type.isUnion()) {
    const unionTypes = unionMembers(typeChecker, type);
    const unique = unionDiscriminant(typeChecker, unionTypes);
    const [discriminant, ...otherTags] =
      "problem" in unique ? sharedDiscriminants(typeChecker, unionTypes) : [unique];
    if (!discriminant) return null;

    const variants = unionTypes.map((ut, i) => {
      const tag = discriminant.tags[i];
      // Variant type name — the symbol name when it has one; inline literal
      // variants get a synthesized display name (never referenced as a value).
      const variantTypeName =
        ut.symbol?.name && ut.symbol.name !== "__type" ? ut.symbol.name : `${typeName}_${tag}`;
      return { tag, typeName: variantTypeName };
    });
    const common = dataProperties(ctx, type, false);
    const meta: GenericMeta = {
      kind: "sum" as const,
      discriminant: discriminant.name,
      variants,
      fieldNames: common.map((p) => p.name),
      fieldTypes: common.map((p) => typeChecker.typeToString(p.type)),
    };
    mirrorTypes.set(meta, {
      fieldTypes: common.map((p) => p.type),
      optional: common.map((p) => p.optional),
      variantTypes: [...unionTypes],
      self: type,
      unionProblem: "problem" in unique ? unique.problem : undefined,
      otherTags,
    });
    return meta;
  }

  const props = dataProperties(ctx, type, true);
  // If all properties were methods (no data fields), derivation isn't possible
  if (props.length === 0) return null;

  const meta: GenericMeta = {
    kind: "product",
    fieldNames: props.map((p) => p.name),
    fieldTypes: props.map((p) => typeChecker.typeToString(p.type)),
  };
  mirrorTypes.set(meta, {
    fieldTypes: props.map((p) => p.type),
    optional: props.map((p) => p.optional),
    self: type,
  });
  return meta;
}

// ============================================================================
// Field-level code generation helpers (string codegen: the derivation cache
// stores strings — the auto-derive.ts exception in CLAUDE.md)
// ============================================================================

/** std's typeclasses the built-in strategies look up field instances of. */
const STD_EQ = stdTypeclass("Eq");
const STD_ORD = stdTypeclass("Ord");
const STD_HASH = stdTypeclass("Hash");
const STD_CLONE = stdTypeclass("Clone");
const STD_SHOW = stdTypeclass("Show");
const STD_SEMIGROUP = stdTypeclass("Semigroup");
const STD_MONOID = stdTypeclass("Monoid");

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

/** `a.name`, or `a["content-type"]` for a key that isn't an identifier. */
function access(obj: string, name: string): string {
  return IDENT_RE.test(name) ? `${obj}.${name}` : `${obj}[${JSON.stringify(name)}]`;
}

/** {@link access}, for a field that may have a symbol as its key. */
function accessField(obj: string, field: Pick<DataProperty, "name" | "key">): string {
  return field.key === undefined ? access(obj, field.name) : `${obj}[${field.key}]`;
}

/** An object-literal key: `name` or `"content-type"`. */
function objKey(name: string): string {
  return IDENT_RE.test(name) ? name : JSON.stringify(name);
}

const PRIMITIVE_FLAGS =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.StringLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void;

function isNullish(t: ts.Type): boolean {
  return (t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
}

/** Split `T | null | undefined` into its non-nullish part and whether it was nullable. */
function splitNullable(ctx: MacroContext, t: ts.Type): { base: ts.Type; nullable: boolean } {
  if (t.isUnion() && t.types.some(isNullish)) {
    return { base: ctx.typeChecker.getNonNullableType(t), nullable: true };
  }
  return { base: t, nullable: isNullish(t) };
}

/**
 * Every constituent is a primitive/literal/enum type (`===`-comparable), or a
 * branded primitive. Decided by the checker's type flags, not by name.
 */
function isPrimitiveLike(t: ts.Type): boolean {
  if (t.isUnion()) return t.types.every(isPrimitiveLike);
  return (t.flags & PRIMITIVE_FLAGS) !== 0 || isBrandedPrimitive(t);
}

/** Primitives of one kind, which `<` puts in order, or nothing but `null` and `undefined`. */
function isOrderedPrimitive(t: ts.Type): boolean {
  if (isNullish(t) || t.flags & ts.TypeFlags.Never) return true;
  const kinds = [
    ts.TypeFlags.StringLike,
    ts.TypeFlags.NumberLike,
    ts.TypeFlags.BigIntLike,
    ts.TypeFlags.BooleanLike,
  ];
  const is = (t: ts.Type, kind: ts.TypeFlags): boolean =>
    t.isUnion()
      ? t.types.every((m) => is(m, kind))
      : (t.flags & kind) !== 0 || (t.isIntersection() && t.types.some((m) => is(m, kind)));
  return kinds.some((kind) => is(t, kind));
}

/**
 * A primitive intersected with an object type: a brand
 * (`number & { readonly __brand: "ProductId" }`, typesugar's `Newtype`,
 * `string & {}`). Its values ARE primitives (the object part is phantom), so
 * `===` compares them and a copy is the value itself. Spreading one as an
 * object (`{ ...id }`) would turn the number into `{}`.
 */
function isBrandedPrimitive(t: ts.Type): boolean {
  return t.isIntersection() && t.types.some((m) => (m.flags & PRIMITIVE_FLAGS) !== 0);
}

/** Element type of `T[]` / `Array<T>` / `ReadonlyArray<T>`, if `t` is one. */
function arrayElementType(ctx: MacroContext, t: ts.Type): ts.Type | undefined {
  const name = t.symbol?.name;
  if ((name === "Array" || name === "ReadonlyArray") && (t as ts.TypeReference).target) {
    return ctx.typeChecker.getTypeArguments(t as ts.TypeReference)[0];
  }
  return undefined;
}

/**
 * The declaration of `t` that carries a `@derive(...)`/`@deriving(...)` of
 * the typeclass `tc`, and the name that derive spells it with (its companion
 * is `Type.<that name>`). Each derive's name is resolved at the declaration
 * and compared by identity ({@link sameTypeclassRef}), so `@derive(Equal)`
 * with `import { Eq as Equal }` derives std's Eq, and a same-named typeclass
 * of another module does not.
 */
function declaresDerive(
  ctx: MacroContext,
  t: ts.Type,
  tc: TypeclassRef
): { decl: ts.Declaration; member: string } | undefined {
  const sym = t.aliasSymbol ?? t.symbol;
  for (const d of sym?.declarations ?? []) {
    if (
      !ts.isInterfaceDeclaration(d) &&
      !ts.isClassDeclaration(d) &&
      !ts.isTypeAliasDeclaration(d)
    ) {
      continue;
    }
    const derived = derivedTypeclassesOf(ctx.typeChecker, d, ctx.program, (name, e) =>
      ctx.reportWarning(
        ctx.sourceFile,
        `derive: couldn't resolve the typeclass '${name}' of a @derive on ` +
          `${sym?.name ?? "a field type"} with the type checker ` +
          `(${e instanceof Error ? e.message : String(e)}); its companion is not used.`
      )
    ).find((x) => sameTypeclassRef(x.typeclass, tc));
    if (derived) return { decl: d, member: derived.name };
  }
  return undefined;
}

/** Is `name` bound in `sf` as a VALUE import (not `import type`)? */
function valueImportOf(sf: ts.SourceFile, name: string): boolean {
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || stmt.importClause.isTypeOnly) {
      continue;
    }
    const nb = stmt.importClause.namedBindings;
    if (
      nb &&
      ts.isNamedImports(nb) &&
      nb.elements.some((e) => !e.isTypeOnly && e.name.text === name)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The name by which `ctx.sourceFile` can reach the companion of the type
 * `symbol`: its own if the file declares it, or that of a value import of it.
 * Types are compared by symbol: the file may use the name for another type.
 */
function valueNameOf(ctx: MacroContext, symbol: ts.Symbol): string | undefined {
  const { typeChecker: checker, sourceFile: sf } = ctx;
  const isType = (d: ts.Node) =>
    ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d);
  const here = (symbol.declarations ?? [])
    .filter(isType)
    .filter((d) => d.getSourceFile().fileName === sf.fileName);
  if (here.length > 0) {
    // The symbol of an `export default` is named `default`.
    const name = here[0].name?.text;
    // One in a namespace may have the name of another at the top of the file.
    const top = sf.statements.filter(isType).find((s) => s.name?.text === name);
    return !top || here.some((d) => d.pos === top.pos) ? name : undefined;
  }
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || stmt.importClause.isTypeOnly) {
      continue;
    }
    const named = stmt.importClause.namedBindings;
    if (!named || !ts.isNamedImports(named) || isSyntheticNode(named)) continue;
    for (const e of named.elements) {
      const local = e.isTypeOnly ? undefined : checker.getSymbolAtLocation(e.name);
      if (!local || !(local.flags & ts.SymbolFlags.Alias)) continue;
      if (checker.getAliasedSymbol(local) === symbol) return e.name.text;
    }
  }
  return undefined;
}

/**
 * Code text referencing an instance of `tc` for the (non-nullish) type `t`,
 * as seen from `ctx.sourceFile`: an in-scope `@impl`/`@instance` value
 * (imported on demand for a module-scan hit), or the `Type.TC` companion of
 * a `@derive(TC)` type that is declared in this file or value-imported into
 * it. Returns undefined when nothing suitable is in scope.
 */
function fieldInstanceRef(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  /** Only check availability: no import is injected, scope use not recorded. */
  probe = false,
  /** Look up `t` as written, `null`/`undefined` included (default: its non-nullish part). */
  exact = false
): string | undefined {
  return fieldInstance(ctx, tc, t, probe, exact)?.ref;
}

/** What {@link fieldInstance} found. */
interface FieldInstance {
  readonly ref: string;
  /** The file of the derive that made the instance, if one did. */
  readonly derivedIn?: ts.SourceFile;
  /** What declares it: the type, for a companion. */
  readonly origin?: ts.Node;
  /** The type it is declared for, if that isn't the type asked for. */
  readonly otherType?: ts.Type;
}

/** {@link fieldInstanceRef}, with where the instance comes from. */
function fieldInstance(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  probe = false,
  exact = false
): FieldInstance | undefined {
  const base = exact ? t : splitNullable(ctx, t).base;
  const companion = (): FieldInstance | undefined => {
    const derive = declaresDerive(ctx, base, fieldTypeclassRef(tc));
    const symbol = base.aliasSymbol ?? base.symbol;
    const name = derive && symbol && valueNameOf(ctx, symbol);
    if (!name || !IDENT_RE.test(name)) return undefined;
    if (!probe) deriveState.scopeDependence++;
    const { decl, member } = derive;
    return { ref: `${name}.${member}`, derivedIn: decl.getSourceFile(), origin: decl };
  };
  try {
    const r = resolveInstance(ctx, fieldTypeclassRef(tc), base);
    if (r && r.kind === "resolved") {
      const { origin, declaredFor } = r;
      const failed = scanWarnings(ctx);
      const other =
        declaredFor !== undefined &&
        servesAnotherType(ctx.typeChecker, base, declaredFor, failed) &&
        !isDefaultInstantiation(ctx.typeChecker, base, declaredFor, failed);
      // The type's own derive wins, also while it hasn't been expanded.
      const own = other ? companion() : undefined;
      if (own) return own;
      const from = {
        origin: origin ?? declaresDerive(ctx, declaredFor ?? base, fieldTypeclassRef(tc))?.decl,
        derivedIn:
          origin && ts.isVariableDeclaration(origin) && !derivedCallOf(origin)
            ? undefined
            : (origin ?? ctx.sourceFile).getSourceFile(),
        otherType: other ? declaredFor : undefined,
      };
      if (probe) return { ref: r.localName ?? r.exportName, ...from };
      deriveState.scopeDependence++;
      return { ref: printRef(buildInstanceReference(ctx, r)), ...from };
    }
  } catch (e) {
    ctx.reportWarning(
      ctx.sourceFile,
      `derive: instance lookup for ${tc.name}<${ctx.typeChecker.typeToString(base)}> failed ` +
        `(${e instanceof Error ? e.message : String(e)}); trying the @derive companion instead.`
    );
  }
  return companion();
}

function printRef(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return `${printRef(e.expression)}.${e.name.text}`;
  return ts
    .createPrinter()
    .printNode(ts.EmitHint.Expression, e, ts.createSourceFile("", "", ts.ScriptTarget.Latest));
}

/**
 * Equality expression for two field values `x`/`y` of type `t` — inlined
 * `===` for primitives, element-wise for arrays, an in-scope Eq instance
 * otherwise; nullable values are guarded. Returns null when no Eq is
 * available.
 */
function eqExpr(
  ctx: MacroContext,
  t: ts.Type,
  x: string,
  y: string,
  /** Only check that a comparison can be built: no import injected. */
  probe = false
): string | null {
  const { base, nullable } = splitNullable(ctx, t);
  if (isPrimitiveLike(t)) return `${x} === ${y}`;
  // An instance for the type as written, null included (`Eq<GeoJsonProperties>`
  // for `{ [k: string]: any } | null`), compares it whole.
  if (nullable && !arrayLikeElementTypes(ctx, base)) {
    const exact = fieldInstanceRef(ctx, STD_EQ, t, probe, true);
    if (exact) return `${exact}.equals(${x}, ${y})`;
  }
  let inner: string | null;
  const elems = arrayLikeElementTypes(ctx, base);
  if (elems) {
    // Arrays, tuples, and unions of them (GeoJSON's BBox): same length, and
    // equal element by element. Elements of several types are all compared
    // by one expression, so they must all be primitive.
    const elem = elems.length === 1 ? elems[0] : undefined;
    // Inside the callback, TypeScript no longer narrows a nullable `y` by the
    // `!= null` guard around it.
    const yi = `${nullable ? `${y}!` : y}[__i${deriveState.lambdaDepth}]`;
    const d = deriveState.lambdaDepth++;
    try {
      const e = elem
        ? eqExpr(ctx, elem, `__e${d}`, yi, probe)
        : elems.every(isPrimitiveLike)
          ? `__e${d} === ${yi}`
          : null;
      inner =
        e === null
          ? null
          : `(${x}.length === ${y}.length && ${x}.every((__e${d}, __i${d}) => ${e}))`;
    } finally {
      deriveState.lambdaDepth--;
    }
  } else if (isPrimitiveLike(base)) {
    inner = `${x} === ${y}`;
  } else {
    const ref = fieldInstanceRef(ctx, STD_EQ, base, probe);
    inner = ref ? `${ref}.equals(${x}, ${y})` : null;
  }
  if (inner === null) return null;
  return nullable ? `(${x} === ${y} || (${x} != null && ${y} != null && ${inner}))` : inner;
}

/**
 * The element types of an array, a tuple, or a union of arrays and tuples
 * (distinct types, in order), or undefined when `t` is none of these.
 */
function arrayLikeElementTypes(ctx: MacroContext, t: ts.Type): ts.Type[] | undefined {
  const members = t.isUnion() ? t.types : [t];
  const out: ts.Type[] = [];
  for (const m of members) {
    const elem = arrayElementType(ctx, m);
    const elems = elem
      ? [elem]
      : ctx.typeChecker.isTupleType(m)
        ? ctx.typeChecker.getTypeArguments(m as ts.TypeReference)
        : undefined;
    if (!elems) return undefined;
    for (const e of elems) if (!out.includes(e)) out.push(e);
  }
  return out.length > 0 ? out : undefined;
}

/** String fallback (a GenericMeta without ts.Types: a strategy called directly). */
function stripNullableText(ft: string): string {
  return ft
    .replace(/\s*\|\s*null\s*/g, "")
    .replace(/\s*null\s*\|\s*/g, "")
    .replace(/\s*\|\s*undefined\s*/g, "")
    .replace(/\s*undefined\s*\|\s*/g, "")
    .trim();
}

const PRIMITIVE_NAMES = new Set([
  "number",
  "string",
  "boolean",
  "bigint",
  "symbol",
  "null",
  "undefined",
]);

/** Field equality from a type STRING (a GenericMeta without ts.Types) — primitives/arrays only. */
function eqExprFromText(ft: string, x: string, y: string): string | null {
  const stripped = stripNullableText(ft);
  if (PRIMITIVE_NAMES.has(stripped)) return `${x} === ${y}`;
  const m =
    /^(?:readonly\s+)?(.+)\[\]$/.exec(stripped) ?? /^(?:Readonly)?Array<(.+)>$/.exec(stripped);
  if (m) {
    const d = deriveState.lambdaDepth++;
    try {
      const e = eqExprFromText(m[1].trim(), `__e${d}`, `${y}[__i${d}]`);
      if (e === null) return null;
      const inner = `(${x}.length === ${y}.length && ${x}.every((__e${d}, __i${d}) => ${e}))`;
      return stripped === ft.trim()
        ? inner
        : `(${x} === ${y} || (${x} != null && ${y} != null && ${inner}))`;
    } finally {
      deriveState.lambdaDepth--;
    }
  }
  return null;
}

/** Per-field equality, preferring the mirror's ts.Types. */
function fieldEq(
  ctx: MacroContext,
  meta: GenericMeta,
  i: number,
  name: string,
  types: ts.Type[] | undefined
): string | null {
  const x = access("a", name);
  const y = access("b", name);
  if (types) return eqExpr(ctx, types[i], x, y);
  return eqExprFromText(meta.fieldTypes![i], x, y);
}

/** Data fields of a sum variant, excluding the discriminant. */
function variantFields(ctx: MacroContext, vt: ts.Type, discriminant: string): DataProperty[] {
  return [
    ...dataProperties(ctx, vt, false).filter((p) => p.name !== discriminant),
    ...symbolFields(ctx, vt),
  ];
}

/** `fields` in the order `like` has them: members alike but for that need the same code. */
function inOrderOf<F extends { readonly name: string }>(
  fields: readonly F[],
  like: readonly { readonly name: string }[]
): F[] {
  const place = new Map(like.map((f, i) => [f.name, i]));
  const at = (f: F): number => place.get(f.name) ?? like.length;
  return [...fields].sort((a, b) => at(a) - at(b));
}

/** The first of the union's `types` that has the same tag as the one at `index`. */
function firstAlike(meta: GenericMeta, types: readonly ts.Type[], index: number): ts.Type {
  return types[meta.variants!.findIndex((v) => v.tag === meta.variants![index].tag)];
}

/**
 * The fields of `t` that a derive reads: no methods, and none that a class
 * computes.
 */
function readFields(t: ts.Type): ReadonlyMap<ts.__String, ts.Symbol> {
  return new Map(
    t
      .getProperties()
      .filter((p) => !(p.flags & ts.SymbolFlags.Method) && !isComputedProperty(p))
      .map((p) => [p.escapedName, p])
  );
}

/** The element types of two arrays, or of two tuples of one length, in pairs. */
function elementPairs(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type
): ReadonlyArray<readonly [ts.Type, ts.Type]> | undefined {
  if (!(checker.isArrayType(a) && checker.isArrayType(b))) {
    if (!checker.isTupleType(a) || !checker.isTupleType(b)) return undefined;
    const flags = (t: ts.Type) => ((t as ts.TypeReference).target as ts.TupleType).elementFlags;
    if (flags(a).join() !== flags(b).join()) return undefined;
  }
  const ofB = checker.getTypeArguments(b as ts.TypeReference);
  return checker.getTypeArguments(a as ts.TypeReference).map((t, i) => [t, ofB[i]] as const);
}

/** The type arguments of an interface's or a class's instantiation. */
function typeArgumentsOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] {
  const reference = ((t as ts.ObjectType).objectFlags ?? 0) & ts.ObjectFlags.Reference;
  return reference ? checker.getTypeArguments(t as ts.TypeReference) : [];
}

/** The type arguments `t` was made with, by its alias if it has one. */
function argumentsOf(checker: ts.TypeChecker, t: ts.Type): readonly ts.Type[] {
  return t.aliasSymbol ? (t.aliasTypeArguments ?? []) : typeArgumentsOf(checker, t);
}

/** Is `part` written in `t`: `t` itself, or in its arguments, members, or fields if it is a literal without a name? */
function holds(
  checker: ts.TypeChecker,
  t: ts.Type,
  part: ts.Type,
  seen = new Set<ts.Type>()
): boolean {
  if (t === part) return true;
  // A literal may contain ever larger types too.
  if (seen.has(t) || seen.size > 200) return false;
  seen.add(t);
  const inside = (ts: readonly ts.Type[]) => ts.some((x) => holds(checker, x, part, seen));
  const args = argumentsOf(checker, t);
  if (args.length > 0) return inside(args);
  // What a name without arguments stands for never grows.
  if (t.aliasSymbol) return false;
  if (t.isUnionOrIntersection()) return inside(t.types);
  const literal = ((t as ts.ObjectType).objectFlags ?? 0) & ts.ObjectFlags.Anonymous;
  return literal !== 0 && inside(t.getProperties().map((p) => checker.getTypeOfSymbol(p)));
}

/** Is `inner` made with something larger that contains what `outer` was made with, as `Tree<T[]>` in `Tree<T>`? */
function growsFrom(checker: ts.TypeChecker, outer: ts.Type, inner: ts.Type): boolean {
  if ((outer.aliasSymbol ?? outer.symbol) !== (inner.aliasSymbol ?? inner.symbol)) return false;
  const before = argumentsOf(checker, outer);
  return argumentsOf(checker, inner).some((t) =>
    before.some((x) => t !== x && holds(checker, t, x))
  );
}

/** Two types to compare, each as seen from a file where that matters. */
interface Pair {
  readonly a: ts.Type;
  readonly b: ts.Type;
  readonly fileA?: ts.SourceFile;
  readonly fileB?: ts.SourceFile;
  /** The pair that this one is a part of. */
  readonly of?: Pair;
}

/** The pairs met so far, by their first type. */
type Pairs = Map<ts.Type, Pair[]>;

function hasPair(pairs: Pairs, p: Pair): boolean {
  const others = pairs.get(p.a);
  return !!others?.some((o) => o.b === p.b && o.fileA === p.fileA && o.fileB === p.fileB);
}

function addPair(pairs: Pairs, p: Pair): void {
  const others = pairs.get(p.a);
  if (others) others.push(p);
  else pairs.set(p.a, [p]);
}

/** The state of an {@link everyPair}. */
interface Comparison {
  /** Compared, or being compared: a recursive type meets itself here. */
  readonly met: Pairs;
  /** Known to fail, whatever else holds. */
  readonly failed: Pairs;
  /** What met the pair that this comparison is about. */
  readonly outer?: Comparison;
  readonly depth: number;
  readonly total: { pairs: number };
}

/** How often a type may grow from the ones that contain it before it is taken as compared. */
const MAX_GROWTH = 3;
/** Pairs compared, and choices between a union's members inside each other, before the answer is no. */
const MAX_PAIRS = 10_000;
const MAX_CHOICES = 100;

/** A type can contain larger instantiations of itself without end: a few of them stand for the rest. */
function isOutgrown(checker: ts.TypeChecker, p: Pair): boolean {
  let grown = 0;
  for (let q = p.of; q && grown < MAX_GROWTH; q = q.of) {
    if (growsFrom(checker, q.a, p.a) && growsFrom(checker, q.b, p.b)) grown++;
  }
  return grown >= MAX_GROWTH;
}

/**
 * Does each of `first` pass `partsOf`, and each pair that it returns as a part? It
 * returns undefined for one that fails. Pairs wait in a queue: a schema's types
 * can lie deeper inside each other than the stack.
 */
function everyPair(
  checker: ts.TypeChecker,
  first: readonly Pair[],
  partsOf: (p: Pair, now: Comparison) => readonly Pair[] | undefined,
  outer?: Comparison
): boolean {
  const now: Comparison = {
    met: new Map(),
    failed: outer?.failed ?? new Map(),
    outer,
    depth: (outer?.depth ?? 0) + 1,
    total: outer?.total ?? { pairs: 0 },
  };
  const isMet = (p: Pair) => {
    for (let c: Comparison | undefined = now; c; c = c.outer) if (hasPair(c.met, p)) return true;
    return false;
  };
  const passes = (p: Pair, queue: Pair[]): boolean => {
    if (hasPair(now.failed, p)) return false;
    if (isMet(p) || isOutgrown(checker, p)) return true;
    if (++now.total.pairs > MAX_PAIRS || now.depth > MAX_CHOICES) return false;
    addPair(now.met, p);
    const parts = partsOf(p, now);
    if (parts) queue.push(...parts.map((part) => ({ ...part, of: p })));
    return parts !== undefined;
  };
  const queue = [...first];
  for (const p of queue) {
    if (passes(p, queue)) continue;
    if (first.length === 1) addPair(now.failed, first[0]);
    return false;
  }
  if (outer) for (const pairs of now.met.values()) for (const p of pairs) addPair(outer.met, p);
  return true;
}

/** Does code for `own` read every field of `value`, a type that values of `own` pass for? */
function readsAll(ctx: MacroContext, own: ts.Type, value: ts.Type): boolean {
  const checker = ctx.typeChecker;
  const partsOf = (pair: Pair, now: Comparison): readonly Pair[] | undefined => {
    const { a: own, b: value } = pair;
    if (own === value || isPrimitiveLike(value)) return [];
    if (value.isUnion()) return value.types.map((b) => ({ a: own, b }));
    if (own.isUnion()) {
      // Only the code for the members that `value` can be reads it.
      const could = own.types.filter((t) => checker.isTypeAssignableTo(value, t));
      const parts = (could.length > 0 ? could : own.types).map((a) => ({ a, b: value }));
      if (could.length < 2) return parts;
      const reads = (p: Pair) => everyPair(checker, [{ ...p, of: pair }], partsOf, now);
      return parts.some(reads) ? [] : undefined;
    }
    const elements = elementPairs(checker, own, value);
    if (elements) return elements.map(([a, b]) => ({ a, b }));
    if (isLibType(ctx, value)) {
      // What a `Map` or a `Set` holds is in its type arguments.
      const [held, given] = [typeArgumentsOf(checker, own), typeArgumentsOf(checker, value)];
      return held.length === given.length ? held.map((a, i) => ({ a, b: given[i] })) : [];
    }
    const indexed = (t: ts.Type) => checker.getIndexInfosOfType(t).length > 0;
    if (indexed(value) && !indexed(own)) return undefined;
    const read = readFields(own);
    const parts: Pair[] = [];
    for (const [name, field] of readFields(value)) {
      const same = read.get(name);
      if (!same) return undefined;
      parts.push({ a: checker.getTypeOfSymbol(same), b: checker.getTypeOfSymbol(field) });
    }
    return parts;
  };
  return everyPair(checker, [{ a: own, b: value }], partsOf);
}

/**
 * The instance in scope for one of a union's `members`. The resolver also
 * finds one declared for another type that values can pass between. That one
 * serves only if it reads every field of the member, and never for `Clone`,
 * because it makes a value of its own type. One that a derive made for a
 * union serves a larger union only: the two would call each other.
 */
function memberInstance(
  ctx: MacroContext,
  tc: TypeclassKey,
  member: ts.Type,
  members: readonly ts.Type[]
): FieldInstance | undefined {
  const found = fieldInstance(ctx, tc, member, true);
  const other = found?.otherType;
  if (!other) return found;
  if (tc === STD_CLONE) return undefined;
  if (other.isUnion() && found.derivedIn) {
    const smaller = other.types.length < members.length;
    if (!smaller || !other.types.every((t) => members.includes(t))) return undefined;
  }
  return readsAll(ctx, other, member) ? found : undefined;
}

/**
 * The reference to a union's member's instance. Members that share a tag can't
 * call two instances: they all call the first that a derive made for one of
 * them, when derived code is the same for each of them.
 */
function memberInstanceRef(
  ctx: MacroContext,
  tc: TypeclassKey,
  meta: GenericMeta,
  types: readonly ts.Type[],
  index: number
): string | undefined {
  const { tag } = meta.variants![index];
  const alike = types.filter((_, i) => meta.variants![i].tag === tag);
  const instances = alike.map((t) => memberInstance(ctx, tc, t, types));
  const first = instances.findIndex((i) => i !== undefined);
  if (first < 0) return undefined;
  // One written by hand may do anything.
  const derived = instances.every((i) => !i || i.derivedIn);
  const fileOf = (i: number) => instances[i]?.derivedIn ?? ctx.sourceFile;
  const same =
    derived &&
    alike.every((t, i) => sameFields(ctx, tc, t, fileOf(i), alike[first], fileOf(first)));
  const own = same ? first : alike.indexOf(types[index]);
  return instances[own] && fieldInstanceRef(ctx, tc, alike[own]);
}

/**
 * Do `a`, derived in `fileA`, and `b`, derived in `fileB`, have the same
 * fields, so that code for one is right for the other?
 */
function sameFields(
  ctx: MacroContext,
  tc: TypeclassKey,
  a: ts.Type,
  fileA: ts.SourceFile,
  b: ts.Type,
  fileB: ts.SourceFile
): boolean {
  const checker = ctx.typeChecker;
  // An instance for a field is looked up from the file of the derive.
  const instanceIn = (file: ts.SourceFile, t: ts.Type) => {
    const there = contextIn(ctx, file);
    return fieldInstance(there, tc, t, true, true) ?? fieldInstance(there, tc, t, true);
  };
  /** The pairs of the types of the fields, or undefined if one has a field that the other lacks. */
  const fieldsOf = (
    a: ts.Type,
    fileA: ts.SourceFile,
    b: ts.Type,
    fileB: ts.SourceFile
  ): readonly Pair[] | undefined => {
    const [ofA, ofB] = [readFields(a), readFields(b)];
    if (ofA.size !== ofB.size) return undefined;
    const pairs: Pair[] = [];
    for (const [name, x] of ofA) {
      const y = ofB.get(name);
      if (!y) return undefined;
      const [tx, ty] = [checker.getTypeOfSymbol(x), checker.getTypeOfSymbol(y)];
      // Without `undefined` in its type, code for a required field takes no absent one.
      const optional = ((x.flags ^ y.flags) & ts.SymbolFlags.Optional) !== 0;
      const takesNone = splitNullable(ctx, tx).nullable || (tc === STD_EQ && isPrimitiveLike(tx));
      if (optional && !takesNone) return undefined;
      pairs.push({ a: tx, b: ty, fileA, fileB });
    }
    return pairs;
  };
  const partsOf = (pair: Pair): readonly Pair[] | undefined => {
    const { a: x, b: y } = pair;
    const [fileA, fileB] = [pair.fileA!, pair.fileB!];
    const allIf = (same: boolean) => (same ? [] : undefined);
    // `Eq` compares every primitive with `===`.
    if (isPrimitiveLike(x) && isPrimitiveLike(y)) return allIf(x === y || tc === STD_EQ);
    if (x === y && fileA === fileB) return [];
    const [p, q] = [splitNullable(ctx, x), splitNullable(ctx, y)];
    if (p.nullable !== q.nullable) return undefined;
    const [ofX, ofY] = [instanceIn(fileA, x), instanceIn(fileB, y)];
    if (ofX && ofY) {
      if (ofX.origin && ofX.origin === ofY.origin) return [];
      if (!ofX.derivedIn || !ofY.derivedIn || ofX.otherType || ofY.otherType) return undefined;
      if (p.base.isUnion() || q.base.isUnion()) return undefined;
      return fieldsOf(p.base, ofX.derivedIn, q.base, ofY.derivedIn);
    }
    // A declaration file doesn't say which instances its derives used, so its
    // fields are taken by their types. It can't have used one that is written
    // by hand in a source file.
    const known = ofX ?? ofY;
    if (known) {
      const byHand = !known.derivedIn && known.origin?.getSourceFile().isDeclarationFile === false;
      return allIf(x === y && !byHand && (ofX ? fileB : fileA).isDeclarationFile);
    }
    if (x === y && x.isUnion()) return x.types.map((t) => ({ a: t, b: t, fileA, fileB }));
    const elements = elementPairs(checker, p.base, q.base);
    return elements ? elements.map(([a, b]) => ({ a, b, fileA, fileB })) : allIf(x === y);
  };
  const fields = fieldsOf(a, fileA, b, fileB);
  return fields !== undefined && everyPair(checker, fields, partsOf);
}

/**
 * The `case`s of a sum derivation, one per tag, from the code for each member
 * after its `case …:`. Members that share a tag must have the same code.
 */
function casesByTag(
  ctx: MacroContext,
  meta: GenericMeta,
  types: readonly ts.Type[],
  codes: readonly string[]
): string {
  const { discriminant = "", variants = [] } = meta;
  const first = new Map<string, number>();
  variants.forEach(({ tag }, i) => {
    const other = first.get(tag);
    if (other === undefined) {
      first.set(tag, i);
    } else if (codes[i] !== codes[other]) {
      const problem = sameTag(ctx.typeChecker, discriminant, tag, types[other], types[i], true);
      throw new DerivationRefused(problem, problem);
    }
  });
  return [...first].map(([tag, i]) => `case ${JSON.stringify(tag)}: ${codes[i]}`).join(" ");
}

/** Each tag once, for a derivation whose code for a member depends on nothing but its tag. */
function tagsOf(meta: GenericMeta): string[] {
  return [...new Set(meta.variants?.map((v) => v.tag))];
}

/** Combine expression for Semigroup/Monoid fields. */
function combineExpr(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  x: string,
  y: string,
  /** Only check that a combination can be built: no import injected. */
  probe = false
): string | null {
  const { base, nullable } = splitNullable(ctx, t);
  let inner: string | null;
  if (base.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) inner = `${x} + ${y}`;
  else if (base.flags & ts.TypeFlags.StringLike) inner = `${x} + ${y}`;
  else if (base.flags & ts.TypeFlags.BooleanLike) inner = `(${x} && ${y})`;
  else if (arrayElementType(ctx, base)) inner = `[...${x}, ...${y}]`;
  else {
    const ref = fieldInstanceRef(ctx, tc, base, probe);
    inner = ref ? `${ref}.combine(${x}, ${y})` : null;
  }
  if (inner === null) return null;
  return nullable ? `(${x} == null ? ${y} : ${y} == null ? ${x} : ${inner})` : inner;
}

function combineExprFromText(ft: string, x: string, y: string): string | null {
  const stripped = stripNullableText(ft);
  let inner: string | null = null;
  if (stripped === "number" || stripped === "string" || stripped === "bigint")
    inner = `${x} + ${y}`;
  else if (stripped === "boolean") inner = `(${x} && ${y})`;
  else if (stripped.endsWith("[]") || /^(?:Readonly)?Array</.test(stripped))
    inner = `[...${x}, ...${y}]`;
  if (inner === null) return null;
  return stripped === ft.trim() ? inner : `(${x} == null ? ${y} : ${y} == null ? ${x} : ${inner})`;
}

function emptyExpr(ctx: MacroContext, t: ts.Type, probe = false): string | null {
  const { base, nullable } = splitNullable(ctx, t);
  if (nullable) return "undefined";
  if (base.flags & ts.TypeFlags.NumberLike) return "0";
  if (base.flags & ts.TypeFlags.BigIntLike) return "0n";
  if (base.flags & ts.TypeFlags.StringLike) return '""';
  if (base.flags & ts.TypeFlags.BooleanLike) return "true";
  if (arrayElementType(ctx, base)) return "[]";
  const ref = fieldInstanceRef(ctx, STD_MONOID, base, probe);
  return ref ? `${ref}.empty()` : null;
}

function emptyExprFromText(ft: string): string | null {
  const stripped = stripNullableText(ft);
  if (stripped !== ft.trim()) return "undefined";
  if (stripped === "number") return "0";
  if (stripped === "bigint") return "0n";
  if (stripped === "string") return '""';
  if (stripped === "boolean") return "true";
  if (stripped.endsWith("[]") || /^(?:Readonly)?Array</.test(stripped)) return "[]";
  return null;
}

// ============================================================================
// Built-in Derivation Strategies
// ============================================================================

/**
 * Helper to check if a type string represents a type with a known primitive
 * instance for a given typeclass.
 */
export function makePrimitiveChecker(
  primitiveTypes: ReadonlySet<string>
): (fieldType: string) => boolean {
  return function hasInstance(fieldType: string): boolean {
    // Strip nullable/optional wrappers
    const stripped = fieldType
      .replace(/\s*\|\s*null\s*/g, "")
      .replace(/\s*null\s*\|\s*/g, "")
      .replace(/\s*\|\s*undefined\s*/g, "")
      .replace(/\s*undefined\s*\|\s*/g, "")
      .trim();

    // Array types: check inner
    if (stripped.endsWith("[]")) {
      return hasInstance(stripped.slice(0, -2).trim());
    }
    if (stripped.startsWith("Array<") && stripped.endsWith(">")) {
      return hasInstance(stripped.slice(6, -1).trim());
    }

    return primitiveTypes.has(stripped);
  };
}

// Show derivation via Generic
registerBuiltinDerivation("Show", {
  typeclassName: "Show",
  fieldTypeclass: STD_SHOW,
  sharesTags: true,
  // A union's member is shown whole, with JSON.stringify, which leaves symbol keys out.
  handles: { product: ["named-symbol", "call"], variant: ["index"] },

  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean", "bigint"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;

    const parts = meta.fieldNames.map((name, i) => {
      const showExpr = showFieldExpr(meta.fieldTypes![i], access("a", name));
      if (!showExpr) return null;
      return `\`${name} = \${${showExpr}}\``;
    });

    for (const f of unlistedSymbols(ctx, meta)) {
      const e = showFieldExpr(ctx.typeChecker.typeToString(f.type), accessField("a", f));
      parts.push(e && `\`${f.name} = \${${e}}\``);
    }

    if (parts.some((p) => p === null)) return null;

    return `({ show: (a: ${typeName}) => \`${typeName}(\${[${parts.join(", ")}].join(", ")})\` })`;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;

    const cases = tagsOf(meta)
      .map((tag) => `case ${JSON.stringify(tag)}: return \`${tag}(\${JSON.stringify(a)})\``)
      .join("; ");

    return `({ show: (a: ${typeName}) => { switch (${access("(a as any)", meta.discriminant)}) { ${cases}; default: return String(a) } } })`;
  },
});

// Eq derivation via Generic
registerBuiltinDerivation("Eq", {
  typeclassName: "Eq",
  fieldTypeclass: STD_EQ,
  rejectsFunctionFields: true,
  handles: { product: ["named-symbol"], variant: ["named-symbol"] },
  probeField: (ctx, t) => eqExpr(ctx, t, "a", "b", true) !== null,
  probesSumFields: true,
  sharesTags: true,

  hasFieldInstance: makePrimitiveChecker(
    new Set(["number", "string", "boolean", "bigint", "symbol", "null", "undefined"])
  ),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);

    const checks: string[] = [];
    for (let i = 0; i < meta.fieldNames.length; i++) {
      const c = fieldEq(ctx, meta, i, meta.fieldNames[i], types?.fieldTypes);
      if (c === null) return null;
      checks.push(c);
    }
    for (const f of [...unlistedFunctions(ctx, meta), ...unlistedSymbols(ctx, meta)]) {
      const c = eqExpr(ctx, f.type, accessField("a", f), accessField("b", f));
      if (c === null) return null;
      checks.push(c);
    }

    const body = checks.length > 0 ? checks.join(" && ") : "true";
    return `({ equals: (a: ${typeName}, b: ${typeName}): boolean => ${body}, notEquals: (a: ${typeName}, b: ${typeName}): boolean => !(${body}) })`;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const variantTypes = mirrorTypes.get(meta)?.variantTypes;
    if (!variantTypes) return null;
    const disc = meta.discriminant;

    const cases: string[] = [];
    for (let vi = 0; vi < meta.variants.length; vi++) {
      const v = meta.variants[vi];
      const vt = variantTypes[vi];
      // An Eq instance for the variant type in scope wins; otherwise compare
      // the variant's fields inline (no per-variant companion is generated).
      const ref = memberInstanceRef(ctx, STD_EQ, meta, variantTypes, vi);
      if (ref) {
        cases.push(`return ${ref}.equals(a as any, b as any);`);
        continue;
      }
      // The variant's fields, through locals of the variant's type, so each
      // comparison is type-checked (and array callbacks are typed).
      const fieldsOf = (t: ts.Type) => [
        ...variantFields(ctx, t, disc),
        ...functionProperties(ctx, t),
      ];
      const fields = inOrderOf(fieldsOf(vt), fieldsOf(firstAlike(meta, variantTypes, vi)));
      const checks: string[] = [];
      for (const f of fields) {
        const c = eqExpr(ctx, f.type, accessField("__a", f), accessField("__b", f));
        if (c === null) return null;
        checks.push(c);
      }
      cases.push(
        checks.length === 0
          ? `return true;`
          : `{ const __a = a as Extract<${typeName}, { ${objKey(disc)}: ${JSON.stringify(v.tag)} }>; ` +
              `const __b = b as typeof __a; return ${checks.join(" && ")}; }`
      );
    }

    const tagA = access("(a as any)", disc);
    const tagB = access("(b as any)", disc);
    return `(() => { const equals = (a: ${typeName}, b: ${typeName}): boolean => { if (${tagA} !== ${tagB}) return false; switch (${tagA}) { ${casesByTag(ctx, meta, variantTypes, cases)} default: return false; } }; return { equals, notEquals: (a: ${typeName}, b: ${typeName}): boolean => !equals(a, b) }; })()`;
  },
});

// Ord derivation via Generic (lexicographic)
registerBuiltinDerivation("Ord", {
  typeclassName: "Ord",
  fieldTypeclass: STD_ORD,
  dependsOn: [STD_EQ],
  rejectsFunctionFields: true,
  handles: { product: ["named-symbol"], variant: ["named-symbol"] },

  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean", "bigint"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);
    const fields = meta.fieldNames.map((name, i) => ({
      name,
      shape: types
        ? maybeAbsent(ordShape(ctx, types.fieldTypes[i]), types.optional[i])
        : ordShapeFromText(meta.fieldTypes![i]),
    }));
    const symbols = unlistedSymbols(ctx, meta).map((f) => ordField(ctx, f));
    return ordFromCompare(typeName, `${lexCompare([...fields, ...symbols], "a", "b")} return 0;`);
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const types = mirrorTypes.get(meta);
    const variantTypes = types?.variantTypes;
    if (!types || !variantTypes) return null;
    const unwritten = types.self.isUnion() ? unwrittenMembers(ctx.typeChecker, types.self) : [];
    if (unwritten.length > 0) {
      const names = unwritten.map((t) => ctx.typeChecker.typeToString(t)).join(", ");
      throw new DerivationRefused(
        `Ord puts a union's members in the order they are written, and no declaration writes ` +
          `one for ${names}. Write the union as a type of its own (\`type T = A | B\`) and ` +
          `derive Ord for that type.`
      );
    }
    const disc = meta.discriminant;
    const tagOrder = meta.variants.map((v, i) => `${JSON.stringify(v.tag)}: ${i}`).join(", ");
    const cases: string[] = [];
    for (let vi = 0; vi < meta.variants.length; vi++) {
      const v = meta.variants[vi];
      const vt = variantTypes[vi];
      const ref =
        memberInstance(ctx, STD_ORD, vt, variantTypes) && fieldInstanceRef(ctx, STD_ORD, vt);
      if (ref) {
        cases.push(`case ${JSON.stringify(v.tag)}: return ${ref}.compare(a as any, b as any)`);
        continue;
      }
      const fields = variantFields(ctx, vt, disc);
      const unordered = fields.find((f) => !isOrderedPrimitive(splitNullable(ctx, f.type).base));
      if (unordered) {
        throw new DerivationRefused(
          `Ord can't order the values of field '${unordered.name}' of ${v.typeName}, whose type ` +
            `is ${ctx.typeChecker.typeToString(unordered.type)}`
        );
      }
      cases.push(
        `case ${JSON.stringify(v.tag)}: { ${lexCompare(
          fields.map((f) => ordField(ctx, f)),
          "(a as any)",
          "(b as any)"
        )} return 0; }`
      );
    }
    const tagA = access("(a as any)", disc);
    const tagB = access("(b as any)", disc);
    return ordFromCompare(
      typeName,
      `const tagOrder: Record<string, number> = { ${tagOrder} }; const ta = tagOrder[${tagA}] ?? 0; const tb = tagOrder[${tagB}] ?? 0; if (ta !== tb) return ta < tb ? -1 : 1; switch (${tagA}) { ${cases.join("; ")}; default: return 0; }`
    );
  },
});

// Hash derivation via Generic
registerBuiltinDerivation("Hash", {
  typeclassName: "Hash",
  fieldTypeclass: STD_HASH,
  rejectsFunctionFields: true,
  handles: { product: ["named-symbol"], variant: ["named-symbol"] },
  sharesTags: true,

  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean", "bigint"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;

    const hashSteps = meta.fieldNames.map((name, i) => {
      const maybeNull = nullsHidden(ctx) || mirrorTypes.get(meta)?.optional[i] === true;
      const hashExpr = primitiveHashExpr(meta.fieldTypes![i], access("a", name), maybeNull);
      if (!hashExpr) return null;
      return `h = ((h << 5) + h) ^ (${hashExpr})`;
    });

    for (const f of unlistedSymbols(ctx, meta)) {
      const text = ctx.typeChecker.typeToString(f.type);
      const e = primitiveHashExpr(text, accessField("a", f), nullsHidden(ctx) || f.optional);
      hashSteps.push(e && `h = ((h << 5) + h) ^ (${e})`);
    }

    if (hashSteps.some((s) => s === null)) return null;

    return `({ hash: (a: ${typeName}): number => { let h = 0; ${hashSteps.join("; ")}; return h >>> 0; } })`;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const variantTypes = mirrorTypes.get(meta)?.variantTypes;
    if (!variantTypes) return null;
    const disc = meta.discriminant;
    const cases: string[] = [];
    for (let vi = 0; vi < meta.variants.length; vi++) {
      const v = meta.variants[vi];
      const vt = variantTypes[vi];
      const seed = meta.variants.findIndex((m) => m.tag === v.tag) * 2654435761;
      const ref = memberInstanceRef(ctx, STD_HASH, meta, variantTypes, vi);
      if (ref) {
        cases.push(`return (${seed} ^ ${ref}.hash(a as any)) >>> 0;`);
        continue;
      }
      const steps: string[] = [];
      const like = variantFields(ctx, firstAlike(meta, variantTypes, vi), disc);
      for (const f of inOrderOf(variantFields(ctx, vt, disc), like)) {
        const e = primitiveHashExpr(
          ctx.typeChecker.typeToString(f.type),
          accessField("(a as any)", f),
          nullsHidden(ctx) || f.optional
        );
        if (!e) return null;
        steps.push(`h = ((h << 5) + h) ^ (${e})`);
      }
      cases.push(`{ let h = ${seed}; ${steps.join("; ")}; return h >>> 0; }`);
    }
    return `({ hash: (a: ${typeName}): number => { switch (${access("(a as any)", disc)}) { ${casesByTag(ctx, meta, variantTypes, cases)} default: return 0; } } })`;
  },
});

// ============================================================================
// Clone derivation via Generic: field-wise, like Rust's #[derive(Clone)]
// ============================================================================
//
// Each field is cloned through its own Clone: primitives (and functions) are
// copied as they are, arrays and tuples element by element, Date/Map/Set into
// new ones, a type with a Clone instance in scope (`@impl`, or a `@derive`
// companion) through that instance, and any other object type or
// discriminated union structurally, by these same rules, in place. `any`,
// `unknown`, `object` and type parameters name no type to clone by, so they
// are copied by reference (an in-scope `Clone<any>`/`Clone<unknown>` instance
// is used if there is one).
//
// The copy starts as a spread, `{ ...a }`, and overrides only the fields that
// need cloning. So an absent optional field stays absent (it is overridden
// only when present: `...(a.bbox && { bbox: ... })`), and properties the type
// doesn't declare (GeoJSON "foreign members") are kept, by reference.
//
// A discriminated union becomes a local helper with a `switch`, and so does a
// type that contains itself (found when its own clone is being generated, so
// derivation never recurses forever); the instance is then an IIFE that
// declares the helpers. Nothing is looked up at run time: an instance in
// scope is referenced directly, and everything else is inlined.

/** Lib types copied with a known expression (anything else from the lib: as is). */
const CLONE_TYPED_ARRAYS = new Set([
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
]);

/** Nested types inlined before giving up (a generic type that grows, `L<T[]>`). */
const MAX_CLONE_DEPTH = 32;

const ENTITY_NAME_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/** State for generating one Clone instance. */
interface CloneGen {
  ctx: MacroContext;
  /** What the derivation is for, and its name as the user wrote it (`Feature`). */
  root: ts.Type;
  rootTypeName: string;
  /** Hoisted helpers (`const cloneGeometry = <fn>;`), in creation order. */
  helpers: Array<{ name: string; fn: string }>;
  /** References to each helper in generated code. */
  helperRefs: Map<string, number>;
  /** Helper name per type: discriminated unions, and types that contain themselves. */
  helperNames: Map<ts.Type, string>;
  /** For a union's member, the first with the same tag: its fields come in that one's order. */
  alike: Map<ts.Type, ts.Type>;
  /** Product types whose inline clone is being generated (recursion detection). */
  inProgress: ts.Type[];
  /** Names that a generated name must not shadow (the user file's identifiers). */
  taken: Set<string>;
  /** Lambda nesting depth: parameters are `e`, `e1`, `e2`, ... */
  depth: number;
  /** Warnings already reported (each once). */
  warned: Set<string>;
  /** Type symbols visible in the user's file, by name (lazily computed). */
  scopeTypes?: Map<string, ts.Symbol>;
}

function identifiersOf(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const walk = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
}

/** A call to helper `name` (counted, so an unreferenced root helper can be inlined). */
function helperCall(g: CloneGen, name: string, x: string): string {
  g.helperRefs.set(name, (g.helperRefs.get(name) ?? 0) + 1);
  return `${name}(${x})`;
}

function cloneWarn(g: CloneGen, message: string): void {
  if (g.warned.has(message)) return;
  g.warned.add(message);
  g.ctx.reportWarning(g.ctx.sourceFile, `derived Clone<${g.rootTypeName}>: ${message}`);
}

/** A name for a lambda parameter at the current depth (`e`, `e1`, ...; `k`, `v` for entries). */
function lambdaName(g: CloneGen, base: string): string {
  let name = g.depth === 0 ? base : `${base}${g.depth}`;
  while (g.taken.has(name)) name = `${name}_`;
  return name;
}

/**
 * `(e) => <clone of e>`, or undefined when the element is copied as is. A
 * clone that is just a helper call is passed point-free: `.map(cloneGeometry)`.
 */
function cloneLambda(g: CloneGen, elem: ts.Type, path: string): string | undefined {
  const p = lambdaName(g, "e");
  g.depth++;
  let body: string | undefined;
  try {
    body = cloneValue(g, elem, p, path);
  } finally {
    g.depth--;
  }
  if (body === undefined) return undefined;
  for (const helper of g.helperNames.values()) {
    if (body === `${helper}(${p})`) return helper;
  }
  return `(${p}) => ${body.startsWith("{") ? `(${body})` : body}`;
}

/** `typeof x` when `x` can be named in a type query, else the type's path text. */
function typeOfText(x: string, path: string): string {
  return ENTITY_NAME_RE.test(x) ? `typeof ${x}` : path;
}

/** Copying a value of this type is cloning it (or there is no type to clone it by). */
function isCopiedAsIs(t: ts.Type): boolean {
  if (t.isUnion()) return t.types.every(isCopiedAsIs);
  return (
    isPrimitiveLike(t) ||
    (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ||
    isFunctionType(t)
  );
}

/** Every constituent is an object (so `x && f(x)` guards exactly null/undefined). */
function isObjectOnly(t: ts.Type): boolean {
  const notObject =
    PRIMITIVE_FLAGS | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;
  if (t.isUnion())
    return t.types.every((m) => (m.flags & notObject) === 0 && !isBrandedPrimitive(m));
  return (t.flags & notObject) === 0 && !isBrandedPrimitive(t);
}

function isArrayLike(ctx: MacroContext, t: ts.Type): boolean {
  return arrayElementType(ctx, t) !== undefined || ctx.typeChecker.isTupleType(t);
}

/**
 * `t` is an interface or class from TypeScript's default libs (`Date`, `Map`,
 * `Promise`, ...). Lib type ALIASES (`Record`, `Partial`, `Readonly`) are
 * not: they describe ordinary objects, cloned structurally.
 */
function isLibType(ctx: MacroContext, t: ts.Type): boolean {
  return isBuiltinObjectType(ctx.program, t);
}

/**
 * `Clone` instance call for `t` from scope, or undefined. Registry shape
 * (CLAUDE.md "Resolving things a macro just generated"): fieldInstanceRef goes
 * through resolveInstance, which reads the live same-pass `getSynthesized`
 * table, so a `@derive(Clone)` companion generated earlier in this pass is
 * found; its `@derive` fallback reads the type's own declaration, which exists
 * before the pass.
 */
function cloneInstanceCall(g: CloneGen, t: ts.Type, x: string, exact: boolean): string | undefined {
  const ref = fieldInstanceRef(g.ctx, STD_CLONE, t, false, exact);
  return ref ? `${ref}.clone(${x})` : undefined;
}

/**
 * Expression cloning `x` (of type `t`), or undefined when `x` is copied as is.
 * `path` is a type expression for `t` that is valid in the user's file
 * (`Feature["geometry"]`), used where the generated code needs to name `t`.
 */
function cloneValue(g: CloneGen, t: ts.Type, x: string, path: string): string | undefined {
  const { ctx } = g;
  if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
    // Nothing to clone by. An instance declared for `any`/`unknown` is used.
    return cloneInstanceCall(g, t, x, true);
  }
  if (isPrimitiveLike(t)) return undefined;
  const { base, nullable } = splitNullable(ctx, t);
  if (!nullable) return cloneNonNull(g, t, x, path);
  // An instance for the type as written, null included (`Clone<GeoJsonProperties>`
  // for `{ [k: string]: any } | null`), wins over cloning the non-null part.
  if (!isArrayLike(ctx, base)) {
    const exact = cloneInstanceCall(g, t, x, true);
    if (exact) return exact;
  }
  const inner = cloneNonNull(g, base, x, `NonNullable<${path}>`);
  if (inner === undefined) return undefined;
  return isObjectOnly(base) ? `${x} && ${inner}` : `${x} == null ? ${x} : ${inner}`;
}

/** {@link cloneValue} for a type that includes neither `null` nor `undefined`. */
function cloneNonNull(g: CloneGen, t: ts.Type, x: string, path: string): string | undefined {
  const { ctx } = g;
  const checker = ctx.typeChecker;
  if (isPrimitiveLike(t)) return undefined;
  if (
    t.flags &
    (ts.TypeFlags.Any |
      ts.TypeFlags.Unknown |
      ts.TypeFlags.TypeParameter |
      ts.TypeFlags.NonPrimitive |
      ts.TypeFlags.Never)
  ) {
    // `any`/`unknown` reach here inside a union; `T` and `object` name no shape.
    return t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)
      ? cloneInstanceCall(g, t, x, true)
      : undefined;
  }
  if (isFunctionType(t)) return undefined; // functions: shared, like Rc

  // Arrays and tuples: element-wise, through the element type's Clone.
  const elem = arrayElementType(ctx, t);
  if (elem) {
    const fn = cloneLambda(g, elem, `${path}[number]`);
    return fn === undefined ? `${x}.slice()` : `${x}.map(${fn})`;
  }
  if (checker.isTupleType(t)) return cloneTuple(g, t as ts.TupleTypeReference, x, path);

  if (t.isUnion()) {
    // A union with an instance in scope (`derived<Clone<Geometry>>()`) is
    // cloned through it, like any other type that has one.
    return cloneInstanceCall(g, t, x, false) ?? cloneUnion(g, t, x, path);
  }

  // Built-in object types — after a Clone instance in scope, which clones
  // them like any other type (`@impl Clone<Map<string, Item>>`, derive guide).
  if (isLibType(ctx, t)) {
    const viaInstance = cloneInstanceCall(g, t, x, false);
    if (viaInstance) return viaInstance;
    const name = t.symbol.name;
    if (name === "Date") return `new Date(${x}.getTime())`;
    // `new RegExp(re)` copies source and flags but resets lastIndex (a
    // global/sticky regex's position): carry it over.
    if (name === "RegExp") return `Object.assign(new RegExp(${x}), { lastIndex: ${x}.lastIndex })`;
    if (name === "ArrayBuffer") return `${x}.slice(0)`;
    if (CLONE_TYPED_ARRAYS.has(name)) return `${x}.slice()`;
    const args = (t as ts.TypeReference).target
      ? checker.getTypeArguments(t as ts.TypeReference)
      : [];
    if ((name === "Map" || name === "ReadonlyMap") && args.length === 2) {
      // Keys are kept (a Map is looked up by key identity); values are cloned.
      const k = lambdaName(g, "k");
      const v = lambdaName(g, "v");
      g.depth++;
      let cv: string | undefined;
      try {
        cv = cloneValue(g, args[1], v, `(${path} extends ReadonlyMap<any, infer V> ? V : never)`);
      } finally {
        g.depth--;
      }
      return cv === undefined
        ? `new Map(${x})`
        : `new Map(Array.from(${x}, ([${k}, ${v}]) => [${k}, ${cv}] as const))`;
    }
    if ((name === "Set" || name === "ReadonlySet") && args.length === 1) {
      const fn = cloneLambda(g, args[0], `(${path} extends ReadonlySet<infer E> ? E : never)`);
      return fn === undefined ? `new Set(${x})` : `new Set(Array.from(${x}, ${fn}))`;
    }
    return undefined; // Promise, Error, WeakMap, ...: copied as is
  }

  // A Clone instance in scope (`@impl`, `@derive` companion) clones the type.
  const viaInstance = cloneInstanceCall(g, t, x, false);
  if (viaInstance) return viaInstance;

  const sym = t.aliasSymbol ?? t.symbol;
  if (sym && sym.flags & ts.SymbolFlags.Class) {
    cloneWarn(
      g,
      `'${checker.typeToString(t)}' is a class with no Clone instance in scope, so it is ` +
        `copied by reference. Give it one (@derive(Clone), or an @impl Clone<${sym.name}>) to clone it.`
    );
    return undefined;
  }
  return cloneProduct(g, t, x, path);
}

/** A tuple: a fixed one element by element, otherwise through `.slice()`/`.map`. */
function cloneTuple(
  g: CloneGen,
  t: ts.TupleTypeReference,
  x: string,
  path: string
): string | undefined {
  const checker = g.ctx.typeChecker;
  const elems = checker.getTypeArguments(t);
  const fixed = t.target.elementFlags.every((f) => (f & ts.ElementFlags.Required) !== 0);
  const cast = typeOfText(x, path);
  if (fixed) {
    const clones = elems.map((et, i) => cloneValue(g, et, `${x}[${i}]`, `${path}[${i}]`));
    if (clones.every((c) => c === undefined)) return `${x}.slice() as ${cast}`;
    return `[${clones.map((c, i) => c ?? `${x}[${i}]`).join(", ")}] as ${cast}`;
  }
  const union = elems.length === 1 ? elems[0] : undefined;
  const fn = union
    ? cloneLambda(g, union, `${path}[number]`)
    : elems.every((et) => isPrimitiveLike(et))
      ? undefined
      : null;
  if (fn === undefined) return `${x}.slice() as ${cast}`;
  if (fn === null) {
    cloneWarn(
      g,
      `a tuple with optional or rest elements of different types ('${checker.typeToString(t)}') ` +
        `is copied with .slice(); its elements are not cloned.`
    );
    return `${x}.slice() as ${cast}`;
  }
  return `${x}.map(${fn}) as ${cast}`;
}

/** A union without null/undefined that has at least one non-primitive member. */
function cloneUnion(g: CloneGen, t: ts.UnionType, x: string, path: string): string | undefined {
  const { ctx } = g;
  const prims = t.types.filter((m) => isPrimitiveLike(m));
  const objs = t.types.filter((m) => !isPrimitiveLike(m));
  if (objs.length === 0) return undefined;
  if (objs.length === 1) {
    const inner = cloneNonNull(g, objs[0], x, path);
    if (inner === undefined) return undefined;
    return prims.length > 0 ? `typeof ${x} === "object" ? ${inner} : ${x}` : inner;
  }
  // `[n, n, n, n] | [n, n, n, n, n, n]` (GeoJSON's BBox), `A[] | B[]`.
  if (objs.every((m) => isArrayLike(ctx, m))) {
    const elementsAsIs = objs.every((m) => {
      const elem = arrayElementType(ctx, m);
      const elems = elem ? [elem] : ctx.typeChecker.getTypeArguments(m as ts.TypeReference);
      return elems.every((e) => isPrimitiveLike(e));
    });
    if (elementsAsIs) {
      const copy = `${x}.slice() as ${typeOfText(x, path)}`;
      return prims.length > 0 ? `Array.isArray(${x}) ? ${copy} : ${x}` : copy;
    }
  } else if (prims.length === 0) {
    const helper = cloneSumHelper(g, t, path);
    if (helper) return helperCall(g, helper, x);
  }
  const found = unionDiscriminant(ctx.typeChecker, unionMembers(ctx.typeChecker, t));
  const why = "problem" in found && prims.length === 0 ? ` ${found.problem}.` : "";
  cloneWarn(
    g,
    `values of type '${ctx.typeChecker.typeToString(t)}' (a union of object types with no ` +
      `string-literal discriminant) are copied by reference.${why}`
  );
  return undefined;
}

/** A type expression for `t` in the user's file: its own name if that is in scope, else `path`. */
function cloneTypeText(g: CloneGen, t: ts.Type, path: string): string {
  const checker = g.ctx.typeChecker;
  const sym = t.aliasSymbol ?? t.symbol;
  const name = sym?.name;
  if (!name || !IDENT_RE.test(name) || name.startsWith("__")) return path;
  // An instantiation (`GeometryCollection<Geometry>`): the bare name may mean
  // a different instantiation, so name it by its path.
  const typeArgs = t.aliasSymbol
    ? t.aliasTypeArguments
    : (t as ts.TypeReference).target
      ? checker.getTypeArguments(t as ts.TypeReference)
      : undefined;
  if (typeArgs?.length) return path;
  if (!g.scopeTypes) {
    g.scopeTypes = new Map();
    try {
      for (const s of checker.getSymbolsInScope(
        g.ctx.sourceFile,
        ts.SymbolFlags.Type | ts.SymbolFlags.Alias
      )) {
        if (!g.scopeTypes.has(s.name)) g.scopeTypes.set(s.name, s);
      }
    } catch {
      /* no scope information: use paths */
    }
  }
  let inScope = g.scopeTypes.get(name);
  if (inScope && inScope.flags & ts.SymbolFlags.Alias) {
    try {
      inScope = checker.getAliasedSymbol(inScope);
    } catch {
      return path;
    }
  }
  return inScope === sym ? name : path;
}

function cloneHelperName(g: CloneGen, t: ts.Type, path: string): string {
  const sym = t.aliasSymbol ?? t.symbol;
  let stem = sym?.name && IDENT_RE.test(sym.name) && !sym.name.startsWith("__") ? sym.name : "";
  if (!stem) {
    const m = /\["([A-Za-z_$][\w$]*)"\][^[]*$/.exec(path);
    stem = m ? m[1] : "Value";
  }
  let name = `clone${stem.charAt(0).toUpperCase()}${stem.slice(1)}`;
  for (let n = 2; g.taken.has(name); n++)
    name = `clone${stem.charAt(0).toUpperCase()}${stem.slice(1)}${n}`;
  g.taken.add(name);
  return name;
}

/**
 * A discriminated union's clone as a helper, `const cloneX = (a: X): X => {
 * switch (a.type) { ... } }`, with one `case` group per distinct variant body.
 * Registered before its body is generated, so a variant that contains the
 * union (a GeometryCollection's `geometries`) calls the helper.
 */
function cloneSumHelper(g: CloneGen, t: ts.UnionType, path: string): string | undefined {
  const existing = g.helperNames.get(t);
  if (existing) return existing;
  const checker = g.ctx.typeChecker;
  const members = unionMembers(checker, t);
  const unique = unionDiscriminant(checker, members);
  if (!("problem" in unique)) return cloneSwitch(g, t, path, members, unique).name;
  let refused: string | undefined;
  for (const shared of sharedDiscriminants(checker, members, false)) {
    const before = {
      helpers: [...g.helpers],
      helperRefs: new Map(g.helperRefs),
      helperNames: new Map(g.helperNames),
      taken: new Set(g.taken),
    };
    const result = cloneSwitch(g, t, path, members, shared);
    if (result.name) return result.name;
    refused ??= result.problem ?? `${unique.problem}, and the members' fields are not cloned alike`;
    Object.assign(g, before);
  }
  if (refused === undefined) return undefined;
  throw new DerivationRefused(
    `values of type '${checker.typeToString(t)}' can't be cloned: ${refused}. ` + DISCRIMINANT_HELP,
    t === g.root ? refused : undefined
  );
}

/** {@link cloneSumHelper} by the tags of `found`: no `name` if members that share one differ. */
function cloneSwitch(
  g: CloneGen,
  t: ts.UnionType,
  path: string,
  members: readonly ts.Type[],
  found: Discriminant & { readonly optional?: boolean }
): { readonly name?: string; readonly problem?: string } {
  const checker = g.ctx.typeChecker;
  // A value may lack the tag, so nothing can switch on it.
  const untagged = found.optional === true;
  const disc = found.name;
  const name = cloneHelperName(g, t, path);
  g.helperNames.set(t, name);
  const typeText = cloneTypeText(g, t, path);
  const savedDepth = g.depth;
  g.depth = 0;
  const groups: Array<{ tags: string[]; body: string }> = [];
  try {
    for (const [i, v] of members.entries()) {
      const tag = found.tags[i];
      const first = untagged ? 0 : found.tags.indexOf(tag);
      g.alike.set(v, members[first]);
      const vPath = untagged
        ? typeText
        : `Extract<${typeText}, { ${objKey(disc)}: ${JSON.stringify(tag)} }>`;
      const own = memberInstance(g.ctx, STD_CLONE, v, members);
      // One written by hand may do more than copy the fields.
      const body =
        own && !own.derivedIn
          ? cloneInstanceCall(g, v, "a", false)!
          : cloneProduct(g, v, "a", vPath);
      const group = groups.find((gr) => gr.body === body);
      if (first < i && !(untagged ? group : group?.tags.includes(tag))) {
        return untagged ? {} : { problem: sameTag(checker, disc, tag, members[first], v, true) };
      }
      if (!group) groups.push({ tags: [tag], body });
      else if (!group.tags.includes(tag)) group.tags.push(tag);
    }
  } finally {
    g.depth = savedDepth;
  }
  const cases = groups
    .map(
      (gr) => `${gr.tags.map((tag) => `case ${JSON.stringify(tag)}:`).join(" ")} return ${gr.body};`
    )
    .join(" ");
  const signature = `(a: ${typeText}): ${typeText} =>`;
  g.helpers.push({
    name,
    fn: untagged
      ? `${signature} (${groups[0].body})`
      : `${signature} { switch (${access("a", disc)}) { ${cases} } }`,
  });
  return { name };
}

/**
 * An object type: `{ ...x, f: <clone of x.f>, ... }`, inline; or a call to a
 * helper when the type contains itself.
 */
function cloneProduct(g: CloneGen, t: ts.Type, x: string, path: string): string {
  const helper = g.helperNames.get(t);
  if (helper) return helperCall(g, helper, x);
  if (g.inProgress.includes(t)) {
    // `t` contains itself: its clone becomes a helper, which the outermost
    // frame for `t` emits once this frame's body is done.
    const name = cloneHelperName(g, t, path);
    g.helperNames.set(t, name);
    return helperCall(g, name, x);
  }
  if (g.inProgress.length >= MAX_CLONE_DEPTH) {
    cloneWarn(
      g,
      `types nest more than ${MAX_CLONE_DEPTH} deep at '${g.ctx.typeChecker.typeToString(t)}'; ` +
        `it is copied with a spread, and its fields are not cloned.`
    );
    return `{ ...${x} }`;
  }
  g.inProgress.push(t);
  let body: string;
  try {
    body = cloneProductBody(g, t, x, path);
  } finally {
    g.inProgress.pop();
  }
  const name = g.helperNames.get(t);
  if (!name) return body;
  // Recursive: emit the helper (its body now calls `name` where `t` recurs).
  const typeText = cloneTypeText(g, t, path);
  const savedDepth = g.depth;
  g.depth = 0;
  g.inProgress.push(t);
  try {
    const helperBody = cloneProductBody(g, t, "a", path);
    g.helpers.push({ name, fn: `(a: ${typeText}): ${typeText} => (${helperBody})` });
  } finally {
    g.inProgress.pop();
    g.depth = savedDepth;
  }
  return helperCall(g, name, x);
}

/**
 * Why a class's instances can't be cloned field-wise, or undefined when they
 * can: a `#private` member (field, method or accessor; also an `accessor`
 * field, whose storage is one) is brand-checked, so a copy made outside the
 * class has none and every use of it throws; a class that extends a built-in
 * (`Map`, `Date`, `Error`, ...) keeps its state in internal slots that no
 * property copy reaches. Checked through the class and all its base classes.
 */
function classCloneProblem(ctx: MacroContext, t: ts.Type): string | undefined {
  const checker = ctx.typeChecker;
  const seen = new Set<ts.Type>();
  let cls: ts.Type | undefined = t;
  while (cls && !seen.has(cls)) {
    seen.add(cls);
    const sym = cls.symbol;
    if (!sym) break;
    // Before the class check: the lib declares `Map`, `Error`, ... as an
    // interface plus a constructor variable, not as a class.
    if (isLibType(ctx, cls)) {
      return (
        `it extends the built-in '${sym.name}', whose state lives in internal slots ` +
        `that a field-wise copy can't reproduce`
      );
    }
    if (!(sym.flags & ts.SymbolFlags.Class)) break;
    for (const decl of sym.declarations ?? []) {
      if (!ts.isClassLike(decl)) continue;
      for (const m of decl.members) {
        const isStatic = ts.getCombinedModifierFlags(m as ts.Declaration) & ts.ModifierFlags.Static;
        if (isStatic) continue;
        if (m.name && ts.isPrivateIdentifier(m.name)) {
          return (
            `its member '${m.name.text}' (in class ${sym.name}) is #private, and a copy made ` +
            `outside the class can't have it`
          );
        }
        if (
          ts.isPropertyDeclaration(m) &&
          m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.AccessorKeyword)
        ) {
          return (
            `its 'accessor' field '${m.name.getText()}' (in class ${sym.name}) is stored in a ` +
            `#private slot, which a copy made outside the class can't have`
          );
        }
      }
    }
    const bases: ts.BaseType[] = cls.isClassOrInterface() ? checker.getBaseTypes(cls) : [];
    cls = bases[0];
  }
  return undefined;
}

/** `t` is the instance type of a (non-lib) class: its clone keeps the prototype. */
function isClassInstanceType(ctx: MacroContext, t: ts.Type): boolean {
  const sym = t.symbol;
  return !!sym && (sym.flags & ts.SymbolFlags.Class) !== 0 && !isLibType(ctx, t);
}

function cloneProductBody(g: CloneGen, t: ts.Type, x: string, path: string): string {
  const { ctx } = g;
  const checker = ctx.typeChecker;
  const isClass = isClassInstanceType(ctx, t);
  if (isClass) {
    const problem = classCloneProblem(ctx, t);
    if (problem) {
      const name = checker.typeToString(t);
      throw new DerivationRefused(
        `Clone<${name}> can't be derived field-wise: ${problem}. ` +
          `Write it by hand with /** @impl Clone<${name}> */ (for example with a copy constructor).`
      );
    }
  }
  if (isFunctionType(t)) {
    throw new DerivationRefused(
      `Clone<${checker.typeToString(t)}> can't be derived: its values are functions, and a ` +
        `field-wise copy of one can't be called. Write the instance by hand.`
    );
  }
  const parts: string[] = [`...${x}`];
  for (const part of t.getProperties()) {
    if (!isClass && unnamedProperty(part) === "private") {
      throw new DerivationRefused(
        `Clone<${checker.typeToString(t)}> can't be derived: its member ` +
          `'${checker.symbolToString(part)}' is #private, and a copy made outside the class ` +
          `can't have it. Write the instance by hand.`
      );
    }
    // Copied with the rest, but derived code can't always name it to clone its value.
    if (unnamedProperty(part) !== "symbol") continue;
    if (isCopiedAsIs(checker.getTypeOfSymbol(part)) || isBrandField(checker, part)) continue;
    if (symbolKey(ctx, part)) continue;
    throw new DerivationRefused(
      `Clone<${checker.typeToString(t)}> can't be derived: its field ` +
        `'${checker.symbolToString(part)}' has a unique symbol as its key, so derived code ` +
        `can't name it to clone its value. Write the instance by hand.`
    );
  }
  const props = dataProperties(ctx, t, false);
  const fieldsOf = (t: ts.Type) => [...dataProperties(ctx, t, false), ...symbolFields(ctx, t)];
  for (const p of inOrderOf(fieldsOf(t), fieldsOf(g.alike.get(t) ?? t))) {
    // The copy has the class's prototype, which computes it.
    if (p.computed) continue;
    const acc = accessField(x, p);
    const pKey = p.key === undefined ? objKey(p.name) : `[${p.key}]`;
    const pPath = `${path}[${p.key === undefined ? JSON.stringify(p.name) : `typeof ${p.key}`}]`;
    if (p.optional) {
      // Overridden only when present, so an absent field stays absent.
      const present = checker.getNonNullableType(p.type);
      const inner = cloneValue(g, present, acc, `NonNullable<${pPath}>`);
      if (inner === undefined) continue;
      const guard = isObjectOnly(present) ? acc : `${acc} != null`;
      parts.push(`...(${guard} && { ${pKey}: ${inner} })`);
      continue;
    }
    const c = cloneValue(g, p.type, acc, pPath);
    if (c !== undefined) parts.push(`${pKey}: ${c}`);
  }
  if (isClass) {
    // A class instance: a new object with the same prototype (methods,
    // accessors, `instanceof`, a subclass's overrides), then its own fields,
    // with the cloned ones set on top. Object.create returns `any`; the
    // instance's `clone` is annotated with the class type.
    const proto = `Object.create(Object.getPrototypeOf(${x}))`;
    const overrides = parts.slice(1);
    return overrides.length > 0
      ? `Object.assign(${proto}, ${x}, { ${overrides.join(", ")} })`
      : `Object.assign(${proto}, ${x})`;
  }
  // `{ [k: string]: V }` / `Record<string, V>`: values cloned through V's
  // Clone. Beside declared properties (`{ id: string; [k: string]: V }`) the
  // index-signature entries are the keys the type doesn't declare: those are
  // cloned through V, the declared ones are left to their own clone above.
  const indexes = checker.getIndexInfosOfType(t);
  const index = indexes.find((i) => i.keyType.flags & ts.TypeFlags.String);
  if (!index && indexes.some((i) => !isCopiedAsIs(i.type))) {
    cloneWarn(
      g,
      `the values of the index signature of '${checker.typeToString(t)}' are copied by ` +
        `reference: only one with 'string' keys is cloned.`
    );
  }
  if (index) {
    const k = lambdaName(g, "k");
    const v = lambdaName(g, "v");
    g.depth++;
    let cv: string | undefined;
    try {
      cv = cloneValue(g, index.type, v, `${path}[string]`);
    } finally {
      g.depth--;
    }
    if (cv !== undefined) {
      const value =
        props.length === 0
          ? cv
          : `${JSON.stringify(checker.getPropertiesOfType(t).map((p) => p.name))}.includes(${k}) ? ${v} : ${cv}`;
      const entries = `Object.fromEntries(Object.entries(${x}).map(([${k}, ${v}]) => [${k}, ${value}]))`;
      // Object.entries leaves symbol keys out.
      const onlyIndexed = t
        .getProperties()
        .every((p) => unnamedProperty(p) === "symbol" && isBrandField(checker, p));
      if (onlyIndexed) return entries;
      // After `...x`, which keeps the declared fields' types for the checker.
      parts.splice(1, 0, `...${entries}`);
    }
  }
  return `{ ${parts.join(", ")} }`;
}

/** Field-wise clone from type STRINGS (a GenericMeta without ts.Types: a strategy called directly). */
function cloneFromText(ft: string, x: string, depth: number): string | undefined {
  const stripped = stripNullableText(ft);
  if (PRIMITIVE_NAMES.has(stripped)) return undefined;
  const m =
    /^(?:readonly\s+)?(.+)\[\]$/.exec(stripped) ?? /^(?:Readonly)?Array<(.+)>$/.exec(stripped);
  if (!m) return undefined; // nothing known about the type: copied as is
  const p = depth === 0 ? "e" : `e${depth}`;
  const inner = cloneFromText(m[1].trim(), p, depth + 1);
  return inner === undefined ? `${x}.slice()` : `${x}.map((${p}) => ${inner})`;
}

function deriveClone(ctx: MacroContext, typeName: string, meta: GenericMeta): string | null {
  const types = mirrorTypes.get(meta);
  if (!types) {
    if (meta.kind !== "product" || !meta.fieldNames || !meta.fieldTypes) return null;
    const parts = ["...a"];
    meta.fieldNames.forEach((name, i) => {
      const acc = access("a", name);
      const c = cloneFromText(meta.fieldTypes![i], acc, 0);
      if (c === undefined) return;
      // Optionality is unknown here: override only when present.
      parts.push(
        stripNullableText(meta.fieldTypes![i]) === meta.fieldTypes![i].trim()
          ? `${objKey(name)}: ${c}`
          : `...(${acc} && { ${objKey(name)}: ${c} })`
      );
    });
    if (parts.length > 1) deriveState.structureDependence++;
    return `({ clone: (a: ${typeName}): ${typeName} => ({ ${parts.join(", ")} }) })`;
  }

  const g: CloneGen = {
    ctx,
    root: types.self,
    rootTypeName: typeName,
    helpers: [],
    helperRefs: new Map(),
    helperNames: new Map(),
    alike: new Map(),
    inProgress: [],
    taken: identifiersOf(ctx.sourceFile),
    depth: 0,
    warned: new Set(),
  };
  const root = types.self;
  // The instance's `clone` member: an arrow function, or a helper's name.
  let member: string;
  if (meta.kind === "sum") {
    if (!root.isUnion()) return null;
    const helper = cloneSumHelper(g, root, typeName);
    if (!helper) return null;
    member = helper;
  } else {
    const expr = cloneProduct(g, root, "a", typeName);
    member = g.helperNames.get(root) ?? `(a: ${typeName}): ${typeName} => (${expr})`;
  }
  // A helper referenced only as the member (a union that doesn't contain
  // itself) is the member itself: `({ clone: (a: T): T => { switch ... } })`.
  const own = g.helpers.find((h) => h.name === member);
  if (own && !g.helperRefs.get(own.name)) {
    g.helpers.splice(g.helpers.indexOf(own), 1);
    member = own.fn;
  }
  const code =
    g.helpers.length > 0
      ? `(() => { ${g.helpers.map((h) => `const ${h.name} = ${h.fn};`).join(" ")} return { clone: ${member} }; })()`
      : `({ clone: ${member} })`;
  if (code !== `({ clone: (a: ${typeName}): ${typeName} => ({ ...a }) })`)
    deriveState.structureDependence++;
  return code;
}

registerBuiltinDerivation("Clone", {
  typeclassName: "Clone",
  fieldTypeclass: null,
  sharesTags: true,
  // cloneProductBody copies them, or refuses the type and says why.
  handles: { product: ["private", "symbol", "index"], variant: ["private", "symbol", "index"] },

  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames) return null;
    return deriveClone(ctx, typeName, meta);
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants) return null;
    return deriveClone(ctx, typeName, meta);
  },
});

// Debug derivation via Generic
registerBuiltinDerivation("Debug", {
  typeclassName: "Debug",
  fieldTypeclass: null,
  sharesTags: true,
  // A union's member is shown whole, with JSON.stringify, which leaves symbol keys out.
  handles: { product: ["named-symbol", "call"], variant: ["index"] },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames) return null;
    const fields = [
      ...meta.fieldNames.map((name) => ({ name, key: undefined })),
      ...unlistedSymbols(ctx, meta).filter((f) => !isFunctionType(f.type)),
    ];
    const pairs = fields
      .map((f) => `${f.name}: \${JSON.stringify(${accessField("a", f)})}`)
      .join(", ");
    return `({ debug: (a: ${typeName}): string => \`${typeName} { ${pairs} }\` })`;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const variantTypes = mirrorTypes.get(meta)?.variantTypes;
    if (!variantTypes) return null;
    const disc = meta.discriminant;
    const cases = casesByTag(
      ctx,
      meta,
      variantTypes,
      meta.variants.map((v) => `return \`${v.typeName}(\${JSON.stringify(a)})\`;`)
    );
    return `({ debug: (a: ${typeName}): string => { switch (${access("(a as any)", disc)}) { ${cases} default: return String(a) } } })`;
  },
});

// Default derivation via Generic
registerBuiltinDerivation("Default", {
  typeclassName: "Default",
  fieldTypeclass: null,
  rejectsFunctionFields: true,
  // `undefined` and `[]`, whatever the type says of the other values.
  probeField: (ctx, t) => {
    const { base, nullable } = splitNullable(ctx, t);
    return nullable || arrayElementType(ctx, base) !== undefined;
  },
  // The default value has none of the fields it allows.
  handles: { product: ["index"] },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta)?.fieldTypes;
    const defaults = meta.fieldNames
      .map((name, i) => {
        const ft = meta.fieldTypes![i];
        const stripped = stripNullableText(ft);
        const split = types && splitNullable(ctx, types[i]);
        let val: string;
        if (split ? split.nullable : stripped !== ft.trim()) val = "undefined";
        else if (split && arrayElementType(ctx, split.base)) val = "[]";
        else if (ft === "number") val = "0";
        else if (ft === "string") val = '""';
        else if (ft === "boolean") val = "false";
        else if (ft.endsWith("[]")) val = "[]";
        else val = `({} as ${ft})`;
        return `${objKey(name)}: ${val}`;
      })
      .join(", ");
    return `({ default: (): ${typeName} => ({ ${defaults} }) })`;
  },
});

// Json derivation via Generic
registerBuiltinDerivation("Json", {
  typeclassName: "Json",
  fieldTypeclass: null,
  sharesTags: true,
  // A union's member is copied whole.
  handles: { product: ["call"], variant: ["index"] },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const toFields = meta.fieldNames
      .map((name) => `${objKey(name)}: ${access("a", name)}`)
      .join(", ");
    // Optionality comes from the checker mirror (`x?: T`); a pre-registered
    // meta without one falls back to the type text (a field whose type
    // admits `undefined` is treated as optional, anything else as required).
    const optional = mirrorTypes.get(meta)?.optional;
    const validations = meta.fieldNames
      .map((name, i) => {
        const v = access("obj", name);
        const ft = meta.fieldTypes![i];
        const check = runtimeTypeCheck(ft, v);
        if (check === "true") return "";
        const isOptional =
          optional?.[i] ??
          splitTopLevelUnion(ft).some((p) => p.trim() === "undefined" || p.trim() === "void");
        const typeError = `throw new Error(${JSON.stringify(`Field ${name} must be ${ft}`)});`;
        if (isOptional) return `if (${v} !== undefined && !(${check})) ${typeError}`;
        // Required: a missing field is an error, not a silently-accepted hole.
        return `if (${v} === undefined) throw new Error(${JSON.stringify(`Missing required field ${name}`)}); if (!(${check})) ${typeError}`;
      })
      .filter((x) => x)
      .join(" ");
    return `({ toJson: (a: ${typeName}): unknown => ({ ${toFields} }), fromJson: (json: unknown): ${typeName} => { if (typeof json !== "object" || json === null) throw new Error("Expected object"); const obj = json as Record<string, unknown>; ${validations} return obj as unknown as ${typeName}; } })`;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const d = access("obj", meta.discriminant);
    const validTags = tagsOf(meta)
      .map((tag) => JSON.stringify(tag))
      .join(", ");
    return `({ toJson: (a: ${typeName}): unknown => ({ ...a }), fromJson: (json: unknown): ${typeName} => { if (typeof json !== "object" || json === null) throw new Error("Expected object"); const obj = json as Record<string, unknown>; if (typeof ${d} !== "string") throw new Error("Missing discriminant"); if (![${validTags}].includes(${d} as string)) throw new Error("Invalid tag"); return obj as unknown as ${typeName}; } })`;
  },
});

// TypeGuard derivation via Generic
registerBuiltinDerivation("TypeGuard", {
  typeclassName: "TypeGuard",
  fieldTypeclass: null,
  sharesTags: true,
  // Only the tag of a union's member is checked.
  handles: {
    product: ["open-index", "named-symbol"],
    variant: ["private", "symbol", "index"],
  },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta)?.fieldTypes;
    const checks = [
      `typeof value === "object"`,
      `value !== null`,
      ...meta.fieldNames.map((name, i) =>
        guardExpr(ctx, types?.[i], meta.fieldTypes![i], access("(value as any)", name))
      ),
      ...unlistedFunctions(ctx, meta).map(
        (f) => `typeof ${access("(value as any)", f.name)} === "function"`
      ),
      ...unlistedSymbols(ctx, meta).map((f) =>
        guardExpr(
          ctx,
          f.type,
          ctx.typeChecker.typeToString(f.type),
          accessField("(value as any)", f)
        )
      ),
    ];
    return `({ is: (value: unknown): boolean => ${checks.join(" && ")} })`;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const d = access("(value as any)", meta.discriminant);
    const validTags = tagsOf(meta)
      .map((tag) => JSON.stringify(tag))
      .join(", ");
    return `({ is: (value: unknown): boolean => typeof value === "object" && value !== null && typeof ${d} === "string" && [${validTags}].includes(${d}) })`;
  },
});

// Semigroup derivation via Generic
registerBuiltinDerivation("Semigroup", {
  typeclassName: "Semigroup",
  fieldTypeclass: STD_SEMIGROUP,
  rejectsFunctionFields: true,
  probeField: (ctx, t) => combineExpr(ctx, STD_SEMIGROUP, t, "a", "b", true) !== null,
  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta)?.fieldTypes;
    const combines: string[] = [];
    for (let i = 0; i < meta.fieldNames.length; i++) {
      const name = meta.fieldNames[i];
      const x = access("a", name);
      const y = access("b", name);
      const c = types
        ? combineExpr(ctx, STD_SEMIGROUP, types[i], x, y)
        : combineExprFromText(meta.fieldTypes[i], x, y);
      if (c === null) return null;
      combines.push(`${objKey(name)}: ${c}`);
    }
    for (const f of unlistedFunctions(ctx, meta)) {
      const c = combineExpr(ctx, STD_SEMIGROUP, f.type, access("a", f.name), access("b", f.name));
      if (c === null) return null;
      combines.push(`${objKey(f.name)}: ${c}`);
    }
    return `({ combine: (a: ${typeName}, b: ${typeName}): ${typeName} => ({ ${combines.join(", ")} }) })`;
  },
});

// Monoid derivation via Generic
registerBuiltinDerivation("Monoid", {
  typeclassName: "Monoid",
  fieldTypeclass: STD_MONOID,
  dependsOn: [STD_SEMIGROUP],
  rejectsFunctionFields: true,
  probeField: (ctx, t) =>
    combineExpr(ctx, STD_MONOID, t, "a", "b", true) !== null && emptyExpr(ctx, t, true) !== null,
  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta)?.fieldTypes;
    const empties: string[] = [];
    const combines: string[] = [];
    for (let i = 0; i < meta.fieldNames.length; i++) {
      const name = meta.fieldNames[i];
      const x = access("a", name);
      const y = access("b", name);
      const e = types ? emptyExpr(ctx, types[i]) : emptyExprFromText(meta.fieldTypes[i]);
      const c = types
        ? combineExpr(ctx, STD_MONOID, types[i], x, y)
        : combineExprFromText(meta.fieldTypes[i], x, y);
      if (e === null || c === null) return null;
      empties.push(`${objKey(name)}: ${e}`);
      combines.push(`${objKey(name)}: ${c}`);
    }
    for (const f of unlistedFunctions(ctx, meta)) {
      const e = emptyExpr(ctx, f.type);
      const c = combineExpr(ctx, STD_MONOID, f.type, access("a", f.name), access("b", f.name));
      if (e === null || c === null) return null;
      empties.push(`${objKey(f.name)}: ${e}`);
      combines.push(`${objKey(f.name)}: ${c}`);
    }
    return `({ empty: (): ${typeName} => ({ ${empties.join(", ")} }), combine: (a: ${typeName}, b: ${typeName}): ${typeName} => ({ ${combines.join(", ")} }) })`;
  },
});

/**
 * A complete `Ord` instance from a `compare` body: every method the `Ord`
 * typeclass declares (`compare`, the four `@op` comparison methods, and the
 * inherited `Eq` `equals`/`notEquals`), all defined in terms of `compare`.
 * The `<`/`<=`/`>`/`>=` operator rewrites call `lessThan` etc. directly, so an
 * instance with only `compare` fails at runtime ("lessThan is not a function").
 */
function ordFromCompare(typeName: string, compareBody: string): string {
  const sig = `(a: ${typeName}, b: ${typeName}): boolean =>`;
  return (
    // `-1 | 0 | 1`: the `Ordering` of std's and fp's `Ord` (not `number`,
    // which isn't assignable to it), written out so no import is needed.
    `(() => { const compare = (a: ${typeName}, b: ${typeName}): -1 | 0 | 1 => { ${compareBody} }; ` +
    `return { compare, ` +
    `equals: ${sig} compare(a, b) === 0, notEquals: ${sig} compare(a, b) !== 0, ` +
    `lessThan: ${sig} compare(a, b) < 0, lessThanOrEqual: ${sig} compare(a, b) <= 0, ` +
    `greaterThan: ${sig} compare(a, b) > 0, greaterThanOrEqual: ${sig} compare(a, b) >= 0 }; })()`
  );
}

/** How `Ord` reads a field: its values are primitives, or arrays of them. */
interface OrdShape {
  /** It can be `null`, `undefined` or absent. */
  readonly nullable: boolean;
  readonly element?: OrdShape;
}

function ordShape(ctx: MacroContext, t: ts.Type): OrdShape {
  const { base, nullable } = splitNullable(ctx, t);
  const element = arrayElementType(ctx, base);
  return {
    nullable: nullable || nullsHidden(ctx),
    element: element && ordShape(ctx, element),
  };
}

/** With `exactOptionalPropertyTypes`, an optional field's type doesn't say that it can be absent. */
function maybeAbsent(shape: OrdShape, optional: boolean): OrdShape {
  return optional ? { ...shape, nullable: true } : shape;
}

function ordField(ctx: MacroContext, f: DataProperty): DataProperty & { shape: OrdShape } {
  return { ...f, shape: maybeAbsent(ordShape(ctx, f.type), f.optional) };
}

/** {@link ordShape}, for a GenericMeta without ts.Types (a strategy called directly). */
function ordShapeFromText(fieldType: string): OrdShape {
  const text = stripNullableText(fieldType);
  const array = /^(.+)\[\]$/.exec(text) ?? /^Array<(.+)>$/.exec(text);
  return {
    nullable: text !== fieldType.trim(),
    element: array ? ordShapeFromText(array[1].trim()) : undefined,
  };
}

/**
 * Statements that return how `x` and `y` compare, unless they are equal.
 * `undefined` comes first and `null` next: `<` and `>` say of either that it
 * equals every string, which is no order.
 */
function compareStatements(shape: OrdShape, x: string, y: string, depth = 0): string {
  let code: string;
  if (shape.element) {
    const i = `__i${depth}`;
    const each = compareStatements(shape.element, `__x${depth}`, `__y${depth}`, depth + 1);
    code =
      `for (let ${i} = 0; ${i} < ${x}.length && ${i} < ${y}.length; ${i}++) { ` +
      `const __x${depth} = ${x}[${i}]!; const __y${depth} = ${y}[${i}]!; ${each} } ` +
      `if (${x}.length !== ${y}.length) return ${x}.length < ${y}.length ? -1 : 1;`;
  } else {
    code = `{ const c = ${x} < ${y} ? -1 : ${x} > ${y} ? 1 : 0; if (c !== 0) return c; }`;
  }
  if (!shape.nullable) return code;
  const first = (nothing: string): string =>
    `if (${x} === ${nothing} || ${y} === ${nothing}) return ${x} === ${nothing} ? -1 : 1;`;
  return `if (${x} !== ${y}) { ${first("undefined")} ${first("null")} ${code} }`;
}

/** Lexicographic comparison statements over the fields. */
function lexCompare(
  fields: Array<Pick<DataProperty, "name" | "key"> & { shape: OrdShape }>,
  a: string,
  b: string
): string {
  return fields
    .map((f) => compareStatements(f.shape, accessField(a, f), accessField(b, f)))
    .join(" ");
}

/**
 * Runtime check that `v` matches the declared field type string, for
 * TypeGuard/Json: `typeof` for primitives, `Array.isArray` for arrays, an
 * object check otherwise; nullable/optional parts admit null/undefined.
 */
function runtimeTypeCheck(ft: string, v: string): string {
  const parts = splitTopLevelUnion(ft);
  const checks = parts.map((p) => {
    const t = p.trim();
    if (t === "undefined" || t === "void") return `${v} === undefined`;
    if (t === "null") return `${v} === null`;
    if (["number", "string", "boolean", "bigint", "symbol"].includes(t))
      return `typeof ${v} === "${t}"`;
    if (t === "true" || t === "false") return `${v} === ${t}`;
    if (/^-?\d+(\.\d+)?$/.test(t) || /^"(?:[^"\\]|\\.)*"$/.test(t)) return `${v} === ${t}`;
    if (t.endsWith("[]") || /^(?:Readonly)?Array</.test(t) || /^readonly /.test(t))
      return `Array.isArray(${v})`;
    if (t === "any" || t === "unknown") return "true";
    if (t === "Date") return `${v} instanceof Date`;
    return `(typeof ${v} === "object" && ${v} !== null)`;
  });
  if (checks.includes("true")) return "true";
  return checks.length === 1 ? checks[0] : `(${checks.join(" || ")})`;
}

/** {@link runtimeTypeCheck}, by the type for a value that can be a function. */
function guardExpr(ctx: MacroContext, t: ts.Type | undefined, ft: string, v: string): string {
  const members = t?.isUnion() ? t.types : t ? [t] : [];
  const isFunction = (m: ts.Type): boolean => isFunctionType(m) || isLibFunction(ctx, m);
  if (!members.some(isFunction)) return runtimeTypeCheck(ft, v);
  const checks = members.map((m) =>
    isFunction(m)
      ? `typeof ${v} === "function"`
      : runtimeTypeCheck(ctx.typeChecker.typeToString(m), v)
  );
  return `(${[...new Set(checks)].join(" || ")})`;
}

/** Split a union type string at top-level `|` (outside <>, (), {}, []). */
function splitTopLevelUnion(t: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of t) {
    if ("<({[".includes(ch)) depth++;
    else if (">)}]".includes(ch)) depth--;
    if (ch === "|" && depth === 0) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.filter((p) => p.trim().length > 0);
}

/** `${...}` expression showing a primitive / array / nullable field value. */
function showFieldExpr(fieldType: string | undefined, accessor: string): string | null {
  if (!fieldType) return null;
  const stripped = stripNullableText(fieldType);
  const nullable = stripped !== fieldType.trim();
  let inner: string | null;
  const arr =
    /^(?:readonly\s+)?(.+)\[\]$/.exec(stripped) ?? /^(?:Readonly)?Array<(.+)>$/.exec(stripped);
  if (arr) {
    const d = deriveState.lambdaDepth++;
    try {
      const el = showFieldExpr(arr[1].trim(), `__e${d}`);
      inner = el === null ? null : `"[" + ${accessor}.map((__e${d}) => ${el}).join(", ") + "]"`;
    } finally {
      deriveState.lambdaDepth--;
    }
  } else {
    const fn = primitiveShowExpr(stripped);
    inner = fn ? `${fn}(${accessor})` : null;
  }
  if (inner === null) return null;
  return nullable ? `(${accessor} == null ? String(${accessor}) : ${inner})` : inner;
}

// ============================================================================
// Helpers for code generation
// ============================================================================

function primitiveShowExpr(fieldType: string | undefined): string | null {
  if (!fieldType) return null;
  const stripped = stripNullableText(fieldType);

  switch (stripped) {
    case "number":
    case "boolean":
    case "bigint":
      return "String";
    case "string":
      return "JSON.stringify";
    default:
      return null;
  }
}

/** Without `strictNullChecks`, a field of any type may be null and its type doesn't say so. */
function nullsHidden(ctx: MacroContext): boolean {
  // Asked of the checker: what an unset `strict` means depends on TypeScript's version.
  const checker = ctx.typeChecker;
  return checker.isTypeAssignableTo(checker.getNullType(), checker.getStringType());
}

function primitiveHashExpr(
  fieldType: string | undefined,
  accessor: string,
  /**
   * The value may be null though its type doesn't say so ({@link nullsHidden},
   * or an optional field with `exactOptionalPropertyTypes`).
   */
  maybeNull: boolean
): string | null {
  if (!fieldType) return null;
  const stripped = stripNullableText(fieldType);
  const nullable = maybeNull || stripped !== fieldType.trim();
  const hashText = (text: string): string =>
    `Array.from(${text}).reduce((h, c) => ((h << 5) + h) ^ c.charCodeAt(0), 0)`;

  let inner: string | null;
  switch (stripped) {
    case "number":
      // `| 0` keeps a 32-bit integer and cuts any other number down to one
      // (1.5 to 1, NaN to 0), so those are hashed by their digits.
      inner = `((${accessor} | 0) === ${accessor} ? ${accessor} | 0 : ${hashText(`String(${accessor})`)})`;
      break;
    case "string":
      inner = hashText(accessor);
      break;
    case "boolean":
      inner = `(${accessor} ? 1 : 0)`;
      break;
    case "bigint":
      inner = `Number(${accessor} & 0xFFFFFFFFn)`;
      break;
    default:
      inner = null;
  }
  if (inner === null) return null;
  return nullable ? `(${accessor} == null ? 0 : ${inner})` : inner;
}
