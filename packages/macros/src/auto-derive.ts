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
import { isSyntheticNode, mappedTypeSource, typeclassModuleOf } from "@typesugar/core";
import { sharedAcrossBuilds } from "@typesugar/core";
import { type GenericMeta } from "./generic.js";
import type { ResolutionAttempt } from "@typesugar/core";
// Static: instance-resolver imports nothing from this module, so there is no
// cycle (a lazy require() of it doesn't resolve when tests run the sources).
import {
  buildInstanceReference,
  findNearInstances,
  nearInstanceAdvice,
  resolveInstance,
  type ResolvedInstance,
} from "./instance-resolver.js";
import {
  fieldInstance,
  FieldFailure,
  hasOwnInstances,
  inField,
  inMethod,
  inPart,
  inPlaceOnly,
  isAmbiguousField,
  isFieldFailure,
  isHandledInPlace,
  lastMissed,
  ownInstance,
  ownKinds,
  recordFound,
  settleTie,
  takesApart,
  UndecidableField,
  usesOwn,
  noteFirstDerived,
  notePrevious,
  withFieldUses,
  type AmbiguousField,
  type FieldChange,
  type FieldUse,
  type FieldLookup,
  type OwnInstance,
  type OwnLookup,
  type TakesApart,
} from "./field-instances.js";
import { buildFound, writtenType } from "./instance-emission.js";
import { foundText, isTakenApart } from "./instance-lookup.js";
import type { Failure, Found, Part, TakenApart } from "./instance-lookup.js";
import { isFunctionType, isSameReference } from "./one-type.js";
import { primitiveKindOf } from "./type-matching.js";
import {
  sameTypeclassRef,
  typeclassCacheKey,
  typeclassRefOf,
  type TypeclassArg,
  type TypeclassRef,
} from "./typeclass-identity.js";
import { derivedTypeclassesOf } from "./instance-scanner.js";
import type { TryDerive } from "./instance-fixes.js";
import {
  DISCRIMINANT_HELP,
  nullsHidden,
  unionDiscriminant,
  unionMembers,
  unwrittenMembers,
} from "./union-members.js";
import { fieldsAsWritten } from "./field-order.js";
import {
  builtinUnder,
  freeInstanceName,
  isBuiltinObjectSymbol,
  isBuiltinObjectType,
  suggestedInstanceName,
} from "./derived-in-place.js";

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
   * (`variant` as in `failedField`): reported as TS9101. `passedOver`: why
   * the instances found for its type aren't used.
   */
  functionFields?: { name: string; type: string; variant?: string; passedOver: string[] }[];
  /** Why nothing tells the members of the union apart: reported as TS9103 by `@derive`. */
  unionProblem?: string;
  /**
   * For every field with no instance, the type to give one: the field's, or the
   * part of it the derivation looked one up for (`Date` in `Date[] | null`).
   * Undefined: not known. For the TS9001 and TS9106 fixes.
   */
  failedFieldTypes?: (ts.Type | undefined)[];
  /** The type is a built-in (TypeScript's lib), which is never derived. */
  builtin?: boolean;
  /** When derivation failed because two instances fit a field equally well: reported as TS9052. */
  ambiguous?: AmbiguousField;
  /** Why the fields that have no instance have none, where that is known. */
  failures?: readonly FieldFailure[];
  /** The instances that the fields use. None are listed when the instance comes from a cache. */
  fieldUses?: readonly FieldUse[];
  /** The fields that 0.5.0 handled by another instance. */
  fieldChanges?: readonly FieldChange[];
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
   * `deriveSum` reads only the tag of a union's member, so members may share
   * one. For the others, a union's tags all differ. @internal
   */
  readonly readsOnlyTag?: boolean;

  /**
   * The strategy (Clone's) reads the type itself, so no type is refused for
   * what `meta` leaves out. Only `@derive` refuses a function field, going by
   * the text of its type. @internal
   */
  readonly readsType?: boolean;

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
   * As `probeField`, for a strategy that looks up instances only for primitives,
   * arrays and tuples: a field of any other type is refused by its text. @internal
   */
  probeOwnField?(ctx: MacroContext, fieldType: ts.Type): boolean;

  /**
   * The strategy uses generic instances (`eqSet`, for a `Set<Money>`). This is what
   * it does for a requirement of one that nothing fits, `string | null` in a
   * `Set<string | null>`: see {@link TakesApart}. @internal
   */
  readonly takeApart?: TakesApart["write"];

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
 * - `passedOver`: for the error of the derivation in progress, why it didn't
 *   use an instance that the resolver found for a type.
 * - `lacking`: the type the last failed field lookup was for (`Date` for a field
 *   `at?: Date[]`). Optional: a store made by an older build lacks it.
 * - `instanceNames`: the instances that the code of the derivation in progress
 *   uses, by what it calls them. Optional for the same reason.
 * - `cloneGen`: the state of the `Clone` derivation in progress.
 * - `at`: the declaration with the `@derive` in progress, for a warning.
 */
const derivationStore = sharedAcrossBuilds("derivations@4", () => ({
  strategies: new Map<string, GenericDerivation>(),
  mirrorTypes: new WeakMap<GenericMeta, MirrorTypes>(),
  scopeDependence: 0,
  structureDependence: 0,
  lambdaDepth: 0,
  passedOver: [] as string[],
  lacking: undefined as ts.Type | undefined,
  instanceNames: undefined as Map<string, ResolvedInstance> | undefined,
  cloneGen: undefined as CloneGen | undefined,
  at: undefined as ts.Node | undefined,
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
const DERIVATION_OUTPUT_FORMAT = 10;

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
  const { passedOver: outerPassedOver, at: outerAt } = deriveState;
  const ref = typeclassRefOf(typeclass);
  derivingTypeclass = ref;
  Object.assign(deriveState, { passedOver: [], at: node });
  const trace: ResolutionAttempt[] = [];
  const derive = (): DerivationResult => {
    try {
      return deriveViaGeneric(ctx, ref, typeName, node, concreteType, knownSymbol, trace);
    } catch (e) {
      if (isFieldFailure(e)) return failedFor(e, trace);
      const ambiguous = isAmbiguousField(e) ? e : undefined;
      if (!ambiguous && !isDerivationRefused(e)) throw e;
      trace.push({
        step: "code-generation",
        target: `${ref.name}<${typeName}>`,
        result: "rejected",
        reason: isDerivationRefused(e)
          ? e.reason
          : `for the field \`${ambiguous!.field}\`, ${ambiguous!.message}`,
      });
      return { expression: null, trace, ambiguous };
    }
  };
  try {
    const { result, uses, changes } = withFieldUses(derive, takesApartFor(ref));
    if (result.expression) Object.assign(result, { fieldUses: uses, fieldChanges: changes });
    else {
      for (const reason of new Set(deriveState.passedOver)) {
        result.trace.push({
          step: "explicit-instance",
          target: ref.name,
          result: "not-found",
          reason,
        });
      }
    }
    return result;
  } finally {
    derivingTypeclass = outer;
    Object.assign(deriveState, { passedOver: outerPassedOver, at: outerAt });
  }
}

/** What the strategy for `typeclass` does with the requirements of a generic instance, if it uses those. */
function takesApartFor(typeclass: TypeclassRef): TakesApart | undefined {
  const write = getGenericDerivation(typeclass)?.takeApart;
  return write && { typeclass, write };
}

/** The result of a derivation that `e` stopped. */
function failedFor(e: FieldFailure, trace: ResolutionAttempt[]): DerivationResult {
  return { expression: null, trace, failures: [e], failedFieldTypes: [e.failure.sought.type] };
}

/**
 * Can `typeclass` be derived for a declared type? For {@link missingInstancesFix}. Undefined when
 * its strategy reads no field instances from scope (Show, Ord, Hash): giving a field's type one
 * would not help.
 */
export function tryDeriveForFix(ctx: MacroContext, typeclass: TypeclassArg): TryDerive | undefined {
  const strategy = getGenericDerivation(typeclassRefOf(typeclass));
  if (!strategy?.probeField || !strategy.fieldTypeclass) return undefined;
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
  knownSymbol: ts.Symbol | undefined,
  /** Filled in here, also when this throws. */
  trace: ResolutionAttempt[]
): DerivationResult {
  const typeclassName = typeclass.name;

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

  const parameter = concreteType ? undefined : node?.typeParameters?.[0]?.name.text;
  if (parameter) {
    const instance = suggestedInstanceName(typeclassName, `${typeName}<string>`);
    throw new DerivationRefused(
      `${typeName} is generic, and one instance can't serve every ${parameter}. Declare one for ` +
        `each type that you use, such as export const ${instance} = ` +
        `derived<${typeclassName}<${typeName}<string>>>(), or write it by hand`
    );
  }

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
  if (typeSymbol) {
    refuseBuiltinUnder(ctx, concreteType ?? ctx.typeChecker.getDeclaredTypeOfSymbol(typeSymbol));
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
    // Every field is a function with an instance, or one that `meta` can't
    // name: only for a strategy that takes them, so not in the mirror, which
    // all of them share.
    const self = concreteType ?? ctx.typeChecker.getDeclaredTypeOfSymbol(typeSymbol);
    if (!meta && !self.isUnion()) {
      const takesFields = strategy.readsType
        ? dataProperties(ctx, self, false, true).length > 0
        : strategy.rejectsFunctionFields &&
          functionProperties(ctx, self).length > 0 &&
          functionFieldsIn(ctx, strategy, self).length === 0;
      if (takesFields) {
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
  if (types?.unionProblem && !strategy.readsOnlyTag) {
    genericMetaAttempt.result = "rejected";
    genericMetaAttempt.reason = notApart(types.unionProblem);
    trace.push(genericMetaAttempt);
    return { expression: null, trace, unionProblem: types.unionProblem };
  }
  const unnamed = types && !strategy.readsType && unnamedPartProblem(ctx, strategy, meta, types);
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

  if (node && types && strategy.readsType && meta.kind === "product") {
    const failures = uncopiedFunctions(ctx, typeclass, types.self);
    if (failures.length > 0) {
      const failedFieldTypes = failures.map((f) => f.failure.sought.type);
      return { expression: null, trace, failures, failedFieldTypes };
    }
  }

  // Step 3: Check all fields have the required instances (product types only —
  // sum types are checked per variant during code generation)
  let failedField: DerivationResult["failedField"];
  const failedFieldTypes: (ts.Type | undefined)[] = [];
  const failures: FieldFailure[] = [];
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
    const passedOver = deriveState.passedOver.length;
    let hasInstance = strategy.hasFieldInstance(fieldType);
    let via = "";
    let lacking = fieldTsType;
    const field = variant ? `${variant}.${fieldName}` : fieldName;
    if (!hasInstance && fieldTsType && strategy.probeField) {
      deriveState.lacking = undefined;
      let failure: Failure | undefined;
      try {
        hasInstance = inField(fieldName, () => strategy.probeField!(ctx, fieldTsType));
        failure = deriveState.lacking && lastMissed(deriveState.lacking);
      } catch (e) {
        if (!isFieldFailure(e)) throw e;
        failure = e.failure;
      }
      lacking = failure?.sought.type ?? deriveState.lacking ?? fieldTsType;
      if (!hasInstance && failure) failures.push(new FieldFailure(field, failure));
      // Name the instance the field goes through, when it is one from scope.
      const ref = hasInstance && instanceForTrace(ctx, tc, fieldTsType);
      if (ref) via = ` (instance ${ref})`;
    }
    if (!hasInstance && fieldTsType && strategy.probeOwnField) {
      hasInstance = inField(fieldName, () => strategy.probeOwnField!(ctx, fieldTsType));
      if (hasInstance) noteFirstDerived();
    }
    genericMetaAttempt.children!.push({
      step: "field-check",
      target: `field \`${field}\`: ${fieldType}`,
      result: hasInstance ? "found" : "rejected",
      reason: hasInstance ? `${fieldType} has ${tc.name}${via}` : `${fieldType} lacks ${tc.name}`,
    });
    // Of an object, an instance would change nothing: these derives look for none yet (PEP-073, Wave 2).
    const looksForOne =
      !!strategy.probeField || (!!fieldTsType && isHandledInPlace(ctx, fieldTsType));
    if (hasInstance) deriveState.passedOver.length = passedOver;
    else failedFieldTypes.push(looksForOne ? lacking : undefined);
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
      return { expression: null, trace, failedField, failedFieldTypes, failures };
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
      const passedOver = deriveState.passedOver.length;
      if (variantInstanceRef(ctx, strategy.fieldTypeclass!, vt, true)) return;
      const variant = meta.variants?.[vi]?.typeName;
      const missing = variantFields(ctx, vt, meta.discriminant!).filter(
        (f) => !checkField(f.name, ctx.typeChecker.typeToString(f.type), f.type, variant)
      );
      if (missing.length > 0) allFieldsOk = false;
      else deriveState.passedOver.length = passedOver;
    });
    if (!allFieldsOk) {
      genericMetaAttempt.result = "rejected";
      genericMetaAttempt.reason = "one or more variant fields lack required instance";
      trace.push(genericMetaAttempt);
      return { expression: null, trace, failedField, failedFieldTypes, failures };
    }
  }

  trace.push(genericMetaAttempt);

  // L2: disk cache keyed by structure PLUS the type's name and declaring
  // file (the generated code embeds the type name, e.g. `Point(...)`).
  // Nor does the key say which instances are in scope for primitives and arrays.
  const diskCache =
    ownBuiltins.has(strategy) && !hasOwnInstances(ctx, typeclass) ? ctx.expansionCache : undefined;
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
  const outerInstances = deriveState.instanceNames;
  const instances = (deriveState.instanceNames = new Map<string, ResolvedInstance>());
  let code: string | null;
  try {
    code = generateDerivationCode(strategy, ctx, typeName, meta);
  } finally {
    deriveState.instanceNames = outerInstances;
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
  refuseHiddenInstance(ctx, typeclass, expression, instances);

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

/** How to give an instance another name in this file. */
function otherName(ctx: MacroContext, { name }: TypeclassRef, resolved: ResolvedInstance): string {
  const { source, importSpecifier, exportName, declaredFor, forType } = resolved;
  if (source === "local-scope" || !importSpecifier) return "Rename the constant.";
  const [exported, member] = exportName.split(".");
  const type = ctx.typeChecker.typeToString(declaredFor ?? forType);
  // `Money.Eq` comes with `Money`, which is a type too.
  const other = member ? `${exported}Type` : freeInstanceName(ctx, name, type);
  const named = exported === "default" ? other : `{ ${exported} as ${other} }`;
  return `Import it under another name: import ${named} from "${importSpecifier}"`;
}

/** Refuses `code` that uses one of `instances` where a name of its own hides it. */
function refuseHiddenInstance(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  code: ts.Node,
  instances: ReadonlyMap<string, ResolvedInstance>
): void {
  const name = instances.size > 0 && hiddenName(code, instances);
  if (!name) return;
  throw new DerivationRefused(
    `derived code can't use the instance '${name}': it uses the name ` +
      `'${name}' itself. ${otherName(ctx, typeclass, instances.get(name)!)}`
  );
}

/** One of `names` that `code` declares, as a parameter or a variable. */
function hiddenName(code: ts.Node, names: ReadonlyMap<string, unknown>): string | undefined {
  const isDeclared =
    (ts.isParameter(code) || ts.isVariableDeclaration(code)) &&
    ts.isIdentifier(code.name) &&
    names.has(code.name.text);
  if (isDeclared) return (code.name as ts.Identifier).text;
  return ts.forEachChild(code, (child) => hiddenName(child, names));
}

/**
 * Thrown by a derivation strategy that can see the type cannot be derived
 * soundly (a class with `#private` members has no field-wise Clone): the
 * reason becomes the trace entry, so the TS9106 the caller reports says why.
 */
export class DerivationRefused extends Error {
  constructor(readonly reason: string) {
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
  return strategy.deriveSum(ctx, typeName, meta);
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

/**
 * A class's `get`/`set` pair: computed from other state, holding none of its
 * own. By declaration, so also in a type made from the class (`Readonly<C>`).
 */
function isComputedProperty(prop: ts.Symbol): boolean {
  return prop.declarations?.some((d) => ts.isAccessor(d) && ts.isClassLike(d.parent)) ?? false;
}

/** A data (non-method) property of a type. */
interface DataProperty {
  readonly name: string;
  /** The symbol that is its key, as an expression; its `name` is then for messages. */
  readonly key?: string;
  readonly type: ts.Type;
  readonly optional: boolean;
}

/**
 * Data properties of a type that `value.name` reads, with their types; with
 * `unnamed`, also the others, by the checker's own names for them.
 */
function dataProperties(
  ctx: MacroContext,
  type: ts.Type,
  warn: boolean,
  unnamed = false
): DataProperty[] {
  const checker = ctx.typeChecker;
  const out: DataProperty[] = [];
  for (const prop of fieldsAsWritten(ctx.typeChecker, type).fields) {
    if (!unnamed && unnamedProperty(prop)) continue;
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
    });
  }
  return out;
}

/** The fields {@link dataProperties} leaves out because their values are functions. */
function functionProperties(ctx: MacroContext, type: ts.Type): DataProperty[] {
  return type
    .getProperties()
    .filter(
      (p) => !(p.flags & ts.SymbolFlags.Method) && !isComputedProperty(p) && !unnamedProperty(p)
    )
    .map((p) => ({
      name: p.name,
      type: ctx.typeChecker.getTypeOfSymbol(p),
      optional: (p.flags & ts.SymbolFlags.Optional) !== 0,
    }))
    .filter((p) => p.type.getCallSignatures().length > 0);
}

/**
 * {@link functionProperties} of the product that `meta` describes. For a
 * strategy that `rejectsFunctionFields`, each has an instance of its own by
 * the time the code is generated.
 */
function unlistedFunctions(ctx: MacroContext, meta: GenericMeta): DataProperty[] {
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
  variant: ts.Type
): boolean {
  return (
    strategy.fieldTypeclass !== null &&
    variantInstanceRef(ctx, strategy.fieldTypeclass, variant, true) !== undefined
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
    if (reason && !hasVariantInstance(ctx, strategy, variant)) {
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
    .filter((p) => holdsFunction(ctx, p.type))
    .flatMap((p) => {
      const before = deriveState.passedOver.length;
      const hasInstance = strategy.probeField?.(ctx, p.type);
      const passedOver = deriveState.passedOver.splice(before);
      return hasInstance
        ? []
        : [{ name: p.name, type: checker.typeToString(p.type), variant, passedOver }];
    });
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
    return found.length > 0 && !hasVariantInstance(ctx, strategy, variant) ? found : [];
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

/**
 * The fields whose type is written with a function that `Clone` has no instance
 * for. `derived<Clone<T>>()` shares it between the copies; `@derive` asks.
 */
function uncopiedFunctions(ctx: MacroContext, tc: TypeclassRef, type: ts.Type): FieldFailure[] {
  const lookUp = (t: ts.Type): Failure | undefined =>
    fieldInstance(ctx, tc, t, { probe: true }) ? undefined : lastMissed(t);
  const failureOf = ({ name, type: whole }: DataProperty): FieldFailure | undefined => {
    const t = ctx.typeChecker.getNonNullableType(whole);
    const part = functionIn(ctx, t);
    try {
      const failure = part && lookUp(t) && lookUp(part);
      if (!failure) return undefined;
      const sought = { typeclass: tc, type: t };
      const steps = part === t ? [] : [{ sought, needs: failure.sought }];
      return new FieldFailure(name, { ...failure, steps });
    } catch (e) {
      if (isFieldFailure(e)) return e;
      throw e;
    }
  };
  return [...dataProperties(ctx, type, false, true), ...functionProperties(ctx, type)].flatMap(
    (p) => inField(p.name, () => failureOf(p)) ?? []
  );
}

/** A function in a value of `type`: itself, in a container or in an object without a name. */
function functionIn(ctx: MacroContext, type: ts.Type, depth = 0): ts.Type | undefined {
  const checker = ctx.typeChecker;
  if (isFunctionType(type) || isLibFunction(ctx, type)) return type;
  if (depth > 5) return undefined;
  const isWritten =
    !type.aliasSymbol && !!type.symbol && !!(type.symbol.flags & ts.SymbolFlags.TypeLiteral);
  const parts = type.isUnion()
    ? type.types
    : checker.isTupleType(type) || isLibType(ctx, type)
      ? checker.getTypeArguments(type as ts.TypeReference)
      : isWritten
        ? type.getProperties().map((p) => checker.getTypeOfSymbol(p))
        : [];
  for (const part of parts) {
    const found = functionIn(ctx, part, depth + 1);
    if (found) return found;
  }
  return undefined;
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
    const found = unionDiscriminant(typeChecker, unionTypes);
    const discriminant = "problem" in found ? found.shared : found;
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
      unionProblem: "problem" in found ? found.problem : undefined,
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
const STD_DEBUG = stdTypeclass("Debug");
const STD_DEFAULT = stdTypeclass("Default");
const STD_JSON = stdTypeclass("Json");
const STD_TYPEGUARD = stdTypeclass("TypeGuard");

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
 * The declaration of `t` that carries a `@derive(...)` of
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

/** Notes the instances for types close to `t`, for the error if the derivation fails. */
function noteNearInstances(ctx: MacroContext, tc: TypeclassRef, t: ts.Type): void {
  for (const why of findNearInstances(ctx, tc, t)) {
    deriveState.passedOver.push(`${why}. ${nearInstanceAdvice(ctx, tc.name, t)}`);
  }
}

/**
 * Code text referencing an instance of `tc` for the (non-nullish) type `t`,
 * as seen from `ctx.sourceFile`: an in-scope `@impl` value
 * (imported on demand for a module-scan hit), or the `Type.TC` companion of
 * a `@derive(TC)` type that is declared in this file or value-imported into
 * it. Returns undefined when nothing suitable is in scope.
 */
function fieldInstanceRef(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  {
    probe = false,
    exact = false,
    optional = false,
    inPlace = exact,
  }: {
    /** Only check availability: no import is injected, scope use not recorded. */
    probe?: boolean;
    /** Look up `t` as written, `null`/`undefined` included (default: its non-nullish part). */
    exact?: boolean;
    /** `t` is that of an optional field, whose `undefined` isn't written. */
    optional?: boolean;
    /** Whether the derive can do without the instance, and handle the value in place. */
    inPlace?: boolean;
  } = {}
): string | undefined {
  const checker = ctx.typeChecker;
  const ref = fieldTypeclassRef(tc);
  const base = exact ? t : splitNullable(ctx, t).base;
  if (takesApart(ref)) {
    // Without one for `A | null`, the derive uses the one for `A`.
    const present = (): Found | undefined =>
      fieldInstance(ctx, ref, splitNullable(ctx, t).base, { probe: true });
    const without = (): boolean | Found => (exact && present()) || (!exact && inPlace);
    const found = fieldInstance(ctx, ref, base, { probe, optional, inPlace: without });
    if (found) return refText(ctx, found, probe);
    noteNearInstances(ctx, ref, base);
    if (!exact) deriveState.lacking = base;
    return undefined;
  }
  const companion = (): string | undefined => {
    const derive = declaresDerive(ctx, base, ref);
    const symbol = base.aliasSymbol ?? base.symbol;
    const name = derive && symbol && valueNameOf(ctx, symbol);
    if (!name || !IDENT_RE.test(name)) return undefined;
    if (!probe) deriveState.scopeDependence++;
    return `${name}.${derive.member}`;
  };
  const use = (resolved: ResolvedInstance): string => {
    if (probe) return resolved.localName ?? resolved.exportName;
    const now = recordFound(ctx, ref, base, resolved, inPlace);
    notePrevious(ctx, { typeclass: ref, type: base }, { now });
    return refText(ctx, now);
  };
  try {
    const r = resolveInstance(ctx, ref, base);
    if (!r) {
      const own = companion();
      if (!probe) notePrevious(ctx, { typeclass: ref, type: base }, { nowText: own });
      if (own) return own;
      noteNearInstances(ctx, ref, base);
      if (!exact) deriveState.lacking = base;
      return undefined;
    }
    if (r.kind === "resolved") {
      const { declaredFor } = r;
      if (declaredFor && !isSameReference(checker, base, declaredFor)) {
        // The type's own derive goes first. The resolver doesn't see one that
        // comes later in the file, which isn't expanded yet.
        const own = companion();
        if (own) return own;
      }
      return use(r);
    }
    const own = companion();
    if (own) return own;
    const settled = settleTie(ctx, ref, base, r.candidates, inPlace);
    return settled && use(settled);
  } catch (e) {
    if (isAmbiguousField(e)) throw e;
    ctx.reportWarning(
      ctx.sourceFile,
      `derive: instance lookup for ${tc.name}<${checker.typeToString(base)}> failed ` +
        `(${e instanceof Error ? e.message : String(e)}); trying the @derive companion instead.`
    );
  }
  return companion();
}

/** The instance that a field of type `t` goes through, if there is one for all of it. */
function instanceForTrace(ctx: MacroContext, tc: TypeclassKey, t: ts.Type): string | undefined {
  try {
    return fieldInstanceRef(ctx, tc, t, { probe: true });
  } catch (e) {
    // The field has its code: this only looked for one name to give.
    if (isFieldFailure(e) || isAmbiguousField(e)) return undefined;
    throw e;
  }
}

/** {@link fieldInstanceRef} for a member of a union, whose fields are handled in place without one. */
function variantInstanceRef(
  ctx: MacroContext,
  tc: TypeclassKey,
  variant: ts.Type,
  probe = false
): string | undefined {
  return fieldInstanceRef(ctx, tc, variant, { probe, inPlace: true });
}

function printRef(e: ts.Expression | ts.TypeNode): string {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return `${printRef(e.expression)}.${e.name.text}`;
  return ts
    .createPrinter()
    .printNode(ts.EmitHint.Unspecified, e, ts.createSourceFile("", "", ts.ScriptTarget.Latest));
}

/** Code text for an instance; with `probe`, only for a message: nothing is imported. */
function refText(ctx: MacroContext, found: Found, probe = false): string {
  if (probe) return foundText(found);
  deriveState.scopeDependence++;
  const code = buildFound(ctx, found);
  const { instanceNames } = deriveState;
  const note = (part: Part): void => {
    if (isTakenApart(part)) return;
    const { resolved } = part.instance;
    instanceNames?.set(printRef(buildInstanceReference(ctx, resolved)).split(".")[0], resolved);
    part.needs.forEach(note);
  };
  note(found);
  return printRef(code);
}

/**
 * The function that writes the instance for a type that a derive takes apart, from
 * the text that `write` gives.
 */
function writeApart(ctx: MacroContext, tc: TypeclassKey, write: () => string): ts.Expression {
  const { lambdaDepth, instanceNames } = deriveState;
  const instances = new Map<string, ResolvedInstance>();
  Object.assign(deriveState, { lambdaDepth: 0, instanceNames: instances });
  try {
    const code = parseDerivedExpression(ctx, write());
    refuseHiddenInstance(ctx, fieldTypeclassRef(tc), code, instances);
    return ts.isParenthesizedExpression(code) ? code.expression : code;
  } finally {
    Object.assign(deriveState, { lambdaDepth, instanceNames });
  }
}

/** Code text for {@link ownInstance}'s answer, and the values that it isn't for. */
function ownRef(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  options: OwnLookup = {}
): { ref: string; besides: OwnInstance["besides"] } | undefined {
  const own = ownInstance(ctx, fieldTypeclassRef(tc), t, options);
  if (!own) return undefined;
  // Without `strictNullChecks`, the type doesn't say that a value may be null.
  const besides = nullsHidden(ctx) ? "null and undefined" : own.besides;
  return { ref: refText(ctx, own.found, options.probe), besides };
}

/** {@link ownKinds}, each with the code text for its instance. */
function ownKindRefs(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  options: OwnLookup = {}
): { kind: string; ref: string }[] {
  return ownKinds(ctx, fieldTypeclassRef(tc), t, options).map(({ kind, found }) => ({
    kind,
    ref: refText(ctx, found, options.probe),
  }));
}

/** The test that `x` of type `t` is `null` or `undefined`: only whichever of them it can be. */
function isNothing(t: ts.Type, x: string, optional = false): string {
  const members = t.isUnion() ? t.types : [t];
  const isNull = members.some((m) => m.flags & ts.TypeFlags.Null);
  const isUndefined = optional || members.some(isUndefinedType);
  return isNull === isUndefined ? `${x} == null` : `${x} === ${isNull ? "null" : "undefined"}`;
}

/**
 * How a derive handles a value that has an instance of its own somewhere in
 * it: the value itself, some of its kinds, or its elements ({@link ownExpr}).
 */
interface OwnForm {
  readonly tc: TypeclassKey;
  /** A call of the instance `ref`. */
  call(ref: string, x: string): string;
  /** A value `x` of type `t` that is `null` or `undefined`. */
  nothing(x: string, t: ts.Type): string;
  /** The test for that, if it isn't {@link isNothing}. */
  isNothing?(t: ts.Type, x: string): string;
  /** An array or tuple, for whose elements `each` is the callback. */
  list?(x: string, each: string): string;
  /** What the derive does without an instance, or null if it can't. */
  inPlace(t: ts.Type, x: string): string | null;
  /** For the elements of an array or tuple, if they are handled in another way. */
  readonly element?: OwnForm;
  /** `x` was read from JSON: `typeof` doesn't tell which instance it is for. */
  readonly reads?: boolean;
  /** `inPlace` has code for every type, and isn't to be called only to see if it has. */
  readonly handlesAll?: boolean;
}

/**
 * The code for `x` of type `t`, by its own instance where it has one (see
 * {@link OwnForm}). Without any, it is what the derive does in place.
 */
function ownExpr(
  ctx: MacroContext,
  form: OwnForm,
  t: ts.Type,
  x: string,
  options: Omit<OwnLookup, "inPlace"> = {}
): string | null {
  const own = ownRef(ctx, form.tc, t, {
    ...options,
    inPlace: () => form.handlesAll || inPlaceOnly(() => form.inPlace(t, x) !== null),
  });
  const isAbsent = (): string => form.isNothing?.(t, x) ?? isNothing(t, x, options.optional);
  if (own) {
    const call = form.call(own.ref, x);
    if (own.besides === "nothing") return call;
    const isBesides = own.besides === "undefined" ? `${x} === undefined` : isAbsent();
    return `(${isBesides} ? ${form.nothing(x, t)} : ${call})`;
  }
  if (!usesOwn(ctx, fieldTypeclassRef(form.tc), t, options)) return form.inPlace(t, x);
  const { base, nullable } = splitNullable(ctx, t);
  const { probe } = options;
  if (nullable) {
    const inner = ownExpr(ctx, form, base, x, { probe });
    return inner && `(${isAbsent()} ? ${form.nothing(x, t)} : ${inner})`;
  }
  const kinds = ownKindRefs(ctx, form.tc, base, { probe });
  if (kinds.length > 0) {
    if (form.reads) {
      throw new UndecidableField(
        `nothing tells which value of ${ctx.typeChecker.typeToString(base)} the instance ` +
          `${kinds[0].ref} is for, once it is written. Declare an instance for the whole type`
      );
    }
    return kinds.reduceRight<string | null>(
      (rest, { kind, ref }) =>
        rest && `(typeof ${x} === "${kind}" ? ${form.call(ref, `(${x} as any)`)} : ${rest})`,
      form.inPlace(base, x)
    );
  }
  if (!form.list) return form.inPlace(t, x);
  const d = deriveState.lambdaDepth++;
  const [element, index] = [`__e${d}`, `__i${d}`];
  try {
    const each = elementCode(ctx, base, index, `${x}.length`, (e) =>
      ownExpr(ctx, form.element ?? form, e, element, { probe })
    );
    // Tuples whose elements differ need to know which one it is.
    const params = each?.includes(index) ? `${element}: any, ${index}: number` : `${element}: any`;
    return each && form.list(x, `(${params}) => ${each}`);
  } finally {
    deriveState.lambdaDepth--;
  }
}

/**
 * The code for the element at `index` of an array or tuple `t`, or of a union
 * of them whose elements are all of one type: `codeOf` by the element's type.
 * Null if `codeOf` can't write one of them.
 */
function elementCode(
  ctx: MacroContext,
  t: ts.Type,
  index: string,
  length: string,
  codeOf: (element: ts.Type, optional: boolean) => string | null
): string | null {
  const [first, ...more] = arrayLikeElementTypes(ctx, t) ?? [];
  if (more.length === 0) return codeOf(first, hasOptionalElement(ctx, t));
  if (!ctx.typeChecker.isTupleType(t)) {
    throw new UndecidableField(
      `it can be any of ${ctx.typeChecker.typeToString(t)}, whose elements have instances of ` +
        `their own that differ. Declare an instance for the whole type`
    );
  }
  const elements = ctx.typeChecker.getTypeArguments(t as ts.TypeReference);
  const { elementFlags } = (t as ts.TupleTypeReference).target;
  const codes = elements.map((e, i) =>
    codeOf(e, (elementFlags[i] & ts.ElementFlags.Optional) !== 0)
  );
  if (codes.includes(null)) return null;
  if (new Set(codes).size === 1) return codes[0];
  const rest = elementFlags.findIndex((f) => f & ts.ElementFlags.Variable);
  // Those before the rest element by their index, those after it from the end.
  const last = rest < 0 ? codes.length - 1 : rest;
  const tests = codes.map((_, i) =>
    i < last ? `${index} === ${i}` : `${index} === ${length} - ${codes.length - i}`
  );
  const others = codes.flatMap((code, i) => (i === last ? [] : [`${tests[i]} ? ${code} : `]));
  return `(${others.join("")}${codes[last]})`;
}

/** Is `t` a tuple with an element that can be left out, or a union with one? */
function hasOptionalElement({ typeChecker: checker }: MacroContext, t: ts.Type): boolean {
  return (t.isUnion() ? t.types : [t]).some(
    (m) =>
      checker.isTupleType(m) &&
      (m as ts.TupleTypeReference).target.elementFlags.some((f) => f & ts.ElementFlags.Optional)
  );
}

/**
 * Equality expression for two field values `x`/`y` of type `t` — an Eq that is
 * in scope for the type ({@link ownInstance} for one compared in place),
 * inlined `===` for primitives, element-wise for arrays; nullable values are
 * guarded. Returns null when no Eq is available.
 */
function eqExpr(
  ctx: MacroContext,
  t: ts.Type,
  x: string,
  y: string,
  /** `probe`: only check that a comparison can be built: no import injected. */
  options: Omit<OwnLookup, "inPlace"> = {}
): string | null {
  const { probe = false, optional = false } = options;
  const { base, nullable: isNullable } = splitNullable(ctx, t);
  // With `exactOptionalPropertyTypes`, only `optional` says that the value can be absent.
  const nullable = isNullable || optional;
  const own = ownRef(ctx, STD_EQ, t, {
    ...options,
    inPlace: () => inPlaceOnly(() => eqExpr(ctx, t, x, y, { probe: true }) !== null),
  });
  if (own) {
    const call = `${own.ref}.equals(${x}, ${y})`;
    if (own.besides === "nothing") return call;
    const isNot = own.besides === "undefined" ? "!== undefined" : "!= null";
    return `(${x} === ${y} || (${x} ${isNot} && ${y} ${isNot} && ${call}))`;
  }
  if (isPrimitiveLike(t)) {
    const kinds = ownKindRefs(ctx, STD_EQ, t, { probe });
    return kinds.reduceRight(
      (rest, { kind, ref }) =>
        `(typeof ${x} === "${kind}" && typeof ${y} === "${kind}" ? ` +
        `${ref}.equals(${x} as any, ${y} as any) : ${rest})`,
      `${x} === ${y}`
    );
  }
  // An instance for the type as written, null included (`Eq<GeoJsonProperties>`
  // for `{ [k: string]: any } | null`), compares it whole.
  if (nullable && !arrayLikeElementTypes(ctx, base)) {
    const exact = fieldInstanceRef(ctx, STD_EQ, t, { probe, exact: true, optional });
    if (exact) {
      const call = `${exact}.equals(${x}, ${y})`;
      if (!optional) return call;
      return `(${x} === ${y} || (${x} !== undefined && ${y} !== undefined && ${call}))`;
    }
  }
  let inner: string | null;
  const elems = arrayLikeElementTypes(ctx, base);
  if (elems) {
    // Arrays, tuples, and unions of them (GeoJSON's BBox): same length, and
    // equal element by element, with `findIndex`, because `every` skips the
    // holes of an array. Elements of several types are told apart by their
    // index, if `===` doesn't compare them all.
    const elem = elems.length === 1 ? elems[0] : undefined;
    const ref = fieldTypeclassRef(STD_EQ);
    const byType = !elems.every(isPrimitiveLike) || elems.some((el) => usesOwn(ctx, ref, el));
    const element = (el: ts.Type, a: string, b: string, optional: boolean): string | null =>
      inPart(ctx, ref, base, el, () => eqExpr(ctx, el, a, b, { probe, optional }));
    // Inside the callback, TypeScript no longer narrows a nullable `y` by the
    // `!= null` guard around it.
    const yi = `${nullable ? `${y}!` : y}[__i${deriveState.lambdaDepth}]`;
    const d = deriveState.lambdaDepth++;
    try {
      const e = elem
        ? element(elem, `__e${d}`, yi, hasOptionalElement(ctx, base))
        : !byType
          ? `__e${d} === ${yi}`
          : ctx.typeChecker.isTupleType(base) || elems.every(isPrimitiveLike)
            ? elementCode(ctx, base, `__i${d}`, `${x}.length`, (el, optional) =>
                element(el, `(__e${d} as any)`, `(${yi} as any)`, optional)
              )
            : null;
      inner =
        e === null
          ? null
          : `(${x}.length === ${y}.length && ${x}.findIndex((__e${d}, __i${d}) => !(${e})) === -1)`;
    } finally {
      deriveState.lambdaDepth--;
    }
  } else if (isPrimitiveLike(base)) {
    inner = `${x} === ${y}`;
  } else {
    const ref = fieldInstanceRef(ctx, STD_EQ, base, { probe });
    inner = ref ? `${ref}.equals(${x}, ${y})` : null;
  }
  if (inner === null) return null;
  return nullable ? `(${x} === ${y} || (${x} != null && ${y} != null && ${inner}))` : inner;
}

/** An `Eq` for a type inside a container that nothing fits: compares it as a field of that type. */
function eqApart(ctx: MacroContext, t: ts.Type): TakenApart["apart"] | Failure | undefined {
  deriveState.lacking = undefined;
  try {
    if (eqExpr(ctx, t, "a", "b", { probe: true }) === null) {
      const { lacking } = deriveState;
      return lacking && lacking !== t ? lastMissed(lacking) : undefined;
    }
  } catch (e) {
    if (isFieldFailure(e)) return e.failure;
    throw e;
  }
  return (isTyped) =>
    writeApart(ctx, STD_EQ, () => {
      const code = eqExpr(ctx, t, "a", "b");
      const params = isTyped ? "(a, b)" : "(a: any, b: any)";
      return `({ equals: ${params} => ${code}, notEquals: ${params} => !(${code}) })`;
    });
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
      const inner = `(${x}.length === ${y}.length && ${x}.findIndex((__e${d}, __i${d}) => !(${e})) === -1)`;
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
  if (types) {
    const optional = mirrorTypes.get(meta)?.optional[i];
    return inField(name, () => eqExpr(ctx, types[i], x, y, { optional }));
  }
  return eqExprFromText(meta.fieldTypes![i], x, y);
}

/** Refuses to take a type apart into its fields when it holds more than those ({@link builtinUnder}). */
function refuseBuiltinUnder(ctx: MacroContext, type: ts.Type): void {
  const builtin = builtinUnder(ctx.program, type);
  if (!builtin) return;
  const [name, under] = [type, builtin].map((t) => ctx.typeChecker.typeToString(t));
  throw new DerivationRefused(
    `${name === under ? "it" : name} is a ${under} underneath, and only the methods of a built-in ` +
      `reach what it holds, so a derive can't see it. Make the ${under} a field of the type, or ` +
      `write the instance by hand`
  );
}

/** Data fields of a sum variant, excluding the discriminant. */
function variantFields(ctx: MacroContext, vt: ts.Type, discriminant: string): DataProperty[] {
  refuseBuiltinUnder(ctx, vt);
  return [
    ...dataProperties(ctx, vt, false).filter((p) => p.name !== discriminant),
    ...symbolFields(ctx, vt),
  ];
}

/** Ord compares field by field, so it refuses a type whose fields no declaration puts in an order. */
function refuseUnwrittenOrder(ctx: MacroContext, type: ts.Type): void {
  const { unwritten } = fieldsAsWritten(ctx.typeChecker, type);
  if (unwritten.length === 0) return;
  throw new DerivationRefused(
    `Ord compares fields in the order they are written, and no declaration writes one for ` +
      `${unwritten.map((f) => f.name).join(", ")} of ${ctx.typeChecker.typeToString(type)}. ` +
      `Declare the fields in an interface, or list their names in a type of its own ` +
      `(\`type Key = "a" | "b"\`) and use that.`
  );
}

/** Each tag once, for a strategy that {@link GenericDerivation.readsOnlyTag}. */
function tagsOf(meta: GenericMeta): string[] {
  return [...new Set(meta.variants?.map((v) => v.tag))];
}

/**
 * The instance that makes a value for a field of type `t` (`Default`,
 * `Monoid`): only one for the type as written. A field that can be left out,
 * or be `null`, starts as `undefined`.
 */
function wholeRef(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  options: OwnLookup
): string | undefined {
  const own = ownInstance(ctx, fieldTypeclassRef(tc), t, { ...options, probe: true });
  return own?.besides === "nothing" ? ownRef(ctx, tc, t, options)?.ref : undefined;
}

/** Does {@link combineExpr} have a way of its own for `t`? It looks up an instance for any other type. */
function isCombinedInPlace(ctx: MacroContext, t: ts.Type): boolean {
  const kinds =
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.StringLike |
    ts.TypeFlags.BooleanLike;
  return (t.flags & kinds) !== 0 || arrayElementType(ctx, t) !== undefined;
}

/** Combine expression for Semigroup/Monoid fields. */
function combineExpr(
  ctx: MacroContext,
  tc: TypeclassKey,
  t: ts.Type,
  x: string,
  y: string,
  /** `probe`: only check that a combination can be built: no import injected. */
  options: Omit<OwnLookup, "inPlace"> = {}
): string | null {
  const { probe } = options;
  const { base, nullable } = splitNullable(ctx, t);
  const own = isCombinedInPlace(ctx, base) && ownRef(ctx, tc, t, options);
  if (own) {
    const call = `${own.ref}.combine(${x}, ${y})`;
    if (own.besides === "nothing") return call;
    const isBesides = own.besides === "undefined" ? "=== undefined" : "== null";
    return `(${x} ${isBesides} ? ${y} : ${y} ${isBesides} ? ${x} : ${call})`;
  }
  let inner: string | null;
  if (base.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) inner = `${x} + ${y}`;
  else if (base.flags & ts.TypeFlags.StringLike) inner = `${x} + ${y}`;
  else if (base.flags & ts.TypeFlags.BooleanLike) inner = `(${x} && ${y})`;
  else if (arrayElementType(ctx, base)) inner = `[...${x}, ...${y}]`;
  else {
    const ref = fieldInstanceRef(ctx, tc, base, { probe });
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

function emptyExpr(
  ctx: MacroContext,
  t: ts.Type,
  options: Omit<OwnLookup, "inPlace"> = {}
): string | null {
  const { probe } = options;
  const { base, nullable } = splitNullable(ctx, t);
  const own = isCombinedInPlace(ctx, base) && wholeRef(ctx, STD_MONOID, t, options);
  if (own) return `${own}.empty()`;
  if (nullable) return "undefined";
  if (base.flags & ts.TypeFlags.NumberLike) return "0";
  if (base.flags & ts.TypeFlags.BigIntLike) return "0n";
  if (base.flags & ts.TypeFlags.StringLike) return '""';
  if (base.flags & ts.TypeFlags.BooleanLike) return "true";
  if (arrayElementType(ctx, base)) return "[]";
  const ref = fieldInstanceRef(ctx, STD_MONOID, base, { probe });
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
  readsOnlyTag: true,
  fieldTypeclass: STD_SHOW,
  // A union's member is shown whole, with JSON.stringify, which leaves symbol keys out.
  handles: { product: ["named-symbol", "call"], variant: ["index"] },

  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean", "bigint"])),
  probeOwnField: (ctx, t) => showExprOf(ctx, t, "a", { probe: true }) !== null,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;

    const types = mirrorTypes.get(meta);
    const parts = meta.fieldNames.map((name, i) => {
      const [text, x] = [meta.fieldTypes![i], access("a", name)];
      const showExpr = types
        ? inField(name, () =>
            showExprOf(ctx, types.fieldTypes[i], x, { optional: types.optional[i] }, text)
          )
        : showFieldExpr(text, x);
      if (!showExpr) return null;
      return `\`${name} = \${${showExpr}}\``;
    });

    for (const f of unlistedSymbols(ctx, meta)) {
      const { optional } = f;
      const e = inField(f.name, () => showExprOf(ctx, f.type, accessField("a", f), { optional }));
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
  probeField: (ctx, t) => eqExpr(ctx, t, "a", "b", { probe: true }) !== null,
  probesSumFields: true,
  takeApart: eqApart,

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
      const { optional } = f;
      const c = inField(f.name, () =>
        eqExpr(ctx, f.type, accessField("a", f), accessField("b", f), { optional })
      );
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
      const ref = variantInstanceRef(ctx, STD_EQ, vt);
      if (ref) {
        cases.push(`case ${JSON.stringify(v.tag)}: return ${ref}.equals(a as any, b as any);`);
        continue;
      }
      // The variant's fields, through locals of the variant's type, so each
      // comparison is type-checked (and array callbacks are typed).
      const checks: string[] = [];
      for (const f of [...variantFields(ctx, vt, disc), ...functionProperties(ctx, vt)]) {
        const { optional } = f;
        const c = inField(f.name, () =>
          eqExpr(ctx, f.type, accessField("__a", f), accessField("__b", f), { optional })
        );
        if (c === null) return null;
        checks.push(c);
      }
      cases.push(
        checks.length === 0
          ? `case ${JSON.stringify(v.tag)}: return true;`
          : `case ${JSON.stringify(v.tag)}: { const __a = a as Extract<${typeName}, { ${objKey(disc)}: ${JSON.stringify(v.tag)} }>; ` +
              `const __b = b as typeof __a; return ${checks.join(" && ")}; }`
      );
    }

    const tagA = access("(a as any)", disc);
    const tagB = access("(b as any)", disc);
    return `(() => { const equals = (a: ${typeName}, b: ${typeName}): boolean => { if (${tagA} !== ${tagB}) return false; switch (${tagA}) { ${cases.join(" ")} default: return false; } }; return { equals, notEquals: (a: ${typeName}, b: ${typeName}): boolean => !equals(a, b) }; })()`;
  },
});

// Ord derivation via Generic (lexicographic)
registerBuiltinDerivation("Ord", {
  typeclassName: "Ord",
  fieldTypeclass: STD_ORD,
  dependsOn: [STD_EQ],
  rejectsFunctionFields: true,
  handles: { product: ["named-symbol"], variant: ["named-symbol"] },

  hasFieldInstance: (text) => ORDERED_TEXTS(text),
  probeOwnField: isOrdered,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);
    if (types) refuseUnwrittenOrder(ctx, types.self);
    const fields = meta.fieldNames.map((name, i) => ({
      name,
      shape: types
        ? inField(name, () => ordShape(ctx, types.fieldTypes[i], types.optional[i]))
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
      const ref = variantInstanceRef(ctx, STD_ORD, vt);
      if (ref) {
        cases.push(`case ${JSON.stringify(v.tag)}: return ${ref}.compare(a as any, b as any)`);
        continue;
      }
      refuseUnwrittenOrder(ctx, vt);
      const fields = variantFields(ctx, vt, disc);
      const others = fields.filter((f) => !isOrderedPrimitive(splitNullable(ctx, f.type).base));
      if (others.length > 0) noteFirstDerived();
      const unordered = others.find((f) => !hasOwnOrd(ctx, f));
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

  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean", "bigint"])),
  probeOwnField: (ctx, t) => hashExprOf(ctx, t, "a", { probe: true }) !== null,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;

    const types = mirrorTypes.get(meta);
    const hashSteps = meta.fieldNames.map((name, i) => {
      const optional = types?.optional[i] === true;
      const [text, x] = [meta.fieldTypes![i], access("a", name)];
      const hashExpr = types
        ? inField(name, () => hashExprOf(ctx, types.fieldTypes[i], x, { optional }, text))
        : primitiveHashExpr(text, x, nullsHidden(ctx));
      if (!hashExpr) return null;
      return `h = ((h << 5) + h) ^ (${hashExpr})`;
    });

    for (const f of unlistedSymbols(ctx, meta)) {
      const { optional } = f;
      const e = inField(f.name, () => hashExprOf(ctx, f.type, accessField("a", f), { optional }));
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
      const seed = vi * 2654435761;
      const ref = variantInstanceRef(ctx, STD_HASH, vt);
      if (ref) {
        cases.push(
          `case ${JSON.stringify(v.tag)}: return (${seed} ^ ${ref}.hash(a as any)) >>> 0;`
        );
        continue;
      }
      const steps: string[] = [];
      for (const f of variantFields(ctx, vt, disc)) {
        const { optional } = f;
        const e = inField(f.name, () =>
          hashExprOf(ctx, f.type, accessField("(a as any)", f), { optional })
        );
        if (!e) return null;
        if (!primitiveHashExpr(ctx.typeChecker.typeToString(f.type), "a", false)) {
          noteFirstDerived();
        }
        steps.push(`h = ((h << 5) + h) ^ (${e})`);
      }
      cases.push(
        `case ${JSON.stringify(v.tag)}: { let h = ${seed}; ${steps.join("; ")}; return h >>> 0; }`
      );
    }
    return `({ hash: (a: ${typeName}): number => { switch (${access("(a as any)", disc)}) { ${cases.join(" ")} default: return 0; } } })`;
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
  /** What the derivation is for, as the user wrote it (`Feature`). */
  rootTypeName: string;
  /** Hoisted helpers (`const cloneGeometry = <fn>;`), in creation order. */
  helpers: Array<{ name: string; fn: string }>;
  /** References to each helper in generated code. */
  helperRefs: Map<string, number>;
  /** Helper name per type: discriminated unions, and types that contain themselves. */
  helperNames: Map<ts.Type, string>;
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
  g.ctx.reportWarning(
    deriveState.at ?? g.ctx.sourceFile,
    `derived Clone<${g.rootTypeName}>: ${message}`
  );
}

/** A name for a lambda parameter at the current depth (`e`, `e1`, ...; `k`, `v` for entries). */
function lambdaName(g: CloneGen, base: string): string {
  let name = g.depth === 0 ? base : `${base}${g.depth}`;
  while (g.taken.has(name)) name = `${name}_`;
  return name;
}

/** {@link cloneValue} for a `part` of `whole`, a container that is copied in place. */
function clonePart(
  g: CloneGen,
  whole: ts.Type,
  part: ts.Type,
  x: string,
  path: string
): string | undefined {
  const tc = fieldTypeclassRef(STD_CLONE);
  return inPart(g.ctx, tc, whole, part, () => cloneValue(g, part, x, path));
}

/**
 * `(e) => <clone of e>`, or undefined when the element of `whole` is copied as is. A
 * clone that is just a helper call is passed point-free: `.map(cloneGeometry)`.
 */
function cloneLambda(g: CloneGen, elem: ts.Type, path: string, whole: ts.Type): string | undefined {
  const p = lambdaName(g, "e");
  g.depth++;
  let body: string | undefined;
  try {
    body = clonePart(g, whole, elem, p, path);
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

/** A copy of `x`, by the instances that are in scope for a primitive, an array or a tuple. */
function cloneOwn(g: CloneGen, t: ts.Type, x: string): string | undefined {
  const own = ownRef(g.ctx, STD_CLONE, t);
  if (own) {
    const call = `${own.ref}.clone(${x})`;
    if (own.besides === "nothing") return call;
    return `${x} ${own.besides === "undefined" ? "===" : "=="} ${own.besides === "undefined" ? "undefined" : "null"} ? ${x} : ${call}`;
  }
  const kinds = ownKindRefs(g.ctx, STD_CLONE, t);
  if (kinds.length === 0) return undefined;
  const cases = kinds.map((k) => `typeof ${x} === "${k.kind}" ? ${k.ref}.clone(${x} as any) : `);
  return `${cases.join("")}${x}`;
}

/**
 * `Clone` instance call for `t` from scope, or undefined. All of std's are for
 * types that the derive copies as they do: primitives, `Date` and containers.
 */
function cloneInstanceCall(
  { ctx }: CloneGen,
  t: ts.Type,
  x: string,
  options: FieldLookup = {}
): string | undefined {
  const lookup = { inPlace: () => true, skipsStd: true, ...options };
  const found = fieldInstance(ctx, fieldTypeclassRef(STD_CLONE), t, lookup);
  return found && `${refText(ctx, found)}.clone(${x})`;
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
    return cloneInstanceCall(g, t, x);
  }
  const own = cloneOwn(g, t, x);
  if (own || isPrimitiveLike(t)) return own;
  const { base, nullable } = splitNullable(ctx, t);
  if (!nullable) return cloneNonNull(g, t, x, path);
  // An instance for the type as written, null included (`Clone<GeoJsonProperties>`
  // for `{ [k: string]: any } | null`), wins over cloning the non-null part.
  const exact = isArrayLike(ctx, base) ? undefined : cloneWithNull(g, t, x);
  if (exact) return exact;
  const inner = cloneNonNull(g, base, x, `NonNullable<${path}>`);
  if (inner === undefined) return undefined;
  return isObjectOnly(base) ? `${x} && ${inner}` : `${x} == null ? ${x} : ${inner}`;
}

/**
 * A copy of `x` by an instance for its type as written, its `null` included, or
 * undefined. `x` isn't undefined if the field is `optional`.
 */
function cloneWithNull(g: CloneGen, t: ts.Type, x: string, optional = false): string | undefined {
  const { ctx } = g;
  const { base } = splitNullable(ctx, t);
  if (isHandledInPlace(ctx, t)) {
    const isWhole = ownRef(ctx, STD_CLONE, t, { optional, probe: true })?.besides === "undefined";
    return isWhole ? `${ownRef(ctx, STD_CLONE, t, { optional })!.ref}.clone(${x})` : undefined;
  }
  const tc = fieldTypeclassRef(STD_CLONE);
  const inPlace = () => fieldInstance(ctx, tc, base, { probe: true, skipsStd: true }) ?? true;
  return cloneInstanceCall(g, t, x, { optional, inPlace });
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
      ? cloneInstanceCall(g, t, x)
      : undefined;
  }
  // Functions are shared, like Rc, if they have no instance.
  if (isFunctionType(t) || isLibFunction(ctx, t)) return cloneInstanceCall(g, t, x);

  // Arrays and tuples: element-wise, through the element type's Clone.
  const elem = arrayElementType(ctx, t);
  if (elem) {
    const fn = cloneLambda(g, elem, `${path}[number]`, t);
    return fn === undefined ? `${x}.slice()` : `${x}.map(${fn})`;
  }
  if (checker.isTupleType(t)) return cloneTuple(g, t as ts.TupleTypeReference, x, path);

  if (t.isUnion()) {
    // A union with an instance in scope (`derived<Clone<Geometry>>()`) is
    // cloned through it, like any other type that has one.
    return cloneInstanceCall(g, t, x) ?? cloneUnion(g, t, x, path);
  }

  // Built-in object types — after a Clone instance in scope, which clones
  // them like any other type (`@impl Clone<Map<string, Item>>`, derive guide).
  if (isLibType(ctx, t)) {
    const viaInstance = cloneInstanceCall(g, t, x);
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
        cv = clonePart(g, t, args[1], v, `(${path} extends ReadonlyMap<any, infer V> ? V : never)`);
      } finally {
        g.depth--;
      }
      return cv === undefined
        ? `new Map(${x})`
        : `new Map(Array.from(${x}, ([${k}, ${v}]) => [${k}, ${cv}] as const))`;
    }
    if ((name === "Set" || name === "ReadonlySet") && args.length === 1) {
      const fn = cloneLambda(g, args[0], `(${path} extends ReadonlySet<infer E> ? E : never)`, t);
      return fn === undefined ? `new Set(${x})` : `new Set(Array.from(${x}, ${fn}))`;
    }
    // Promise, Error, WeakMap, ...
    warnByReference(g, t, "a type of TypeScript's own lib");
    return undefined;
  }

  // A Clone instance in scope (`@impl`, `@derive` companion) clones the type.
  const viaInstance = cloneInstanceCall(g, t, x);
  if (viaInstance) return viaInstance;

  const sym = t.aliasSymbol ?? t.symbol;
  if (sym && sym.flags & ts.SymbolFlags.Class) {
    warnByReference(g, t, "a class");
    return undefined;
  }
  return cloneProduct(g, t, x, path);
}

/** Warns that a `t`, which is `what`, is shared by the copy and the original. */
function warnByReference(g: CloneGen, t: ts.Type, what: string): void {
  const type = g.ctx.typeChecker.typeToString(t);
  const derive = what === "a class" ? "@derive(Clone), or " : "";
  const name = what === "a class" ? t.symbol.name : type;
  cloneWarn(
    g,
    `'${type}' is ${what} with no Clone instance in scope, so it is ` +
      `copied by reference. Give it one (${derive}an @impl Clone<${name}>) to clone it.`
  );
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
    const clones = elems.map((et, i) => clonePart(g, t, et, `${x}[${i}]`, `${path}[${i}]`));
    if (clones.every((c) => c === undefined)) return `${x}.slice() as ${cast}`;
    return `[${clones.map((c, i) => c ?? `${x}[${i}]`).join(", ")}] as ${cast}`;
  }
  const ownElements = cloneOwnElements(g, t, x, path);
  if (ownElements) return `${ownElements} as ${cast}`;
  const union = elems.length === 1 ? elems[0] : undefined;
  const fn = union
    ? cloneLambda(g, union, `${path}[number]`, t)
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

/** A copy of the array or tuple `x`, whose elements differ, if some have an instance of their own. */
function cloneOwnElements(g: CloneGen, t: ts.Type, x: string, path: string): string | undefined {
  const { ctx } = g;
  const elements = arrayLikeElementTypes(ctx, t) ?? [];
  const usesAny = elements.some((e) => usesOwn(ctx, fieldTypeclassRef(STD_CLONE), e));
  if (elements.length < 2 || !usesAny) return undefined;
  const [e, i] = [lambdaName(g, "e"), lambdaName(g, "i")];
  g.depth++;
  try {
    const each = elementCode(ctx, t, i, `${x}.length`, (element) => {
      const code = clonePart(g, t, element, e, `${path}[number]`);
      return code ? `(${code})` : e;
    });
    return `${x}.map((${e}: any, ${i}: number) => ${each})`;
  } finally {
    g.depth--;
  }
}

/** The property every member of `t` has with a string-literal type, if any. */
function cloneDiscriminant(ctx: MacroContext, members: readonly ts.Type[]): string | undefined {
  const checker = ctx.typeChecker;
  const first = members[0];
  if (!first) return undefined;
  for (const p of first.getProperties()) {
    const ok = members.every((m) => {
      const prop = m.getProperty(p.name);
      if (!prop) return false;
      return checker
        .getTypeOfSymbolAtLocation(prop, prop.valueDeclaration ?? ctx.sourceFile)
        .isStringLiteral();
    });
    if (ok) return p.name;
  }
  return undefined;
}

/** A union without null/undefined that has at least one non-primitive member. */
function cloneUnion(g: CloneGen, t: ts.UnionType, x: string, path: string): string | undefined {
  const { ctx } = g;
  const prims = t.types.filter((m) => isPrimitiveLike(m));
  const objs = t.types.filter((m) => !isPrimitiveLike(m));
  if (objs.length === 0) return undefined;
  if (objs.length === 1) {
    const inner = cloneValue(g, objs[0], x, path);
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
      const elements = cloneOwnElements(g, ctx.typeChecker.getNonNullableType(t), x, path);
      const copy = `${elements ?? `${x}.slice()`} as ${typeOfText(x, path)}`;
      return prims.length > 0 ? `Array.isArray(${x}) ? ${copy} : ${x}` : copy;
    }
  } else if (prims.length === 0) {
    const helper = cloneSumHelper(g, t, path);
    if (helper) return helperCall(g, helper, x);
  }
  cloneWarn(
    g,
    `values of type '${ctx.typeChecker.typeToString(t)}' (a union of object types with no ` +
      `string-literal discriminant) are copied by reference.`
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
        // An exported declaration of the file is listed by a stand-in for its symbol.
        if (!g.scopeTypes.has(s.name)) {
          g.scopeTypes.set(s.name, checker.getExportSymbolOfSymbol(s));
        }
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
function cloneSumHelper(
  g: CloneGen,
  t: ts.UnionType,
  path: string,
  disc = cloneDiscriminant(g.ctx, t.types)
): string | undefined {
  const existing = g.helperNames.get(t);
  if (existing) return existing;
  if (!disc) return undefined;
  const name = cloneHelperName(g, t, path);
  g.helperNames.set(t, name);
  const typeText = cloneTypeText(g, t, path);
  const savedDepth = g.depth;
  g.depth = 0;
  const groups: Array<{ tags: string[]; body: string }> = [];
  try {
    for (const v of unionMembers(g.ctx.typeChecker, t)) {
      const prop = v.getProperty(disc)!;
      const tag = (
        g.ctx.typeChecker.getTypeOfSymbolAtLocation(
          prop,
          prop.valueDeclaration ?? g.ctx.sourceFile
        ) as ts.StringLiteralType
      ).value;
      const vPath = `Extract<${typeText}, { ${objKey(disc)}: ${JSON.stringify(tag)} }>`;
      const body = cloneProduct(g, v, "a", vPath);
      const group = groups.find((gr) => gr.body === body);
      if (group) group.tags.push(tag);
      else groups.push({ tags: [tag], body });
    }
  } finally {
    g.depth = savedDepth;
  }
  const cases = groups
    .map(
      (gr) => `${gr.tags.map((tag) => `case ${JSON.stringify(tag)}:`).join(" ")} return ${gr.body};`
    )
    .join(" ");
  g.helpers.push({
    name,
    fn: `(a: ${typeText}): ${typeText} => { switch (${access("a", disc)}) { ${cases} } }`,
  });
  return name;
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
    body = inMethod(() => cloneProductBody(g, t, x, path));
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
    const helperBody = inMethod(() => cloneProductBody(g, t, "a", path));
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
  refuseBuiltinUnder(ctx, t);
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
  const parts: string[] = [`...${x}`];
  const props = dataProperties(ctx, t, false, true);
  for (const p of [...props, ...functionProperties(ctx, t)]) {
    const acc = access(x, p.name);
    const pPath = `${path}[${JSON.stringify(p.name)}]`;
    if (p.optional) {
      // Overridden only when present, so an absent field stays absent.
      const mayBeNull = p.type.isUnion() && p.type.types.some((m) => m.flags & ts.TypeFlags.Null);
      const whole = mayBeNull && inField(p.name, () => cloneWithNull(g, p.type, acc, true));
      if (whole) {
        parts.push(`...(${acc} !== undefined && { ${objKey(p.name)}: ${whole} })`);
        continue;
      }
      const present = checker.getNonNullableType(p.type);
      const inner = inField(p.name, () => cloneValue(g, present, acc, `NonNullable<${pPath}>`));
      if (inner === undefined) continue;
      const guard = isObjectOnly(present) ? acc : `${acc} != null`;
      parts.push(`...(${guard} && { ${objKey(p.name)}: ${inner} })`);
      continue;
    }
    const c = inField(p.name, () => cloneValue(g, p.type, acc, pPath));
    if (c !== undefined) parts.push(`${objKey(p.name)}: ${c}`);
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
  const index = checker.getIndexInfosOfType(t).find((i) => i.keyType.flags & ts.TypeFlags.String);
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
      if (props.length === 0) return entries;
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
    rootTypeName: typeName,
    ...freshHelpers(),
    taken: identifiersOf(ctx.sourceFile),
    warned: new Set(),
  };
  const { cloneGen } = deriveState;
  deriveState.cloneGen = g;
  try {
    const root = types.self;
    // The instance's `clone` member: an arrow function, or a helper's name.
    let member: string;
    if (meta.kind === "sum") {
      if (!root.isUnion()) return null;
      // By the field that the union was accepted for: another may not tell all members apart.
      const helper = cloneSumHelper(g, root, typeName, meta.discriminant);
      if (!helper) return null;
      member = helper;
    } else {
      const expr = cloneProduct(g, root, "a", typeName);
      member = g.helperNames.get(root) ?? `(a: ${typeName}): ${typeName} => (${expr})`;
    }
    const code = cloneInstance(g, member);
    if (code !== `({ clone: (a: ${typeName}): ${typeName} => ({ ...a }) })`)
      deriveState.structureDependence++;
    return code;
  } finally {
    deriveState.cloneGen = cloneGen;
  }
}

/** The instance whose `clone` is `member`: an arrow function, or a helper's name. */
function cloneInstance(g: CloneGen, member: string): string {
  // A helper referenced only as the member (a union that doesn't contain
  // itself) is the member itself: `({ clone: (a: T): T => { switch ... } })`.
  const own = g.helpers.find((h) => h.name === member);
  if (own && !g.helperRefs.get(own.name)) {
    g.helpers.splice(g.helpers.indexOf(own), 1);
    member = own.fn;
  }
  return g.helpers.length > 0
    ? `(() => { ${g.helpers.map((h) => `const ${h.name} = ${h.fn};`).join(" ")} return { clone: ${member} }; })()`
    : `({ clone: ${member} })`;
}

/** The part of a {@link CloneGen} that each instance has of its own. */
function freshHelpers(): Pick<
  CloneGen,
  "helpers" | "helperRefs" | "helperNames" | "inProgress" | "depth"
> {
  return {
    helpers: [],
    helperRefs: new Map(),
    helperNames: new Map(),
    inProgress: [],
    depth: 0,
  };
}

/**
 * A `Clone` for a type inside a container that nothing fits: copies it as a field
 * of that type. Not for a function, which has no copy.
 */
function cloneApart(ctx: MacroContext, t: ts.Type): TakenApart["apart"] | undefined {
  const outer = deriveState.cloneGen;
  if (!outer || holdsFunction(ctx, t)) return undefined;
  return (isTyped) => {
    const g: CloneGen = { ...outer, ...freshHelpers() };
    const type = writtenType(ctx, t, ctx.sourceFile);
    const path = type ? printRef(type) : "any";
    return writeApart(ctx, STD_CLONE, () => {
      const copy = inMethod(() => cloneValue(g, t, "a", path)) ?? "a";
      const body = copy.startsWith("{") ? `(${copy})` : copy;
      return cloneInstance(g, `${isTyped ? "(a)" : "(a: any)"} => ${body}`);
    });
  };
}

registerBuiltinDerivation("Clone", {
  typeclassName: "Clone",
  fieldTypeclass: null,
  readsType: true,
  takeApart: cloneApart,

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

// ---------------------------------------------------------------------------
// What JSON has no form for (Json and Debug)
// ---------------------------------------------------------------------------
//
// `JSON.stringify` writes a `Set` or a `Map` as `{}`. Json writes a Set as an
// array of its elements and a Map as an array of its [key, value] pairs, which
// keeps their order and any type of key, wherever the field's type has one; and
// reads them back, and a `Date` from its ISO string. Debug prints the same
// forms. The code is by type: a part that needs none of this is copied as is,
// and an object, tuple or union that needs some gets a function of its own,
// however often it is used. Where the type of a value can't be told from its
// JSON, the derive is refused.

/** State for generating one direction of a Json instance (or finding out what Debug prints). */
interface JsonGen {
  readonly ctx: MacroContext;
  readonly dir: "write" | "read";
  /** The type the instance is for. */
  readonly root: ts.Type;
  /** The functions for the types in it, and the name of each. */
  readonly helpers: Array<{ name: string; fn: string }>;
  readonly helperNames: Map<ts.Type, string>;
  /** Makes the code of each function that is called but not yet written. */
  readonly unwritten: Array<() => void>;
  /** The containers whose code is being generated, each inside the one before. */
  readonly open: ts.Type[];
  /** Whether a type has a part that needs converting. */
  readonly converts: Map<ts.Type, boolean>;
  /** Lambda nesting depth: parameters are `e`, `e1`, `e2`, ... */
  depth: number;
}

/**
 * Types looked through for a Set, Map or Date, and functions made to convert
 * them, before giving up: a type that grows without end.
 */
const MAX_JSON_TYPES = 1000;

function jsonGen(
  ctx: MacroContext,
  dir: JsonGen["dir"],
  root: ts.Type,
  helpers: JsonGen["helpers"] = []
): JsonGen {
  return {
    ctx,
    dir,
    root,
    helpers,
    helperNames: new Map(),
    unwritten: [],
    open: [],
    converts: new Map(),
    depth: 0,
  };
}

/** Where a value is in the derived type, for messages. */
interface JsonPath {
  /** `rows[].tags`, as first come across. */
  readonly shown: string;
  /** In a function that is passed the path of its value as `at`: what comes after that. */
  readonly after?: string;
}

function below({ shown, after }: JsonPath, step: string): JsonPath {
  return { shown: shown + step, after: after === undefined ? undefined : after + step };
}

/** The path as an expression in the code of `fromJson`. */
function pathCode({ shown, after }: JsonPath): string {
  if (after === undefined) return JSON.stringify(shown);
  return after === "" ? "at" : `at + ${JSON.stringify(after)}`;
}

function jsonFail(at: JsonPath, what: string): string {
  return `fail(${pathCode(at)}, ${JSON.stringify(what)})`;
}

/** What a value that JSON writes as an array, or as a Date's text, is. */
interface JsonContainer {
  readonly kind: "set" | "map" | "date" | "array" | "tuple";
  /** The types of its elements, of a Map's keys and values, or of a tuple's items. */
  readonly parts: readonly ts.Type[];
  /** The built-in type itself, without what is added to it. */
  readonly type: ts.Type;
  /** Set for a type of the user's that extends the built-in, which couldn't be made again. */
  readonly extended?: boolean;
}

/**
 * The Set, Map, Date, array or tuple that a value of type `t` is, also when `t`
 * is it mapped, branded or extended. By the checker's own types and lib's
 * declarations, not by name.
 */
function jsonContainer(ctx: MacroContext, t: ts.Type): JsonContainer | undefined {
  const { typeChecker: checker } = ctx;
  if (t.isIntersection()) {
    for (const part of t.types) {
      const found = jsonContainer(ctx, part);
      if (found) return found;
    }
    return undefined;
  }
  // Before `isLibType`, which can't see through every mapped type (`DeepPartial<Map<K, V>>`).
  const source = mappedTypeSource(t);
  if (source) {
    const found = jsonContainer(ctx, source);
    // `Pick<Map<K, V>, "size">` is an object with a `size`, not a Map.
    return found && t.getProperty(found.kind === "date" ? "getTime" : "forEach") && found;
  }
  const typeArguments = (): readonly ts.Type[] => checker.getTypeArguments(t as ts.TypeReference);
  if (checker.isArrayType(t)) return { kind: "array", parts: typeArguments(), type: t };
  if (checker.isTupleType(t)) return { kind: "tuple", parts: typeArguments(), type: t };
  if (isLibType(ctx, t)) {
    const kind = JSON_CONTAINERS[t.symbol.name];
    return kind && { kind, parts: kind === "date" ? [] : typeArguments(), type: t };
  }

  const own = (t as Partial<ts.TypeReference>).target ?? t;
  if (!own.isClassOrInterface()) return undefined;
  for (const base of checker.getBaseTypes(own)) {
    const found = jsonContainer(ctx, base);
    if (!found) continue;
    if (found.kind !== "array" && found.kind !== "tuple") return { ...found, extended: true };
    // `interface Rows extends Array<Row> {}` is an array to `Array.isArray`, unlike a class of one.
    const extended = found.extended || own.isClass();
    // The types in `found` have the type parameters of `own` in them, those of `t`'s members don't.
    const element = checker.getIndexTypeOfType(t, ts.IndexKind.Number);
    const parts = found.parts.flatMap((_, i) => {
      const item = found.kind === "tuple" ? t.getProperty(String(i)) : undefined;
      // `...T[]` in a tuple has no item of its own.
      return (item ? checker.getTypeOfSymbol(item) : element) ?? [];
    });
    return { ...found, parts, extended };
  }
  return undefined;
}

/** lib's types, by the names that lib gives them. */
const JSON_CONTAINERS: Partial<Record<string, "set" | "map" | "date">> = {
  Set: "set",
  ReadonlySet: "set",
  Map: "map",
  ReadonlyMap: "map",
  Date: "date",
};

/** Does a value of type `t` have a `toJSON` of its own, so that `JSON.stringify` calls that? */
function writesItself(ctx: MacroContext, t: ts.Type): boolean {
  const declarations = t.getProperty("toJSON")?.declarations ?? [];
  return declarations.some((d) => !ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()));
}

/** The fields of `t` that a value has itself: `JSON.stringify` doesn't see a class's `get x()`. */
function jsonFields(ctx: MacroContext, t: ts.Type): DataProperty[] {
  return dataProperties(ctx, t, false).filter((p) => {
    const symbol = t.getProperty(p.name);
    return !symbol || !isComputedProperty(symbol);
  });
}

/** The types of the values that JSON writes for a value of type `t`, which is no container. */
function jsonParts(ctx: MacroContext, t: ts.Type): readonly ts.Type[] {
  if (t.isUnion()) return t.types;
  const opaque =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.TypeParameter |
    ts.TypeFlags.NonPrimitive |
    ts.TypeFlags.Never;
  if (isPrimitiveLike(t) || t.flags & opaque || isLibType(ctx, t) || isFunctionType(t)) return [];
  return [
    ...jsonFields(ctx, t).map((p) => p.type),
    ...ctx.typeChecker.getIndexInfosOfType(t).map((i) => i.type),
  ];
}

/** Does `t` have a part anywhere that JSON has no form for? */
function jsonConverts(g: JsonGen, t: ts.Type): boolean {
  const { ctx } = g;
  const known = g.converts.get(t);
  if (known !== undefined) return known;
  const seen = new Set<ts.Type>();
  // Breadth first: a type that grows without end can't hide what is beside the part that grows.
  const left = [t];
  let found = false;
  let isWhole = true;
  for (const next of left) {
    if (found) break;
    if (seen.has(next) || g.converts.get(next) === false) continue;
    seen.add(next);
    if (seen.size > MAX_JSON_TYPES) {
      ctx.reportWarning(
        ctx.sourceFile,
        `derive: '${ctx.typeChecker.typeToString(t)}' has more than ${MAX_JSON_TYPES} types ` +
          `in it, so not all were searched for a Set, Map or Date, which JSON has no form for.`
      );
      isWhole = false;
      break;
    }
    // An output that depends on more than the text of the field's type isn't cached on disk.
    if (next !== g.root && (next.aliasSymbol || !isPrimitiveLike(next))) {
      deriveState.structureDependence++;
    }
    if (writesItself(ctx, next)) continue;
    const container = jsonContainer(ctx, next);
    if (container?.kind === "date") found = g.dir === "read";
    else if (container?.kind === "set" || container?.kind === "map") found = true;
    else if (g.converts.get(next) === true) found = true;
    else left.push(...(container ? container.parts : jsonParts(ctx, next)));
  }
  g.converts.set(t, found);
  if (!found && isWhole) for (const s of seen) g.converts.set(s, false);
  return found;
}

/** What to convert a value for, beside its type. */
interface JsonPlace {
  /** An optional field: it can be `undefined` ("also"), or has been checked for it ("never"). */
  readonly undef?: "also" | "never";
  /** A field that `fromJson` checks for `null` without `strictNullChecks` as well. */
  readonly checked?: boolean;
}

function jsonRefuse(g: JsonGen, t: ts.Type, at: JsonPath, why: string): never {
  const steps = at.shown.split(/(?=[.[])/);
  // A type that grows without end is refused a long way down.
  const path =
    steps.length > 12 ? `${steps.slice(0, 4).join("")} … ${steps.slice(-4).join("")}` : at.shown;
  throw new DerivationRefused(
    `\`${path}\` has the type ${g.ctx.typeChecker.typeToString(t)}, and ${why}. ` +
      `Write the instance by hand with /** @impl Json<${g.ctx.typeChecker.typeToString(g.root)}> */.`
  );
}

/** The expression that converts `x` of type `t`, or undefined when it is copied as is. */
function jsonValue(
  g: JsonGen,
  t: ts.Type,
  x: string,
  at: JsonPath,
  place: JsonPlace = {}
): string | undefined {
  if (!jsonConverts(g, t)) return undefined;
  const members = t.isUnion() ? t.types : [t];
  const hidden = !place.checked && nullsHidden(g.ctx);
  const isNull = hidden || members.some((m) => m.flags & ts.TypeFlags.Null);
  const isUndefined =
    place.undef !== "never" && (hidden || place.undef === "also" || members.some(isUndefinedType));
  const primitives = members.filter((m) => !isNullish(m) && isPrimitiveLike(m));
  const objects = members.filter((m) => !isPrimitiveLike(m));
  const { typeChecker } = g.ctx;
  const present = typeChecker.getNonNullableType(t);
  const what = typeChecker.typeToString(place.undef === "never" ? present : t);
  const converted =
    objects.length === 1
      ? jsonPart(g, objects[0], x, at, what)
      : jsonCall(g, present, x, at, (within) => jsonUnion(g, present, objects, within));
  const asIs: string[] = [];
  if (isNull || isUndefined) {
    asIs.push(isNull && isUndefined ? `${x} == null` : `${x} === ${isNull ? "null" : "undefined"}`);
  }
  if (primitives.length > 0) {
    if (g.dir === "read") asIs.push(...jsonPrimitiveTests(primitives, x));
    else asIs.splice(0, 1, ...(isNull ? [`${x} === null`] : []), `typeof ${x} !== "object"`);
  }
  return asIs.length > 0 ? `${asIs.join(" || ")} ? ${x} : ${converted}` : converted;
}

function isUndefinedType(t: ts.Type): boolean {
  return (t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
}

/**
 * {@link jsonValue} for an element of an array, Set, Map or tuple. JSON writes
 * `undefined` there as `null`, so `null` is read as `undefined` if only that is
 * in the type.
 */
function jsonElement(g: JsonGen, t: ts.Type, x: string, at: JsonPath): string | undefined {
  const members = t.isUnion() ? t.types : [t];
  if (
    g.dir === "write" ||
    nullsHidden(g.ctx) ||
    !members.some(isUndefinedType) ||
    members.some((m) => m.flags & ts.TypeFlags.Null)
  ) {
    return jsonValue(g, t, x, at);
  }
  const converted = jsonValue(g, t, x, at, { undef: "never" });
  return converted ? `${x} == null ? undefined : ${converted}` : `${x} ?? undefined`;
}

/** Tests that `x` is one of the primitive types `ts`, of those that JSON can hold. */
function jsonPrimitiveTests(primitives: readonly ts.Type[], x: string): string[] {
  const kinds = [
    [ts.TypeFlags.StringLike, "string"],
    [ts.TypeFlags.NumberLike, "number"],
    [ts.TypeFlags.BooleanLike, "boolean"],
  ] as const;
  const testOf = (t: ts.Type): string | undefined => {
    if (t.isStringLiteral() || t.isNumberLiteral()) return `${x} === ${JSON.stringify(t.value)}`;
    const parts = t.isIntersection() ? t.types : [t];
    const kind = kinds.find(([flag]) => parts.some((p) => p.flags & flag));
    return kind && `typeof ${x} === "${kind[1]}"`;
  };
  return [...new Set(primitives.map(testOf).filter((test) => test !== undefined))];
}

/** {@link jsonValue} for one type, not a union. */
function jsonPart(
  g: JsonGen,
  t: ts.Type,
  x: string,
  at: JsonPath,
  what: string
): string | undefined {
  if (!jsonConverts(g, t)) return undefined;
  const container = jsonContainer(g.ctx, t);
  if (!container) {
    return jsonCall(g, t, x, at, (within) => {
      const object = jsonObject(g, t, within);
      return g.dir === "write" ? object : jsonChecked(object, within, typeText(g, t));
    });
  }
  const asFunction = (): string =>
    jsonCall(g, t, x, at, (within) => jsonContained(g, t, container, "v", within, typeText(g, t)));
  // In a function if it has several parts, or (`type Tree = Map<string, Tree>`) contains itself.
  const hasSeveral =
    container.kind === "tuple" || container.parts.filter((p) => jsonConverts(g, p)).length > 1;
  if (hasSeveral || g.helperNames.has(t) || g.open.includes(t)) return asFunction();
  if (g.open.length >= MAX_CLONE_DEPTH) {
    jsonRefuse(g, t, at, `it is inside more than ${MAX_CLONE_DEPTH} other containers`);
  }
  g.open.push(t);
  const code = jsonContained(g, t, container, x, at, what);
  g.open.pop();
  return g.helperNames.has(t) ? asFunction() : code;
}

function typeText(g: JsonGen, t: ts.Type): string {
  return g.ctx.typeChecker.typeToString(t);
}

/**
 * A call, with `x`, of the function that converts a `t`: `body` makes its code,
 * for a parameter `v`, the first time. One function for each type keeps the code
 * as long as the types, however often they use each other.
 */
function jsonCall(
  g: JsonGen,
  t: ts.Type,
  x: string,
  at: JsonPath,
  body: (at: JsonPath) => string
): string {
  let name = g.helperNames.get(t);
  if (!name) {
    if (g.helperNames.size >= MAX_JSON_TYPES) {
      jsonRefuse(g, t, at, `there are more than ${MAX_JSON_TYPES} other types to convert`);
    }
    name = jsonHelperName(g, t, at);
    g.helperNames.set(t, name);
    const helper = { name, fn: "" };
    g.helpers.push(helper);
    g.unwritten.push(() => {
      const code = lambdaBody(body({ shown: at.shown, after: "" }));
      helper.fn = `(v: any${g.dir === "read" ? ", at: string" : ""}): any => ${code}`;
    });
  }
  return g.dir === "write" ? `${name}(${x})` : `${name}(${x}, ${pathCode(at)})`;
}

/**
 * Write the functions that the code made so far calls, and those that these
 * call. One after another, not each inside the code that calls it: types can
 * lead to each other in chains of any length.
 */
function writeJsonHelpers(g: JsonGen): void {
  for (const write of g.unwritten) write();
  g.unwritten.length = 0;
}

/** `writePart`, by the type's name, or else by the field that has it. */
function jsonHelperName(g: JsonGen, t: ts.Type, at: JsonPath): string {
  const own = (t.aliasSymbol ?? t.symbol)?.name;
  const field = /([A-Za-z_$][\w$]*)[^\w$]*$/.exec(at.shown)?.[1] ?? "value";
  const named = own && IDENT_RE.test(own) && !own.startsWith("__") ? own : field;
  const base = `${g.dir}${named[0].toUpperCase()}${named.slice(1)}`;
  const used = new Set([...g.helpers.map((h) => h.name), ...g.helperNames.values()]);
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}${n}`;
  return name;
}

/**
 * The code for a `v` that is one of several object types: by the field that has
 * a literal of its own in each.
 */
function jsonUnion(g: JsonGen, t: ts.Type, members: readonly ts.Type[], at: JsonPath): string {
  const { ctx } = g;
  const what = typeText(g, t);
  const codes = members.map((m) => {
    if (!jsonConverts(g, m)) return "v";
    const container = jsonContainer(ctx, m);
    return container ? jsonContained(g, m, container, "v", at, what) : jsonObject(g, m, at);
  });
  const distinct = [...new Set(codes)];
  if (distinct.length === 1) {
    const isObject = g.dir === "read" && !jsonContainer(ctx, members[0]);
    return isObject ? jsonChecked(codes[0], at, what) : codes[0];
  }
  const tag = jsonTag(ctx, members);
  if (!tag) {
    jsonRefuse(
      g,
      t,
      at,
      "no field with a literal type tells its members apart, so a Set, Map or Date in one of them couldn't be read back"
    );
  }
  const field = IDENT_RE.test(tag.name) ? `v?.${tag.name}` : `v?.[${JSON.stringify(tag.name)}]`;
  const cases = distinct
    .filter((code) => g.dir === "read" || code !== "v")
    .map((code) => {
      const values = members.flatMap((_, i) => (codes[i] === code ? tag.values[i] : []));
      return `${values.map((v) => `${field} === ${v}`).join(" || ")} ? ${code} : `;
    });
  return `${cases.join("")}${g.dir === "read" ? jsonFail(at, what) : "v"}`;
}

/** A required field whose literal types differ in every member, with those of each, as code. */
function jsonTag(
  ctx: MacroContext,
  members: readonly ts.Type[]
): { name: string; values: string[][] } | undefined {
  const checker = ctx.typeChecker;
  const literal = (t: ts.Type): string | undefined => {
    if (t.isStringLiteral() || t.isNumberLiteral()) return JSON.stringify(t.value);
    return t.flags & ts.TypeFlags.BooleanLiteral ? checker.typeToString(t) : undefined;
  };
  if (members.some((m) => jsonContainer(ctx, m) || isLibType(ctx, m))) return undefined;
  for (const { name } of jsonFields(ctx, members[0])) {
    const values = members.map((m) => {
      const field = m.getProperty(name);
      if (!field || field.flags & ts.SymbolFlags.Optional) return [undefined];
      const type = checker.getTypeOfSymbol(field);
      return (type.isUnion() ? type.types : [type]).map(literal);
    });
    const all = values.flat();
    if (!all.includes(undefined) && new Set(all).size === all.length) {
      return { name, values: values as string[][] };
    }
  }
  return undefined;
}

function lambdaBody(code: string): string {
  return code.startsWith("{") ? `(${code})` : code;
}

/** `(e) => <e converted>`, or undefined when `e` is copied as is. */
function jsonLambda(g: JsonGen, t: ts.Type, at: JsonPath): string | undefined {
  const e = g.depth === 0 ? "e" : `e${g.depth}`;
  g.depth++;
  const code = jsonElement(g, t, e, at);
  g.depth--;
  return code && `(${e}: any) => ${lambdaBody(code)}`;
}

/** `([k, v]) => [<k converted>, <v converted>]`, or undefined when both are copied as is. */
function jsonEntryLambda(
  g: JsonGen,
  convert: (k: string, v: string) => readonly [key?: string, value?: string]
): string | undefined {
  const [k, v] = g.depth === 0 ? ["k", "v"] : [`k${g.depth}`, `v${g.depth}`];
  g.depth++;
  const [key, value] = convert(k, v);
  g.depth--;
  return key || value ? `([${k}, ${v}]: any) => [${key ?? k}, ${value ?? v}]` : undefined;
}

/**
 * The name of a built-in that the generated code can use: `Map`, or
 * `globalThis.Map` in a file where that is something else (immutable's, or
 * Effect's `Array`).
 */
function builtinName(ctx: MacroContext, name: string): string {
  let own = ownValues.get(ctx.sourceFile);
  if (!own) {
    const inScope = ctx.typeChecker.getSymbolsInScope(
      ctx.sourceFile,
      ts.SymbolFlags.Value | ts.SymbolFlags.Alias
    );
    const isOwn = (s: ts.Symbol): boolean =>
      !s.declarations?.some((d) => ctx.program.isSourceFileDefaultLibrary(d.getSourceFile()));
    own = new Set(inScope.filter(isOwn).map((s) => s.name));
    ownValues.set(ctx.sourceFile, own);
  }
  return own.has(name) ? `globalThis.${name}` : name;
}

/** The names that a file can use for values that lib doesn't declare. */
const ownValues = new WeakMap<ts.SourceFile, Set<string>>();

/** The code for `x`, a Set, Map, Date, array or tuple of type `t`. */
function jsonContained(
  g: JsonGen,
  t: ts.Type,
  { kind, parts, type, extended }: JsonContainer,
  value: string,
  at: JsonPath,
  what: string
): string {
  const { ctx } = g;
  const write = g.dir === "write";
  const lib = (name: string): string => builtinName(ctx, name);
  if (extended) {
    const name = { set: "Set", map: "Map", date: "Date", array: "Array", tuple: "Array" }[kind];
    jsonRefuse(g, t, at, `it extends the built-in ${name}, which JSON can't read back as one`);
  }
  const beside = t !== type && fieldBeside(ctx, t, type);
  if (beside) {
    jsonRefuse(g, t, at, `the JSON of its elements has no place for its field \`${beside}\``);
  }
  // Another form of the built-in (`DeepReadonly<Set<T>>`) may lack what makes it iterable.
  const x = write && t !== type ? `(${value} as any)` : value;

  if (kind === "date") {
    const date = lib("Date");
    const isText = `typeof ${x} === "string" && !${lib("Number")}.isNaN(${date}.parse(${x}))`;
    const fail = jsonFail(at, `${what}, written as an ISO string`);
    return `${x} instanceof ${date} ? ${x} : ${isText} ? new ${date}(${x}) : ${fail}`;
  }
  const isArray = `${lib("Array")}.isArray(${x})`;
  const items = below(at, "[]");
  if (kind === "set") {
    const each = jsonLambda(g, parts[0], items);
    if (write) return `${lib("Array")}.from(${x}${each ? `, ${each}` : ""})`;
    const fail = jsonFail(at, `${what}, written as an array`);
    return `${isArray} ? new ${lib("Set")}(${each ? `${x}.map(${each})` : x}) : ${fail}`;
  }
  if (kind === "map") {
    const each = jsonEntryLambda(g, (k, v) => [
      jsonElement(g, parts[0], k, below(at, "[key]")),
      jsonElement(g, parts[1], v, items),
    ]);
    if (write) return `${lib("Array")}.from(${x}${each ? `, ${each}` : ""})`;
    const isPairs = `${isArray} && ${x}.every((p: any) => ${lib("Array")}.isArray(p) && p.length === 2)`;
    const fail = jsonFail(at, `${what}, written as an array of [key, value] pairs`);
    return `${isPairs} ? new ${lib("Map")}(${each ? `${x}.map(${each})` : x}) : ${fail}`;
  }
  let code: string;
  if (kind === "array") {
    code = `${x}.map(${jsonLambda(g, parts[0], items)})`;
  } else {
    const { target } = type as ts.TupleTypeReference;
    if (!target.elementFlags.every((f) => f & ts.ElementFlags.Required)) {
      jsonRefuse(
        g,
        t,
        at,
        "a derive doesn't convert a Set, Map or Date in a tuple of varying length"
      );
    }
    const values = parts.map(
      (e, i) => jsonElement(g, e, `${x}[${i}]`, below(at, `[${i}]`)) ?? `${x}[${i}]`
    );
    code = `[${values.join(", ")}]`;
  }
  return write ? code : `${isArray} ? ${code} : ${jsonFail(at, what)}`;
}

/**
 * The name of a field that a value of type `t` has beside the built-in `type`
 * that it is, if it holds anything: not an index (`T[] & { 0: T }`), nor a mark
 * on the type (`{ __brand: "Tags" }`).
 */
function fieldBeside(ctx: MacroContext, t: ts.Type, type: ts.Type): string | undefined {
  const nothing = ts.TypeFlags.Never | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  const isMark = (field: ts.Type): boolean => {
    const values = (field.isUnion() ? field.types : [field]).filter((v) => !(v.flags & nothing));
    return values.length === 0 || (values.length === 1 && hasOneValue(ctx.typeChecker, values[0]));
  };
  return jsonFields(ctx, t).find(
    (p) => !type.getProperty(p.name) && !/^\d+$/.test(p.name) && !isMark(p.type)
  )?.name;
}

/** `v`, an object, with those of its fields converted that need it. */
function jsonObject(g: JsonGen, t: ts.Type, at: JsonPath): string {
  const { ctx } = g;
  const parts = ["...v"];
  const indexes = ctx.typeChecker.getIndexInfosOfType(t);
  if (indexes.some((i) => jsonConverts(g, i.type))) {
    const [{ type }] = indexes;
    if (t.getProperty("length") && indexes.some((i) => i.keyType.flags & ts.TypeFlags.NumberLike)) {
      jsonRefuse(g, t, at, "its value may be an array, which the type doesn't say");
    }
    if (indexes.some((i) => i.type !== type)) {
      jsonRefuse(
        g,
        t,
        at,
        "a derive doesn't convert the values of index signatures that have different types"
      );
    }
    const each = jsonEntryLambda(g, (_, v) => [undefined, jsonValue(g, type, v, below(at, "[]"))]);
    const declared = t.getProperties().map((p) => p.name);
    const object = builtinName(ctx, "Object");
    const others =
      declared.length > 0 ? `.filter(([k]: any) => !${JSON.stringify(declared)}.includes(k))` : "";
    const converted = `${object}.fromEntries(${object}.entries(v)${others}.map(${each}))`;
    if (declared.length === 0) return converted;
    parts.push(`...${converted}`);
  }
  for (const { name, type, optional } of jsonFields(ctx, t)) {
    const field = access("v", name);
    const code = jsonValue(g, type, field, below(at, `.${name}`), {
      undef: optional ? "never" : undefined,
    });
    if (!code) continue;
    const entry = `${objKey(name)}: ${code}`;
    // An absent field stays absent.
    parts.push(optional ? `...(${field} !== undefined && { ${entry} })` : entry);
  }
  return `{ ${parts.join(", ")} }`;
}

/**
 * The code that converts `x`, a field of type `t`, by the instances that are in
 * scope for it or its elements ({@link ownExpr}). Undefined if there are none.
 */
function jsonOwn(
  g: JsonGen,
  t: ts.Type,
  x: string,
  at: JsonPath,
  optional: boolean
): string | undefined {
  const { ctx } = g;
  if (!usesOwn(ctx, fieldTypeclassRef(STD_JSON), t, { optional })) return undefined;
  const reads = g.dir === "read";
  const array = builtinName(ctx, "Array");
  // JSON writes an element that is `undefined` as `null` ({@link jsonElement}).
  const isHole = (t: ts.Type): boolean =>
    reads && !(t.isUnion() ? t.types : [t]).some((m) => m.flags & ts.TypeFlags.Null);
  const form = (at: JsonPath, isElement: boolean): OwnForm => ({
    tc: STD_JSON,
    handlesAll: true,
    reads,
    isNothing: isElement && reads ? (_, x) => `${x} == null` : undefined,
    call: (ref, x) => `${ref}.${reads ? "fromJson" : "toJson"}(${x})`,
    nothing: (x, t) => (isElement && isHole(t) ? "undefined" : x),
    list: (x, each) =>
      reads
        ? `(${array}.isArray(${x}) ? ${x}.map(${each}) : ${jsonFail(at, "an array")})`
        : `${x}.map(${each})`,
    inPlace: (u, x) => {
      const code = isElement ? jsonElement(g, u, x, at) : jsonValue(g, u, x, at);
      return code ? `(${code})` : x;
    },
    get element() {
      return form(below(at, "[]"), true);
    },
  });
  return ownExpr(ctx, form(at, false), t, x, { optional }) ?? undefined;
}

/**
 * For each member of a union that has fields with an instance of their own: a
 * part of an object literal that sets these fields, if `from` is that member.
 */
function jsonOwnVariants(
  g: JsonGen,
  meta: GenericMeta,
  { variantTypes = [] }: MirrorTypes,
  from: string
): string[] {
  const { ctx } = g;
  const x = `(${from} as any)`;
  return variantTypes.flatMap((variant, i) => {
    const own = ownVariantFields(ctx, STD_JSON, variant);
    if (own.length === 0) return [];
    const { tag } = meta.variants![i];
    if (meta.variants!.some((v, j) => j !== i && v.tag === tag)) {
      throw new UndecidableField(
        `several members of the union have the ${meta.discriminant} ${JSON.stringify(tag)}, so ` +
          `nothing tells whether a value has the field \`${own[0].name}\`, which has an ` +
          `instance of its own`
      );
    }
    const fields = own.map(({ name, type, optional }) => {
      const field = access(x, name);
      const code = inField(name, () => jsonOwn(g, type, field, { shown: name }, optional));
      const entry = `${objKey(name)}: ${code}`;
      return optional ? `...(${field} !== undefined && { ${entry} })` : entry;
    });
    const isMember = `${access(x, meta.discriminant!)} === ${JSON.stringify(tag)}`;
    return [`...(${isMember} && { ${fields.join(", ")} })`];
  });
}

/** `code`, for a `v` that is an object. */
function jsonChecked(code: string, at: JsonPath, what: string): string {
  return `typeof v === "object" && v !== null ? ${code} : ${jsonFail(at, what)}`;
}

/** `instance`, with the functions that its code calls declared around it. */
function withJsonHelpers(instance: string, reads: boolean, helpers: JsonGen["helpers"]): string {
  const called = helpers.map((h) => `const ${h.name} = ${h.fn};`);
  // Not for a value that is only read by an instance.
  if (reads && [instance, ...called].some((code) => code.includes("fail("))) {
    called.unshift(
      "const fail = (at: string, type: string): never => { throw new Error(`Field ${at} must be ${type}`); };"
    );
  }
  return called.length > 0 ? `(() => { ${called.join(" ")} return ${instance}; })()` : instance;
}

/** A Debug instance whose code gives `JSON.stringify` the function `contents`. */
function withContents(ctx: MacroContext, instance: string): string {
  const isOne = ["Set", "Map"].map((name) => `value instanceof ${builtinName(ctx, name)}`);
  const contents =
    `(_key: string, value: unknown): unknown => ` +
    `${isOne.join(" || ")} ? ${builtinName(ctx, "Array")}.from<unknown>(value) : value`;
  return `(() => { const contents = ${contents}; return ${instance}; })()`;
}

/** State for generating a Debug instance. */
interface DebugGen {
  readonly json: JsonGen;
  /** Whether the code uses the function of {@link withContents}. */
  usesContents: boolean;
}

function debugGen(ctx: MacroContext, root: ts.Type): DebugGen {
  return { json: jsonGen(ctx, "write", root), usesContents: false };
}

/** `x` of type `t` as `JSON.stringify` prints it, and the contents of a Set or Map. */
function debugInPlace(g: DebugGen, t: ts.Type, x: string): string {
  const converts = jsonConverts(g.json, t);
  if (converts) g.usesContents = true;
  return `JSON.stringify(${x}${converts ? ", contents" : ""})`;
}

function debugForm(g: DebugGen): OwnForm {
  const form: OwnForm = {
    tc: STD_DEBUG,
    handlesAll: true,
    call: (ref, x) => `${ref}.debug(${x})`,
    nothing: (x) => `String(${x})`,
    // `JSON.stringify` prints a hole, and an element that it has no text for, as `null`.
    list: (x, each) => `"[" + [...${x}.map(${each})].map((__s) => __s ?? "null").join(",") + "]"`,
    inPlace: (t, x) => debugInPlace(g, t, x),
  };
  const element: OwnForm = { ...form, nothing: () => `"null"` };
  return { ...form, element: { ...element, element } };
}

/** The fields of a union's member that have an instance of their own, or whose elements have one. */
function ownVariantFields(
  ctx: MacroContext,
  tc: TypeclassKey,
  variant: ts.Type
): readonly DataProperty[] {
  // Its `toJSON` says what is written.
  if (writesItself(ctx, variant)) return [];
  const ref = fieldTypeclassRef(tc);
  return jsonFields(ctx, variant).filter(({ name, type, optional }) =>
    inField(name, () => usesOwn(ctx, ref, type, { optional }))
  );
}

/** `x`, a member of a union, as {@link debugInPlace}, but for the fields with an instance. */
function debugVariant(g: DebugGen, t: ts.Type, x: string): string {
  const { ctx } = g.json;
  const own = ownVariantFields(ctx, STD_DEBUG, t);
  if (own.length === 0) return debugInPlace(g, t, x);
  const fields = own.map(({ name, type, optional }) => {
    const shown = inField(name, () => ownExpr(ctx, debugForm(g), type, "v", { optional }));
    return `k === ${JSON.stringify(name)} ? ${shown} : `;
  });
  const print =
    `([k, v]: [string, any]) => { ` +
    `const text = v === undefined ? undefined : ${fields.join("")}${debugInPlace(g, t, "v")}; ` +
    `return text === undefined ? [] : [JSON.stringify(k) + ":" + text]; }`;
  return `"{" + ${builtinName(ctx, "Object")}.entries(${x}).flatMap(${print}).join(",") + "}"`;
}

// Debug derivation via Generic
registerBuiltinDerivation("Debug", {
  typeclassName: "Debug",
  fieldTypeclass: null,
  // A union's member is shown whole, with JSON.stringify, which leaves symbol keys out.
  handles: { product: ["named-symbol", "call"], variant: ["index"] },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames) return null;
    const fields = [
      ...meta.fieldNames.map((name) => ({ name, key: undefined })),
      ...unlistedSymbols(ctx, meta).filter((f) => !isFunctionType(f.type)),
    ];
    const types = mirrorTypes.get(meta);
    const g = types && debugGen(ctx, types.self);
    const pairs = fields
      .map((f, i) => {
        const [type, optional] =
          "type" in f ? [f.type, f.optional] : [types?.fieldTypes[i], types?.optional[i]];
        const x = accessField("a", f);
        const shown =
          g && type
            ? inField(f.name, () => ownExpr(ctx, debugForm(g), type, x, { optional }))
            : `JSON.stringify(${x})`;
        return `${f.name}: \${${shown}}`;
      })
      .join(", ");
    const instance = `({ debug: (a: ${typeName}): string => \`${typeName} { ${pairs} }\` })`;
    return g?.usesContents ? withContents(ctx, instance) : instance;
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const disc = meta.discriminant;
    const types = mirrorTypes.get(meta);
    const g = types && debugGen(ctx, types.self);
    const cases = meta.variants
      .map((v, i) => {
        const type = types?.variantTypes?.[i];
        const shown = g && type ? debugVariant(g, type, "a") : "JSON.stringify(a)";
        return `case ${JSON.stringify(v.tag)}: return \`${v.typeName}(\${${shown}})\`;`;
      })
      .join(" ");
    const instance = `({ debug: (a: ${typeName}): string => { switch (${access("(a as any)", disc)}) { ${cases} default: return String(a) } } })`;
    return g?.usesContents ? withContents(ctx, instance) : instance;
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
    const types = mirrorTypes.get(meta);
    const defaults = meta.fieldNames
      .map((name, i) => {
        const ft = meta.fieldTypes![i];
        const stripped = stripNullableText(ft);
        const type = types?.fieldTypes[i];
        const split = type && splitNullable(ctx, type);
        const optional = types?.optional[i];
        const own = type && inField(name, () => wholeRef(ctx, STD_DEFAULT, type, { optional }));
        let val: string;
        if (own) val = `${own}.default()`;
        else if (split ? split.nullable : stripped !== ft.trim()) val = "undefined";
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
  readsOnlyTag: true,
  fieldTypeclass: null,
  // A union's member is copied whole.
  handles: { product: ["call"], variant: ["index"] },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);
    const helpers: JsonGen["helpers"] = [];
    const convert = (
      dir: JsonGen["dir"],
      from: string,
      place: (optional: boolean) => JsonPlace
    ): Array<string | undefined> => {
      if (!types) return meta.fieldNames!.map(() => undefined);
      const g = jsonGen(ctx, dir, types.self, helpers);
      const codes = meta.fieldNames!.map((name, i) => {
        const [type, optional] = [types.fieldTypes[i], types.optional[i]];
        const [x, at] = [access(from, name), { shown: name }];
        return inField(
          name,
          () => jsonOwn(g, type, x, at, optional) ?? jsonValue(g, type, x, at, place(optional))
        );
      });
      writeJsonHelpers(g);
      return codes;
    };
    const written = convert("write", "a", (optional) => ({ undef: optional ? "also" : undefined }));
    const read = convert("read", "obj", () => ({ undef: "never", checked: true }));
    const toFields = meta.fieldNames
      .map((name, i) => `${objKey(name)}: ${written[i] ?? access("a", name)}`)
      .join(", ");
    // Optionality comes from the checker mirror (`x?: T`); a pre-registered
    // meta without one falls back to the type text (a field whose type
    // admits `undefined` is treated as optional, anything else as required).
    const isOptional = meta.fieldTypes.map(
      (ft, i) =>
        types?.optional[i] ??
        splitTopLevelUnion(ft).some((p) => p.trim() === "undefined" || p.trim() === "void")
    );
    const validations = meta.fieldNames
      .map((name, i) => {
        const v = access("obj", name);
        const ft = meta.fieldTypes![i];
        // What converts a field checks its type too.
        const check = read[i] ? undefined : runtimeTypeCheck(ft, v);
        if (check === "true") return "";
        const typeError = `throw new Error(${JSON.stringify(`Field ${name} must be ${ft}`)});`;
        const checked = check ? `if (!(${check})) ${typeError}` : "";
        if (isOptional[i])
          return check ? `if (${v} !== undefined && !(${check})) ${typeError}` : "";
        // Required: a missing field is an error, not a silently-accepted hole.
        return `if (${v} === undefined) throw new Error(${JSON.stringify(`Missing required field ${name}`)}); ${checked}`;
      })
      .filter((x) => x)
      .join(" ");
    const converted = meta.fieldNames.flatMap((name, i) => {
      if (!read[i]) return [];
      const entry = `${objKey(name)}: ${read[i]}`;
      return isOptional[i] ? `...(${access("obj", name)} !== undefined && { ${entry} })` : entry;
    });
    const reads = converted.length > 0;
    const value = reads ? `{ ...obj, ${converted.join(", ")} }` : "obj";
    return withJsonHelpers(
      `({ toJson: (a: ${typeName}): unknown => ({ ${toFields} }), fromJson: (json: unknown): ${typeName} => { if (typeof json !== "object" || json === null) throw new Error("Expected object"); const obj = json as Record<string, ${reads ? "any" : "unknown"}>; ${validations} return ${value} as unknown as ${typeName}; } })`,
      reads,
      helpers
    );
  },

  deriveSum(ctx, typeName, meta) {
    if (!meta.variants || !meta.discriminant) return null;
    const d = access("obj", meta.discriminant);
    const validTags = tagsOf(meta)
      .map((tag) => JSON.stringify(tag))
      .join(", ");
    const types = mirrorTypes.get(meta);
    const helpers: JsonGen["helpers"] = [];
    const convert = (
      dir: JsonGen["dir"],
      from: string
    ): { whole?: string; own: readonly string[] } => {
      if (!types) return { own: [] };
      const g = jsonGen(ctx, dir, types.self, helpers);
      const whole = jsonValue(g, types.self, from, { shown: typeName });
      const own = jsonOwnVariants(g, meta, types, from);
      writeJsonHelpers(g);
      return { whole, own };
    };
    const written = convert("write", "a");
    const { whole, own } = convert("read", "obj");
    const read = own.length > 0 ? `{ ...(${whole ?? "obj"}), ${own.join(", ")} }` : whole;
    const fields = [`...${written.whole ?? "a"}`, ...written.own].join(", ");
    return withJsonHelpers(
      `({ toJson: (a: ${typeName}): unknown => ({ ${fields} }), fromJson: (json: unknown): ${typeName} => { if (typeof json !== "object" || json === null) throw new Error("Expected object"); const obj = json as Record<string, ${read ? "any" : "unknown"}>; if (typeof ${d} !== "string") throw new Error("Missing discriminant"); if (![${validTags}].includes(${d} as string)) throw new Error("Invalid tag"); return ${read ? `(${read})` : "obj"} as unknown as ${typeName}; } })`,
      read !== undefined,
      helpers
    );
  },
});

// TypeGuard derivation via Generic
registerBuiltinDerivation("TypeGuard", {
  typeclassName: "TypeGuard",
  readsOnlyTag: true,
  fieldTypeclass: null,
  // Only the tag of a union's member is checked.
  handles: {
    product: ["open-index", "named-symbol"],
    variant: ["private", "symbol", "index"],
  },
  hasFieldInstance: () => true,

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);
    const checks = [
      `typeof value === "object"`,
      `value !== null`,
      ...meta.fieldNames.map((name, i) => {
        const [type, optional] = [types?.fieldTypes[i], types?.optional[i]];
        const v = access("(value as any)", name);
        return inField(name, () => guardExpr(ctx, type, meta.fieldTypes![i], v, optional));
      }),
      ...unlistedFunctions(ctx, meta).map(
        (f) => `typeof ${access("(value as any)", f.name)} === "function"`
      ),
      ...unlistedSymbols(ctx, meta).map((f) => {
        const text = ctx.typeChecker.typeToString(f.type);
        const v = accessField("(value as any)", f);
        return inField(f.name, () => guardExpr(ctx, f.type, text, v, f.optional));
      }),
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
  probeField: (ctx, t) => combineExpr(ctx, STD_SEMIGROUP, t, "a", "b", { probe: true }) !== null,
  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);
    const combines: string[] = [];
    for (let i = 0; i < meta.fieldNames.length; i++) {
      const name = meta.fieldNames[i];
      const x = access("a", name);
      const y = access("b", name);
      const c = inField(name, () =>
        types
          ? combineExpr(ctx, STD_SEMIGROUP, types.fieldTypes[i], x, y, {
              optional: types.optional[i],
            })
          : combineExprFromText(meta.fieldTypes![i], x, y)
      );
      if (c === null) return null;
      combines.push(`${objKey(name)}: ${c}`);
    }
    for (const f of unlistedFunctions(ctx, meta)) {
      const c = inField(f.name, () =>
        combineExpr(ctx, STD_SEMIGROUP, f.type, access("a", f.name), access("b", f.name))
      );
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
    combineExpr(ctx, STD_MONOID, t, "a", "b", { probe: true }) !== null &&
    emptyExpr(ctx, t, { probe: true }) !== null,
  hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean"])),

  deriveProduct(ctx, typeName, meta) {
    if (!meta.fieldNames || !meta.fieldTypes) return null;
    const types = mirrorTypes.get(meta);
    const empties: string[] = [];
    const combines: string[] = [];
    for (let i = 0; i < meta.fieldNames.length; i++) {
      const name = meta.fieldNames[i];
      const x = access("a", name);
      const y = access("b", name);
      const [e, c] = inField(name, () => {
        const text = meta.fieldTypes![i];
        if (!types) return [emptyExprFromText(text), combineExprFromText(text, x, y)];
        const [type, optional] = [types.fieldTypes[i], types.optional[i]];
        return [
          emptyExpr(ctx, type, { optional }),
          combineExpr(ctx, STD_MONOID, type, x, y, { optional }),
        ];
      });
      if (e === null || c === null) return null;
      empties.push(`${objKey(name)}: ${e}`);
      combines.push(`${objKey(name)}: ${c}`);
    }
    for (const f of unlistedFunctions(ctx, meta)) {
      const [e, c] = inField(f.name, () => [
        emptyExpr(ctx, f.type),
        combineExpr(ctx, STD_MONOID, f.type, access("a", f.name), access("b", f.name)),
      ]);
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
  /** It can be `null`, `undefined` or absent; or of these only `undefined`, which `own` doesn't take. */
  readonly nullable: boolean | "undefined";
  readonly element?: OrdShape;
  /** The instance that compares it. */
  readonly own?: string;
}

function ordShape(ctx: MacroContext, t: ts.Type, optional = false): OrdShape {
  const { base, nullable } = splitNullable(ctx, t);
  const own = ownRef(ctx, STD_ORD, t, { optional, inPlace: () => ordersInPlace(ctx, t) });
  if (own) {
    const { ref, besides } = own;
    return { own: ref, nullable: besides === "undefined" ? besides : besides !== "nothing" };
  }
  const element = arrayElementType(ctx, base);
  return {
    // With `exactOptionalPropertyTypes`, only `optional` says that the field can be absent.
    nullable: nullable || optional || nullsHidden(ctx),
    element: element && ordShape(ctx, element),
  };
}

const ORDERED_TEXTS = makePrimitiveChecker(new Set(["number", "string", "boolean", "bigint"]));

function ordersInPlace(ctx: MacroContext, t: ts.Type): boolean {
  return (
    ORDERED_TEXTS(ctx.typeChecker.typeToString(t)) || isOrderedPrimitive(splitNullable(ctx, t).base)
  );
}

/** Does every part of a value of type `t` have an instance, or an order of its own? */
function isOrdered(ctx: MacroContext, t: ts.Type): boolean {
  if (ownInstance(ctx, fieldTypeclassRef(STD_ORD), t, { probe: true })) return true;
  const element = arrayElementType(ctx, splitNullable(ctx, t).base);
  return element ? isOrdered(ctx, element) : ordersInPlace(ctx, t);
}

function hasOwnOrd(ctx: MacroContext, { name, type, optional }: DataProperty): boolean {
  const options = { optional, probe: true };
  return inField(name, () => !!ownInstance(ctx, fieldTypeclassRef(STD_ORD), type, options));
}

function ordField(ctx: MacroContext, f: DataProperty): DataProperty & { shape: OrdShape } {
  return { ...f, shape: inField(f.name, () => ordShape(ctx, f.type, f.optional)) };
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
    const order = shape.own
      ? `${shape.own}.compare(${x}, ${y})`
      : `${x} < ${y} ? -1 : ${x} > ${y} ? 1 : 0`;
    code = `{ const c = ${order}; if (c !== 0) return c; }`;
  }
  if (!shape.nullable) return code;
  const first = (nothing: string): string =>
    `if (${x} === ${nothing} || ${y} === ${nothing}) return ${x} === ${nothing} ? -1 : 1;`;
  const nothing = shape.nullable === "undefined" ? ["undefined"] : ["undefined", "null"];
  return `if (${x} !== ${y}) { ${nothing.map(first).join(" ")} ${code} }`;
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

/** {@link checkExpr}, with the instances that are in scope for the value ({@link ownExpr}). */
function guardExpr(
  ctx: MacroContext,
  t: ts.Type | undefined,
  text: string,
  v: string,
  optional?: boolean
): string {
  if (!t) return checkExpr(ctx, t, text, v);
  const form: OwnForm = {
    tc: STD_TYPEGUARD,
    handlesAll: true,
    call: (ref, x) => `${ref}.is(${x})`,
    nothing: () => "true",
    // The copy has `undefined` for a hole, which `every` would skip.
    list: (x, each) => `(Array.isArray(${x}) && [...${x}].every(${each}))`,
    inPlace: (u, x) => checkExpr(ctx, u, u === t ? text : ctx.typeChecker.typeToString(u), x),
  };
  return ownExpr(ctx, form, t, v, { optional })!;
}

/** {@link runtimeTypeCheck}, by the type for a value that can be a function. */
function checkExpr(ctx: MacroContext, t: ts.Type | undefined, ft: string, v: string): string {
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

/** {@link showFieldExpr}, with the instances that are in scope for the value ({@link ownExpr}). */
function showExprOf(
  ctx: MacroContext,
  t: ts.Type,
  x: string,
  options: Omit<OwnLookup, "inPlace">,
  text = ctx.typeChecker.typeToString(t)
): string | null {
  const form: OwnForm = {
    tc: STD_SHOW,
    call: (ref, x) => `${ref}.show(${x})`,
    nothing: (x) => `String(${x})`,
    list: (x, each) => `"[" + ${x}.map(${each}).join(", ") + "]"`,
    inPlace: (u, x) =>
      showFieldExpr(u === t ? text : ctx.typeChecker.typeToString(u), x) ?? showPlain(ctx, u, x),
  };
  return ownExpr(ctx, form, t, x, options);
}

/**
 * {@link showFieldExpr} for a type whose text doesn't say that it is a string or
 * a number, or an array of them: a literal, a brand, an enum, an alias. std's
 * `Show<string>` serves those too.
 */
function showPlain(ctx: MacroContext, t: ts.Type, x: string): string | null {
  const { base, nullable } = splitNullable(ctx, t);
  const element = ctx.typeChecker.isArrayType(base) ? arrayElementType(ctx, base) : undefined;
  let shown: string | null;
  if (element) {
    const e = `__e${deriveState.lambdaDepth++}`;
    const each = showPlain(ctx, element, e);
    deriveState.lambdaDepth--;
    shown = each && `"[" + ${x}.map((${e}) => ${each}).join(", ") + "]"`;
  } else {
    const fn = primitiveShowExpr(primitiveKindOf(base));
    shown = fn && `${fn}(${x})`;
  }
  // The cache's key has the field's text, which doesn't say this.
  deriveState.structureDependence++;
  return shown && nullable ? `(${x} == null ? String(${x}) : ${shown})` : shown;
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

/** {@link primitiveHashExpr}, with the instances that are in scope for the value ({@link ownExpr}). */
function hashExprOf(
  ctx: MacroContext,
  t: ts.Type,
  x: string,
  options: Omit<OwnLookup, "inPlace">,
  text = ctx.typeChecker.typeToString(t)
): string | null {
  const form: OwnForm = {
    tc: STD_HASH,
    call: (ref, x) => `${ref}.hash(${x})`,
    nothing: () => "0",
    inPlace: (u, x) => {
      const maybeNull = nullsHidden(ctx) || options.optional === true;
      const written = u === t ? text : ctx.typeChecker.typeToString(u);
      const hash = primitiveHashExpr(written, x, maybeNull);
      if (hash) return hash;
      // A literal, a brand or an enum: std's `Hash<string>` serves it too.
      const { base, nullable } = splitNullable(ctx, u);
      // The cache's key has the field's text, which doesn't say this.
      deriveState.structureDependence++;
      const kind = primitiveKindOf(base);
      // `Array.from` doesn't see that a brand of `string` is iterable.
      const inner = primitiveHashExpr(kind, kind === "string" ? `String(${x})` : x, false);
      return inner && (maybeNull || nullable) ? `(${x} == null ? 0 : ${inner})` : inner;
    },
  };
  return ownExpr(ctx, form, t, x, options);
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
