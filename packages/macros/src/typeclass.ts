/**
 * Typeclass Macros - Scala 3-like typeclasses with auto-derivation
 *
 * Provides a complete typeclass system inspired by Scala 3:
 *
 * 1. @typeclass - Defines a typeclass from an interface
 * 2. @impl - Registers a typeclass instance for a type
 * 3. @derive - Auto-derives typeclass instances for product/sum types
 * 4. summon<TC<A>>() - Compile-time implicit resolution
 * 5. Extension methods - Typeclass methods available directly on types
 *
 * ## Scala 3 Derivation Rules
 *
 * Product types (interfaces/classes with fields):
 *   - If all fields have TC instances, the product type can derive TC
 *   - Derivation combines field instances (e.g., Eq checks all fields equal)
 *
 * Sum types (discriminated unions):
 *   - If all variants have TC instances, the sum type can derive TC
 *   - Derivation dispatches on discriminant
 *
 * ## Example
 *
 * ```typescript
 * // Define a typeclass
 * /** @typeclass *\/
 * interface Show<A> {
 *   show(a: A): string;
 * }
 *
 * // Provide an instance
 * /** @impl Show<number> *\/
 * const showNumber: Show<number> = {
 *   show: (a) => String(a),
 * };
 *
 * // Auto-derive for product types
 * /** @derive(Show, Eq) *\/
 * interface Point {
 *   x: number;
 *   y: number;
 * }
 *
 * // Implicit extension methods -- just call methods directly!
 * const p: Point = { x: 1, y: 2 };
 * p.show();              // "Point(x = 1, y = 2)"  -- rewritten by transformer
 * p.eq({ x: 1, y: 2 }); // true                   -- rewritten by transformer
 *
 * // The transformer rewrites p.show() to a call on the resolved instance:
 * //   Point.Show.show(p)
 *
 * // Explicit extend() wrapper still works too:
 * extend(p).show();      // same result
 *
 * // Summon instances explicitly
 * const showPoint = summon<Show<Point>>();
 * showPoint.show(p); // "Point(x = 1, y = 2)"
 * ```
 */

import * as ts from "typescript";
import {
  defineAttributeMacro,
  defineExpressionMacro,
  deriveMacroAt,
  globalRegistry,
  sourceTextOf,
} from "@typesugar/core";
import {
  type DiagnosticFix,
  MacroContext,
  parseTypeInstantiation,
  isSyntheticNode,
  packageNameOfSourceFile,
  packageModule,
  resolveModuleInProgram,
} from "@typesugar/core";
import {
  registerInstanceMethodsFromAST,
  extractMethodsFromObjectLiteral,
  type DictMethod,
} from "./specialize.js";
// Static: neither imports this module, directly or through others.
import { inliningFailureReporter, methodInlineSymbols } from "./instance-extraction.js";
import { objectCanChange } from "./can-change.js";
import { rewrittenSyntax } from "./rewritten-syntax.js";
import { appliedName, derivedCallOf, implTagOf } from "./instance-scanner.js";
import { readGenericInstance } from "./generic-instance.js";
import { typeclassArguments } from "./type-arguments.js";
import { buildFound, writtenType } from "./instance-emission.js";
import { findForArguments, isOnlyMissing, othersOf } from "./instance-lookup.js";
import {
  instancesForMethod,
  reportAmbiguousMethod,
  type Receiver,
  writtenInstance,
  methodInstanceReference,
  type MethodInstance,
} from "./method-instance.js";
import {
  reportBroughtInParts,
  derivationNotes,
  fieldsRemedy,
  reportFailure,
  forWholeNotes,
  untaggedText,
  elsewhereText,
  type FailureText,
} from "./instance-messages.js";
import type { AskedIn } from "./instances-elsewhere.js";
import {
  warnDerivedInPlace,
  notOwnedTypeHelp,
  primitiveInstanceHelp,
  suggestedInstanceName,
} from "./derived-in-place.js";
import {
  formatResolutionTrace,
  generateHelpFromTrace,
  type ResolutionAttempt,
  type ResolutionTrace,
} from "@typesugar/core";
import type { DerivationResult } from "./auto-derive.js";
import type { AmbiguousField } from "./field-instances.js";
import { reportAmbiguousField, reportFieldUses, type FieldReport } from "./field-warnings.js";
import { declareInstanceFix, summonToDerivedFix } from "./instance-fixes.js";
import { reportOtherInstance, reportOtherUse } from "./previous-answers.js";
import {
  globalResolutionScope,
  cloneNodeDeep,
  cloneWithoutPositions,
  unresolvedImportRef,
} from "@typesugar/core";
import {
  TS9001,
  TS9005,
  TS9008,
  TS9010,
  TS9011,
  TS9012,
  TS9101,
  TS9103,
  TS9106,
  TS9107,
  TS9305,
} from "@typesugar/core";
import {
  DISCRIMINANT_HELP,
  hiddenNull,
  unionDiscriminant,
  writtenUnionMembers,
  type UnionMember,
} from "./union-members.js";
import { getSuggestionsForTypeclass, recordUndo, sharedAcrossBuilds } from "@typesugar/core";
import { tagAgreement } from "./tag-agreement.js";
import { firstUnresolvedTagReport, unresolvedTagMessage } from "./typeclass-identity.js";
import { resolveTypeConstructorViaTypeChecker, parseTypeConstructor } from "./hkt.js";
import {
  resolveInstance,
  findNearInstances,
  nearInstanceAdvice,
  followTypeclassSymbol,
  typeclassKeyName,
  resolveTypeclassNameAt,
  sameTypeclassRef,
  type TypeclassRef,
  type ResolutionResult,
  buildInstanceReference,
  buildInstanceReferenceAt,
} from "./instance-resolver.js";
import type { WantedArgument } from "./type-arguments.js";
import { setDerivedCallCheck } from "./derived-call-check.js";
// Circular by design (typeclass-index seeds from this module's STANDARD_TYPECLASS_DEFS);
// only referenced inside macro `expand` bodies, so the binding is resolved at call time.
import {
  getTypeclassesDeclaringMethod,
  getTypeclassDef,
  isHktTypeclass as isHktTypeclassDeclared,
  isTypeclassDeclared,
} from "./typeclass-index.js";

// ============================================================================
// Safe Node Text Extraction
// ============================================================================

/**
 * Get text from a TypeScript node, handling synthetic nodes (nodes created
 * programmatically without source positions) that would throw with `.getText()`.
 *
 * TS < 5.8 throws "Node must have a real position for this operation" on
 * synthetic nodes. This helper falls back to the printer in that case.
 */
const printer = ts.createPrinter({ removeComments: true });
const dummySourceFile = ts.createSourceFile("", "", ts.ScriptTarget.Latest);

function getNodeText(node: ts.Node): string {
  // Check if this is a synthetic node
  if (isSyntheticNode(node)) {
    return printer.printNode(ts.EmitHint.Unspecified, node, dummySourceFile);
  }

  // Try to get the source file for real nodes
  try {
    const sourceFile = node.getSourceFile();
    if (sourceFile) {
      return node.getText(sourceFile);
    }
  } catch {
    // getSourceFile() can throw for synthetic nodes
  }

  // Fallback to printer
  return printer.printNode(ts.EmitHint.Unspecified, node, dummySourceFile);
}

// ============================================================================
// Instance Registry - Tracks typeclass instances at compile time
// ============================================================================

interface TypeclassInfo {
  /** Name of the typeclass (e.g., "Show", "Eq") */
  name: string;
  /** Type parameter name (e.g., "A" in Show<A>) */
  typeParam: string;
  /** Methods defined by the typeclass */
  methods: TypeclassMethod[];
  /** Whether this typeclass supports auto-derivation for products */
  canDeriveProduct: boolean;
  /** Whether this typeclass supports auto-derivation for sums */
  canDeriveSum: boolean;
  /**
   * Full interface body text for HKT expansion.
   * Used to dynamically generate concrete types by substituting Kind<F, A> → ConcreteType<A>.
   */
  fullSignatureText?: string;
  /**
   * Operator syntax mappings: operator string -> method name.
   * Built automatically from methods annotated with `@op` JSDoc tags.
   */
  syntax?: Map<string, string>;
  /**
   * Whether the typeclass interface is exported.
   * If true, runtime registry is emitted for external consumers.
   * If false, only compile-time resolution is used (zero-cost).
   */
  isExported?: boolean;
  /**
   * All type parameter names of the interface (the first is `typeParam`).
   * Used for positional substitution when flattening inherited members.
   */
  typeParams?: string[];
  /**
   * Named member signatures (member name + raw source text), used by the
   * op-index to flatten inherited members across `extends` clauses.
   */
  memberEntries?: Array<{ name: string; node: ts.TypeElement }>;
  /**
   * `extends` heritage references: parent typeclass name + type argument texts,
   * and the reference node, which the op-index resolves through the checker to
   * the parent's declaration to inherit members and HKT-ness.
   */
  heritage?: Array<{ name: string; typeArgs: string[]; expression?: ts.Expression }>;
  /**
   * Whether a member signature applies the interface's own type parameter as a
   * type constructor (`Kind<F, ...>`). Direct members only; the op-index
   * computes the transitive (heritage-aware) HKT flag from this.
   */
  usesKind?: boolean;
}

interface TypeclassMethod {
  name: string;
  /** Parameters (excluding the typeclass's type param, which is the "self") */
  params: Array<{ name: string; typeString: string }>;
  /** Return type as string */
  returnType: string;
  /** Whether the first parameter is the "self" type (for extension methods) */
  isSelfMethod: boolean;
  /**
   * Operator symbol declared via `@op` JSDoc tag, if any. When the method has
   * several `@op` tags this is the first; see {@link operatorSymbols}.
   */
  operatorSymbol?: string;
  /**
   * Every operator symbol declared via `@op` JSDoc tags, in source order. A
   * method may carry more than one tag to map equivalent spellings of the same
   * operation (`@op ===` and `@op ==` on `Eq.equals`). Set whenever a method is
   * read from a declaration (`operatorSymbols[0] === operatorSymbol`); a
   * hand-built method may set only `operatorSymbol`, which then counts as the
   * single symbol.
   */
  operatorSymbols?: string[];
}

interface InstanceInfo {
  /** Typeclass name */
  typeclassName: string;
  /** Concrete type this instance is for */
  forType: string;
  /** Variable name holding the instance */
  instanceName: string;
  /** Companion property path, e.g. "Point.Eq" or "Eq.number" */
  companionPath?: string;
  /** Whether this was auto-derived */
  derived: boolean;
  /**
   * Module specifier where the instance variable is exported.
   * Used by the transformer to inject imports when operator rewriting
   * references an instance from another module.
   */
  sourceModule?: string;
}

// ============================================================================
// Operator Syntax Lookup — operator → typeclass method mappings
// ============================================================================

interface SyntaxEntry {
  typeclass: string;
  method: string;
}

/**
 * Get all typeclasses that declare a method with the given name.
 *
 * This is the method-name analogue of operator lookup: it powers
 * the instance-method sugar (`x.method(args)` → `Companion.method(x, args)`) by
 * mapping a called method name back to the typeclass(es) that define it.
 * Multiple typeclasses may declare the same method name — ambiguity is resolved
 * at the call site by checking which one has an instance for the receiver type.
 */
function getTypeclassesForMethod(methodName: string): SyntaxEntry[] | undefined {
  // Registry-free (PEP-052): the diagnostic suppression filter that calls this runs at
  // check-time (`noEmit`), where no transformer has populated user typeclasses — so
  // the static standard definitions are the authoritative method→typeclass source.
  const entries: SyntaxEntry[] = [];

  for (const def of STANDARD_TYPECLASS_DEFS) {
    if (def.methods.some((m) => m.name === methodName)) {
      entries.push({ typeclass: def.name, method: methodName });
    }
  }

  return entries.length > 0 ? entries : undefined;
}

// ============================================================================
// Standard Typeclass Definitions — Registered at Load Time (Zero-Cost)
// ============================================================================
// These are registered when @typesugar/macros loads (at transform time).
// This ensures standard typeclass operators work without runtime registration.

interface StandardTypeclassDef {
  name: string;
  typeParam: string;
  methods: TypeclassMethod[];
  canDeriveProduct: boolean;
  canDeriveSum: boolean;
  syntax: Map<string, string>;
}

const STANDARD_TYPECLASS_DEFS: StandardTypeclassDef[] = [
  {
    name: "Eq",
    typeParam: "A",
    methods: [
      {
        name: "equals",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "boolean",
        isSelfMethod: false,
        operatorSymbol: "===",
        operatorSymbols: ["===", "=="],
      },
      {
        name: "notEquals",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "boolean",
        isSelfMethod: false,
        operatorSymbol: "!==",
        operatorSymbols: ["!==", "!="],
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map([
      ["===", "equals"],
      ["==", "equals"],
      ["!==", "notEquals"],
      ["!=", "notEquals"],
    ]),
  },
  {
    name: "Ord",
    typeParam: "A",
    methods: [
      {
        name: "compare",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "number",
        isSelfMethod: false,
      },
      {
        name: "lessThan",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "boolean",
        isSelfMethod: false,
        operatorSymbol: "<",
      },
      {
        name: "lessThanOrEqual",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "boolean",
        isSelfMethod: false,
        operatorSymbol: "<=",
      },
      {
        name: "greaterThan",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "boolean",
        isSelfMethod: false,
        operatorSymbol: ">",
      },
      {
        name: "greaterThanOrEqual",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "boolean",
        isSelfMethod: false,
        operatorSymbol: ">=",
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map([
      ["<", "lessThan"],
      ["<=", "lessThanOrEqual"],
      [">", "greaterThan"],
      [">=", "greaterThanOrEqual"],
    ]),
  },
  {
    name: "Semigroup",
    typeParam: "A",
    methods: [
      {
        name: "combine",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "+",
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: false,
    syntax: new Map([["+", "combine"]]),
  },
  {
    name: "Monoid",
    typeParam: "A",
    methods: [
      {
        name: "combine",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "+",
      },
      { name: "empty", params: [], returnType: "A", isSelfMethod: false },
    ],
    canDeriveProduct: true,
    canDeriveSum: false,
    syntax: new Map([["+", "combine"]]),
  },
  {
    name: "Group",
    typeParam: "A",
    methods: [
      {
        name: "combine",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "+",
      },
      { name: "empty", params: [], returnType: "A", isSelfMethod: false },
      {
        name: "inverse",
        params: [{ name: "a", typeString: "A" }],
        returnType: "A",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: false,
    canDeriveSum: false,
    syntax: new Map([["+", "combine"]]),
  },
  {
    name: "Numeric",
    typeParam: "A",
    methods: [
      {
        name: "add",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "+",
      },
      {
        name: "sub",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "-",
      },
      {
        name: "mul",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "*",
      },
      {
        name: "div",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "/",
      },
      {
        name: "pow",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "**",
      },
    ],
    canDeriveProduct: false,
    canDeriveSum: false,
    syntax: new Map([
      ["+", "add"],
      ["-", "sub"],
      ["*", "mul"],
      ["/", "div"],
      ["**", "pow"],
    ]),
  },
  {
    name: "Integral",
    typeParam: "A",
    methods: [
      {
        name: "div",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "/",
      },
      {
        name: "mod",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "%",
      },
    ],
    canDeriveProduct: false,
    canDeriveSum: false,
    syntax: new Map([
      ["/", "div"],
      ["%", "mod"],
    ]),
  },
  {
    name: "Fractional",
    typeParam: "A",
    methods: [
      {
        name: "div",
        params: [
          { name: "a", typeString: "A" },
          { name: "b", typeString: "A" },
        ],
        returnType: "A",
        isSelfMethod: false,
        operatorSymbol: "/",
      },
    ],
    canDeriveProduct: false,
    canDeriveSum: false,
    syntax: new Map([["/", "div"]]),
  },

  // PEP-017 Wave 1: New typeclasses for derive unification

  {
    name: "Clone",
    typeParam: "A",
    methods: [
      {
        name: "clone",
        params: [{ name: "a", typeString: "A" }],
        returnType: "A",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map(),
  },
  {
    name: "Debug",
    typeParam: "A",
    methods: [
      {
        name: "debug",
        params: [{ name: "a", typeString: "A" }],
        returnType: "string",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map(),
  },
  {
    name: "Show",
    typeParam: "A",
    methods: [
      {
        name: "show",
        params: [{ name: "a", typeString: "A" }],
        returnType: "string",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map(),
  },
  {
    name: "Default",
    typeParam: "A",
    methods: [
      {
        name: "default",
        params: [],
        returnType: "A",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: false,
    syntax: new Map(),
  },
  {
    name: "Json",
    typeParam: "A",
    methods: [
      {
        name: "toJson",
        params: [{ name: "a", typeString: "A" }],
        returnType: "unknown",
        isSelfMethod: false,
      },
      {
        name: "fromJson",
        params: [{ name: "json", typeString: "unknown" }],
        returnType: "A",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map(),
  },
  {
    name: "TypeGuard",
    typeParam: "A",
    methods: [
      {
        name: "is",
        params: [{ name: "value", typeString: "unknown" }],
        returnType: "boolean",
        isSelfMethod: false,
      },
    ],
    canDeriveProduct: true,
    canDeriveSum: true,
    syntax: new Map(),
  },
];

/**
 * Static op/method metadata for the standard typeclasses, derived from the
 * built-in definitions. This is plain immutable data (NOT the mutable
 * `typeclassRegistry`); the typeclass index consumes it as a built-in fallback so
 * standard typeclass operators/methods resolve even when the typeclass interface
 * isn't present in the program's source (e.g. code/tests that don't import std).
 */
export function getStandardTypeclassOpInfos(): Array<{
  name: string;
  opToMethod: Map<string, string>;
  methodNames: Set<string>;
  def: TypeclassInfo;
}> {
  return STANDARD_TYPECLASS_DEFS.map((def) => ({
    name: def.name,
    opToMethod: new Map(def.syntax),
    methodNames: new Set(def.methods.map((m) => m.name)),
    // Full definition for the op-index's definition store (HKT expansion, public API).
    // Std defs carry no fullSignatureText — HKT expansion uses the template fallback.
    def: {
      name: def.name,
      typeParam: def.typeParam,
      methods: def.methods,
      canDeriveProduct: def.canDeriveProduct,
      canDeriveSum: def.canDeriveSum,
      syntax: def.syntax,
    },
  }));
}

/**
 * Extract every operator symbol from the JSDoc `@op` tags on a method
 * signature, in source order, without duplicates. A method carries one tag per
 * operator it handles, so equivalent spellings map to the same method:
 *
 * @param member - The method signature node to check
 * @returns The operator symbols of all non-empty `@op` tags (empty if none)
 *
 * @example
 * ```typescript
 * interface Eq<A> {
 *   /**
 *    * @op ===
 *    * @op ==
 *    *\/
 *   equals(a: A, b: A): boolean;
 * }
 * ```
 */
export function extractOpsFromJSDoc(member: ts.Node): string[] {
  const ops: string[] = [];
  for (const tag of ts.getJSDocTags(member)) {
    if (tag.tagName.text !== "op") continue;
    const comment =
      typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
    const trimmed = comment?.trim();
    if (trimmed && !ops.includes(trimmed)) ops.push(trimmed);
  }
  return ops;
}

/**
 * Extract the first operator symbol from a method signature's JSDoc `@op`
 * tags. A method may carry several `@op` tags; use
 * {@link extractOpsFromJSDoc} to read all of them.
 *
 * @param member - The method signature node to check
 * @returns The operator symbol if a valid @op tag is found, undefined otherwise
 *
 * @example
 * ```typescript
 * interface Eq<A> {
 *   /** @op === *\/
 *   eq(a: A, b: A): boolean;
 * }
 * ```
 */
export function extractOpFromJSDoc(member: ts.Node): string | undefined {
  return extractOpsFromJSDoc(member)[0];
}

// ============================================================================
// Helpers
// ============================================================================

function uncapitalize(str: string): string {
  return str.charAt(0).toLowerCase() + str.slice(1);
}

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Generate the internal variable name for a typeclass instance.
 *
 * INTENTIONALLY UNHYGIENIC: Instance names like `showPoint`, `eqNumber` are still
 * generated for internal use (specialization, inlining, registry tracking), but are
 * no longer the primary public API. Users access instances via companion objects:
 *   - Data type companion: Point.Eq, Point.Show (for user-defined types)
 *   - Typeclass companion: Eq.number, Show.string (for primitives)
 * See PEP-032 for the companion object pattern.
 */
function instanceVarName(tcName: string, typeName: string): string {
  return `${uncapitalize(tcName)}${capitalize(typeName)}`;
}

/**
 * Resolve the code-gen reference for a typeclass instance on a field type.
 *
 * The API a derivation — builtin or external — uses to look up field-level
 * instances: the instance resolver's scope search for `typeclass` (by
 * declaration, or by `(module, name)`; PEP-060 item 13) on the field's type,
 * nullish part removed. Undefined when no instance is found: the caller
 * reports the field, rather than emitting an unchecked `Eq.<type>`.
 *
 * @param ctx       - The macro context (provides program, typeChecker, sourceFile)
 * @param typeclass - The typeclass, e.g. `stdTypeclass("Ord")` or a resolved reference
 * @param fieldType - The field's type
 * @returns A code expression string referencing the resolved instance, or undefined
 */
export function resolveFieldInstance(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  fieldType: ts.Type
): string | undefined {
  // Resolve from the non-nullable part: an optional `Point | undefined`
  // field is served by the `Point` instance (callers guard the nullish case).
  const resolved = resolveInstance(ctx, typeclass, ctx.typeChecker.getNonNullableType(fieldType));
  if (resolved && resolved.kind === "resolved") {
    const ref = buildInstanceReference(ctx, resolved);
    if (ts.isIdentifier(ref)) return ref.text;
    return resolved.localName ?? resolved.exportName;
  }
  return undefined;
}

// ============================================================================
// @typeclass - Attribute Macro
// ============================================================================
// Transforms an interface into a typeclass definition.
//
// Input:
//   @typeclass
//   interface Show<A> {
//     show(a: A): string;
//   }
//
// Output:
//   interface Show<A> {
//     show(a: A): string;
//   }
//   namespace Show {
//     export function summon<A>(instances: Record<string, any>): Show<A> { ... }
//   }
//   // + registers typeclass metadata for derivation
// ============================================================================

/**
 * Extract a {@link TypeclassInfo} from a `@typeclass` interface declaration.
 *
 * Pure (no macro context): shared by the `@typeclass` attribute macro and the
 * per-program op-index (`typeclass-index.ts`), which re-derives definitions directly
 * from the interface AST rather than a process-global registry (PEP-052 Phase C).
 * Returns `undefined` when the interface has no type parameter.
 */
export function buildTypeclassInfoFromInterface(
  iface: ts.InterfaceDeclaration
): TypeclassInfo | undefined {
  const typeParams = iface.typeParameters;
  if (!typeParams || typeParams.length === 0) return undefined;
  const typeParam = typeParams[0].name.text;
  const typeParamNames = typeParams.map((p) => p.name.text);

  // Extract methods from the interface (handles both MethodSignature and PropertySignature).
  const methods: TypeclassMethod[] = [];
  const memberTexts: string[] = [];
  const memberEntries: Array<{ name: string; node: ts.TypeElement }> = [];

  for (const member of iface.members) {
    // Capture raw source text of each member for HKT expansion.
    const sourceFile = member.getSourceFile();
    if (sourceFile) {
      const text = member.getText(sourceFile);
      memberTexts.push(text);
      if (member.name && ts.isIdentifier(member.name)) {
        // Keep the AST node — heritage flattening substitutes type params via
        // a scoped visitor and prints once (no string surgery on code text).
        memberEntries.push({ name: member.name.text, node: member });
      }
    }

    if (ts.isMethodSignature(member) && member.name) {
      const methodName = ts.isIdentifier(member.name) ? member.name.text : member.name.getText();

      const params: Array<{ name: string; typeString: string }> = [];
      let isSelfMethod = false;

      for (let i = 0; i < member.parameters.length; i++) {
        const param = member.parameters[i];
        const paramName = ts.isIdentifier(param.name) ? param.name.text : param.name.getText();
        const paramType = param.type ? param.type.getText() : "unknown";

        // Check if this parameter uses the typeclass's type param.
        if (i === 0 && paramType === typeParam) {
          isSelfMethod = true;
        }

        params.push({ name: paramName, typeString: paramType });
      }

      const operatorSymbols = extractOpsFromJSDoc(member);
      const returnType = member.type ? member.type.getText() : "void";

      methods.push({
        name: methodName,
        params,
        returnType,
        isSelfMethod,
        ...(operatorSymbols.length > 0
          ? { operatorSymbol: operatorSymbols[0], operatorSymbols }
          : {}),
      });
    } else if (ts.isPropertySignature(member) && member.name) {
      const methodName = ts.isIdentifier(member.name) ? member.name.text : member.name.getText();
      methods.push({
        name: methodName,
        params: [],
        returnType: member.type ? member.type.getText() : "unknown",
        isSelfMethod: false,
      });
    }
  }

  // Full interface body text for HKT expansion.
  const fullSignatureText = memberTexts.length > 0 ? `{ ${memberTexts.join("; ")} }` : undefined;

  // Syntax map from @op JSDoc tags on methods.
  const syntax = new Map<string, string>();
  for (const method of methods) {
    const ops = method.operatorSymbols ?? (method.operatorSymbol ? [method.operatorSymbol] : []);
    for (const op of ops) {
      syntax.set(op, method.name);
    }
  }

  const isExported = iface.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;

  // Heritage clauses (`extends Parent<F>`): recorded by name so the op-index can
  // flatten inherited members and propagate HKT-ness (declaration-derived, PEP-052).
  const heritage: Array<{ name: string; typeArgs: string[]; expression?: ts.Expression }> = [];
  for (const clause of iface.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
    for (const t of clause.types) {
      if (!ts.isIdentifier(t.expression)) continue;
      heritage.push({
        name: t.expression.text,
        typeArgs: (t.typeArguments ?? []).map((a) => a.getText()),
        // The parent is resolved by declaration through this node (PEP-060 item 13).
        expression: t.expression,
      });
    }
  }

  // HKT detection: the typeclass is higher-kinded iff a member signature applies
  // the interface's own type parameter as a type constructor — `Kind<F, ...>`.
  const kindPattern = new RegExp(`\\bKind\\s*<\\s*${escapeRegExp(typeParam)}\\s*[,>]`);
  const usesKind = memberTexts.some((t) => kindPattern.test(t));

  return {
    name: iface.name.text,
    typeParam,
    methods,
    canDeriveProduct: true,
    canDeriveSum: true,
    fullSignatureText,
    syntax: syntax.size > 0 ? syntax : undefined,
    isExported,
    typeParams: typeParamNames,
    memberEntries,
    heritage: heritage.length > 0 ? heritage : undefined,
    usesKind,
  };
}

/** Escape a string for literal use inside a RegExp. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const typeclassAttribute = defineAttributeMacro({
  name: "typeclass",
  module: "@typesugar/typeclass",
  optOutFeature: "typeclasses",
  description: "Define a typeclass from an interface, enabling derivation and extension methods",
  validTargets: ["interface"],
  form: "tag",

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    _args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    if (!ts.isInterfaceDeclaration(target)) {
      ctx.reportError(target, "@typeclass can only be applied to interfaces");
      return target;
    }

    const tcInfo = buildTypeclassInfoFromInterface(target);
    if (!tcInfo) {
      ctx.reportError(
        target,
        "@typeclass interface must have at least one type parameter (e.g., interface Show<A>)"
      );
      return target;
    }

    const tcName = tcInfo.name;
    const isExported = tcInfo.isExported ?? false;
    // No registry write (PEP-052): the op-index re-derives this definition from the
    // interface AST per program. We only mark the typeclass as in-scope for this file.
    // By declaration when the interface is real source (PEP-060 item 13).
    globalResolutionScope.registerDefinedTypeclass(ctx.sourceFile.fileName, {
      name: tcName,
      symbol: isSyntheticNode(target)
        ? undefined
        : ctx.typeChecker.getSymbolAtLocation(target.name),
    });

    const statements: ts.Statement[] = [];

    // Only generate runtime registry infrastructure for exported typeclasses.
    // Internal typeclasses use compile-time resolution only (zero-cost).
    if (isExported) {
      statements.push(...generateCompanionConst(ctx, target, tcInfo, isExported));
    }

    return [target, ...statements];
  },
});

/**
 * Generate a companion const for a typeclass.
 *
 * Uses TypeScript declaration merging: interface + const with the same name.
 * The interface is the type, the const is the value (companion object).
 *
 * The companion carries the primitive instances declared in the same file
 * (`export const eqNumber: Eq<number> = ...` gives `Eq.number`), as getters,
 * so they are read when used, after the module has initialized them. Which
 * declarations are this typeclass's instances is decided by identity: the
 * annotation's type name must resolve through the checker to THIS interface,
 * and the type argument must be a primitive keyword or the lib's `Date`.
 * There is no runtime table keyed by the typeclass's name (the former
 * `globalThis.__typesugar_companions`), so two modules that each declare a
 * typeclass `Eq` never share or overwrite each other's companion.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): a scan of
 * this file's statements as written. Safe here: the instances it looks for
 * are hand-written declarations, present before the pass starts, never
 * synthesized by it.
 *
 * Scala 3 equivalent:
 *   object Show {
 *     def summon[A](using tc: Show[A]): Show[A] = tc
 *     def derived[A](using Mirror.ProductOf[A]): Show[A] = ...
 *   }
 */
function generateCompanionConst(
  ctx: MacroContext,
  target: ts.InterfaceDeclaration,
  tc: TypeclassInfo,
  isExported: boolean
): ts.Statement[] {
  const f = ctx.factory;
  const { name } = tc;
  const members = sameFilePrimitiveInstances(ctx, target).map(({ key, local, type }) =>
    // get number(): Eq<number> { return eqNumber; }
    // The instance's own annotation: `isolatedDeclarations` needs one.
    f.createGetAccessorDeclaration(
      undefined,
      f.createIdentifier(key),
      [],
      cloneWithoutPositions(type),
      f.createBlock([f.createReturnStatement(f.createIdentifier(local))], false)
    )
  );
  // export const Name = { get number() { return eqNumber; }, ... };
  const companion = f.createVariableStatement(
    isExported ? [f.createModifier(ts.SyntaxKind.ExportKeyword)] : undefined,
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          name,
          undefined,
          undefined,
          f.createObjectLiteralExpression(members, members.length > 0)
        ),
      ],
      ts.NodeFlags.Const
    )
  );
  return [companion];
}

/**
 * A copy of an instance's annotation for its companion, in the namespace
 * merged with `host`. Undefined (the type is inferred, as TypeScript would
 * without it) when a copy could mean something else there: a union, which the
 * initializer narrows, a type that an export of that namespace shadows, or
 * `typeof x`, where `x` could be such an export or the companion itself.
 */
function companionAnnotation(
  ctx: MacroContext,
  type: ts.TypeNode,
  host: ts.DeclarationStatement
): ts.TypeNode | undefined {
  if (!host.name || isSyntheticNode(host.name)) return undefined;
  try {
    const checker = ctx.typeChecker;
    // An annotation the HKT expansion wrote is an object type, never a union.
    if (!isSyntheticNode(type) && checker.getTypeFromTypeNode(type).isUnion()) return undefined;
    const inside = checker.getSymbolAtLocation(host.name)?.exports;
    const typeLike = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
    const shadowed = (n: ts.Node): boolean => {
      if (ts.isTypeQueryNode(n)) return true;
      if (ts.isIdentifier(n)) return ((inside?.get(n.escapedText)?.flags ?? 0) & typeLike) !== 0;
      return ts.forEachChild(n, (c) => shadowed(c) || undefined) === true;
    };
    return shadowed(type) ? undefined : cloneWithoutPositions(type);
  } catch (e) {
    ctx.reportWarning(
      host,
      `couldn't check an instance's annotation with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); its companion's type is inferred.`
    );
    return undefined;
  }
}

/** Primitive type-argument keywords a typeclass companion carries instances for. */
const COMPANION_KEYWORDS: ReadonlyMap<ts.SyntaxKind, string> = new Map([
  [ts.SyntaxKind.NumberKeyword, "number"],
  [ts.SyntaxKind.StringKeyword, "string"],
  [ts.SyntaxKind.BooleanKeyword, "boolean"],
  [ts.SyntaxKind.BigIntKeyword, "bigint"],
  [ts.SyntaxKind.SymbolKeyword, "symbol"],
]);

/**
 * The exported top-level `const x: TC<prim> = ...` declarations in `target`'s
 * file that are instances of `target` (by symbol identity), keyed by the
 * primitive's name. The key is checked against the RESOLVED type argument, so
 * an alias like `type EqList<A> = Eq<A[]>` doesn't put an `Eq<number[]>` on
 * `Eq.number`. A module-private const is never published on the companion. If
 * two exported instances claim one primitive, the first wins and the rest get
 * a warning.
 */
function sameFilePrimitiveInstances(
  ctx: MacroContext,
  target: ts.InterfaceDeclaration
): Array<{ key: string; local: string; type: ts.TypeNode }> {
  // The checker can't answer for a node outside the Program (CLAUDE.md).
  if (isSyntheticNode(target) || isSyntheticNode(target.name)) return [];
  const checker = ctx.typeChecker;
  let own: ts.Symbol | undefined;
  try {
    own = checker.getSymbolAtLocation(target.name);
  } catch (e) {
    ctx.reportWarning(
      target,
      `@typeclass ${target.name.text}: couldn't resolve the interface with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); its companion carries no instances.`
    );
    return [];
  }
  if (!own) return [];
  const out: Array<{ key: string; local: string; type: ts.TypeNode }> = [];
  const seen = new Map<string, string>();
  // Only exported instances reach the companion: by the module's exports
  // (identity), so `export const`, `export { x }` and `export { x as y }` count
  // and a private helper of the same type doesn't.
  const exported = new Set<ts.Declaration>();
  try {
    const moduleSym = checker.getSymbolAtLocation(ctx.sourceFile);
    for (const exp of moduleSym ? checker.getExportsOfModule(moduleSym) : []) {
      const sym = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
      for (const d of sym.declarations ?? []) exported.add(d);
    }
  } catch (e) {
    ctx.reportWarning(
      target,
      `@typeclass ${target.name.text}: couldn't read the module's exports with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); its companion carries no instances.`
    );
    return [];
  }
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    if (!(stmt.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const decl of stmt.declarationList.declarations) {
      const ann = decl.type;
      if (!ts.isIdentifier(decl.name) || !ann || !ts.isTypeReferenceNode(ann)) continue;
      if (ann.typeArguments?.length !== 1 || isSyntheticNode(ann)) continue;
      if (!exported.has(decl)) continue;
      // Cheap syntactic pre-filter; identity decides below.
      const arg = ann.typeArguments[0];
      let key = COMPANION_KEYWORDS.get(arg.kind);
      try {
        if (key === undefined && ts.isTypeReferenceNode(arg) && !arg.typeArguments) {
          key = libTypeName(ctx.program, checker, arg.typeName);
        }
        if (key === undefined) continue;
        if (followTypeclassSymbol(checker, checker.getSymbolAtLocation(ann.typeName)) !== own) {
          continue;
        }
        // The written argument must be the resolved one: through an alias that
        // wraps it (`EqList<number>` = `Eq<number[]>`) it isn't.
        const resolved = checker.getTypeFromTypeNode(ann);
        const resolvedArgs =
          resolved.flags & ts.TypeFlags.Object &&
          (resolved as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
            ? checker.getTypeArguments(resolved as ts.TypeReference)
            : [];
        if (resolvedArgs.length !== 1 || resolvedArgs[0] !== checker.getTypeFromTypeNode(arg)) {
          continue;
        }
      } catch (e) {
        ctx.reportWarning(
          decl,
          `@typeclass ${target.name.text}: couldn't resolve '${decl.name.text}'s type with the ` +
            `type checker (${e instanceof Error ? e.message : String(e)}); it is not on the companion.`
        );
        continue;
      }
      const first = seen.get(key);
      if (first !== undefined) {
        ctx.reportWarning(
          decl,
          `@typeclass ${target.name.text}: '${decl.name.text}' and '${first}' are both exported ` +
            `instances for '${key}'; the companion's '${key}' is '${first}'.`
        );
        continue;
      }
      seen.set(key, decl.name.text);
      out.push({ key, local: decl.name.text, type: ann });
    }
  }
  return out;
}

/** `Date` when `name` resolves to the lib's `Date` (declared in a default lib file). */
function libTypeName(
  program: ts.Program,
  checker: ts.TypeChecker,
  name: ts.EntityName
): string | undefined {
  if (!ts.isIdentifier(name) || name.text !== "Date") return undefined;
  let sym = checker.getSymbolAtLocation(name);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  // The lib's `Date`: declared in a default library (or a file marked
  // no-default-lib, when the host loaded the lib itself). A `declare global`
  // augmentation (std's extension methods) merges into the same symbol.
  const files = (sym?.declarations ?? []).map((d) => d.getSourceFile());
  return files.some((sf) => program.isSourceFileDefaultLibrary(sf) || sf.hasNoDefaultLib)
    ? "Date"
    : undefined;
}

/**
 * Per-file record of `Type.TC` companions already emitted by `@impl`, so a
 * second `@impl TC<Type>` in the same file is reported instead of silently
 * replacing the first at runtime. Keyed by the MacroContext — one per file per
 * transform pass — so it is live same-pass state (written and read in visit
 * order within one pass) and a re-transform of the same file starts clean.
 */
const implCompanionsEmitted = new WeakMap<MacroContext, Map<string, EmittedCompanion>>();

interface EmittedCompanion {
  readonly varName: string;
  /** The instance's typeclass; none on macro output, which has no positions to resolve at. */
  readonly tc: TypeclassRef | undefined;
}

function getOrCreateCompanionSet(ctx: MacroContext): Map<string, EmittedCompanion> {
  let m = implCompanionsEmitted.get(ctx);
  if (!m) {
    m = new Map();
    implCompanionsEmitted.set(ctx, m);
  }
  return m;
}

/** Does a type-argument list have more than one argument (`A, B<C, D>`)? */
function hasTopLevelComma(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === "<" || ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) return true;
  }
  return false;
}

/**
 * Decide whether `@impl TC<typeName>` may emit a `namespace typeName { export
 * const TC = ... }` companion. Only a plain identifier naming an interface,
 * type alias or class declared at the top level of THIS file qualifies:
 * anything else either doesn't parse as a namespace name (`Pair<number,
 * string>`, `number[]`, `string | null`) or would create a NEW runtime value
 * that shadows an imported or global binding (`import { Point }` →
 * `var Point = {}` → `new Point()` is no longer a constructor). Otherwise
 * there is no companion, and no warning either.
 *
 * Not a plain name, or not declared here: it is how every instance for a type
 * you don't own is written (`@impl Eq<Set<string>>`, a library's
 * `@impl FlatMap<Effect>`, `@impl Functor<Array>`),
 * nothing at the `@impl` can give the type a companion, and a `Type.TC`
 * written anywhere is TypeScript's own error where it is written. Warning
 * there fired on every library instance (effect, fusion) in every build that
 * transformed them.
 *
 * An enum (any kind) never gets one either. Its runtime object is the user's
 * data: a merged `namespace Op { export const Eq = eqOp }` overwrites the
 * member `Op.Eq`, and a string enum's `Object.values(Status)` lists the
 * instance (review 5, item 2). The companion is not needed for resolution --
 * the `@impl` const is found by its declared type (`resolveInstance`'s
 * enum-first lookup in instance-resolver.ts) -- so leaving it out costs only
 * the `Op.Eq` spelling, and a use of that is TypeScript's own "no property"
 * error.
 */
function findCompanionHost(
  sourceFile: ts.SourceFile,
  typeName: string
): ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.ClassDeclaration | undefined {
  for (const stmt of sourceFile.statements) {
    if (ts.isEnumDeclaration(stmt) && stmt.name.text === typeName) {
      return undefined;
    }
    if (
      (ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isClassDeclaration(stmt)) &&
      stmt.name?.text === typeName
    ) {
      return stmt;
    }
  }
  return undefined;
}

// ============================================================================
// @impl - Attribute Macro
// ============================================================================
// Registers a typeclass instance for a specific type.
//
//    /** @impl Show<number> */
//    const showNumber: Show<number> = { show: (a) => String(a) };
//
//    /** @impl Monad<Option> */
//    const optionMonad = { pure: ..., flatMap: ... };
//
// For HKT typeclasses (Functor, Monad, etc.), the macro automatically
// generates the concrete expanded type annotation to avoid TypeScript's
// "Type instantiation is excessively deep" error.
//
// HKT (Higher-Kinded Types) is a feature of the typeclass system that
// enables typeclasses parameterized by type constructors (F[_]) rather
// than simple types. Examples: Functor<F>, Monad<F>, Traverse<F>.
// ============================================================================

/**
 * Parse a typeclass instantiation string like "Numeric<Expression<number>>"
 * into its components: typeclassName and forType.
 *
 * Handles nested generics by matching the outermost angle brackets.
 */
function parseTypeclassInstantiation(
  text: string
): { typeclassName: string; forType: string } | null {
  const parsed = parseTypeInstantiation(text);
  if (!parsed || !parsed.args) return null;
  return { typeclassName: parsed.base, forType: parsed.args };
}

/**
 * What a bare `@impl` tag stands for, read from the annotation of its constant:
 * `Eq<Item>`, `Conv<A, B>`, or an alias that says one, `ItemEq`, or an
 * `import("…").Eq<Item>` (both with the typeclass itself, which has no name there).
 */
function implArgsFromAnnotation(
  ctx: MacroContext,
  target: ts.Declaration
): { tcName: string; typeName: string; typeclass?: TypeclassRef } | undefined {
  const decl = ts.isVariableStatement(target)
    ? target.declarationList.declarations[0]
    : ts.isVariableDeclaration(target)
      ? target
      : undefined;
  const type = decl?.type;
  const applied = type && appliedName(type);
  if (!applied) return undefined;
  const { typeName, typeArguments } = applied;
  if (typeArguments.length > 0 && ts.isTypeReferenceNode(type)) {
    const text = typeArguments.map((t) => getNodeText(t)).join(", ");
    return { tcName: getNodeText(typeName), typeName: text };
  }
  if (isSyntheticNode(type)) return undefined;
  const { typeChecker: checker } = ctx;
  const stands = checker.getTypeFromTypeNode(type);
  const start = checker.getSymbolAtLocation(typeName);
  const symbol = followTypeclassSymbol(checker, start);
  if (!symbol) return undefined;
  const typeclass = { name: symbol.name, symbol };
  const args = typeclassArguments(checker, stands, typeclass);
  if (args.length === 0) return undefined;
  const text = args.map((t) => checker.typeToString(t, type)).join(", ");
  return { tcName: typeclass.name, typeName: text, typeclass };
}

/** Is the text after `@impl` a type, and not a note? It is only parsed to tell. */
function isTypeText(text: string): boolean {
  const { statements } = ts.createSourceFile("tag.ts", `type X = ${text};`, ts.ScriptTarget.Latest);
  return statements.length === 1 && ts.isTypeAliasDeclaration(statements[0]);
}

const onOneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** `text` without the spaces and comments between its tokens. Those inside a string literal stay. */
function tokensOf(text: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, undefined, text);
  const tokens: string[] = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) tokens.push(scanner.getTokenText());
  return tokens.join("\n");
}

/**
 * Report a tag that names another instance than the type beside it: the
 * constant's annotation, or the type of its value if it has none (TS9012).
 */
function tagDisagrees(
  ctx: MacroContext,
  tag: string,
  typeclass: TypeclassRef,
  decl: ts.VariableDeclaration
): boolean {
  // The tag and the type beside it are read at one place, so one text is one
  // type, also where the checker has another for it than was written.
  const written = decl.type ?? derivedCallOf(decl)?.typeArguments?.[0];
  if (written && tokensOf(getNodeText(written)) === tokensOf(tag)) return false;
  let type: ts.Type;
  try {
    type = ctx.typeChecker.getTypeAtLocation(decl);
    if (tagAgreement(ctx.program, tag, typeclass, type, decl) !== "differs") return false;
  } catch (error) {
    ctx.reportWarning(
      decl,
      `couldn't compare @impl ${tag} with the type beside it ` +
        `(${error instanceof Error ? error.message : String(error)}); the tag is not checked.`
    );
    return false;
  }
  // As it is written, where it is.
  const typeText = written
    ? onOneLine(getNodeText(written))
    : ctx.typeChecker.typeToString(type, decl, ts.TypeFormatFlags.NoTruncation);
  const name = getNodeText(decl.name);
  ctx
    .diagnostic(TS9012)
    .at(implTagOf(decl) ?? decl)
    .withArgs({ reason: `it says ${tag}, but the type of ${name} is ${typeText}` })
    .help(
      decl.type
        ? "Write /** @impl */, which reads the type beside it, or correct the type"
        : `Write /** @impl ${typeText} */`
    )
    .emit();
  return true;
}

/** Report a tag on a function that can't be a generic instance (TS9012). */
function reportUnusableFunction(ctx: MacroContext, decl: ts.FunctionDeclaration): void {
  if (isSyntheticNode(decl)) return;
  const { typeChecker, program } = ctx;
  const comment = ts.getTextOfJSDocComment(implTagOf(decl)?.comment)?.trim();
  const long = comment ? parseTypeclassInstantiation(comment) : null;
  const named = long ? implTypeclassAt(ctx, long.typeclassName, decl) : undefined;
  if (long && !named) return;
  try {
    const read = readGenericInstance(
      typeChecker,
      decl,
      (tc) => isTypeclassDeclared(program, tc),
      named
    );
    const made = decl.type && typeChecker.getTypeFromTypeNode(decl.type);
    const fault =
      read && "fault" in read
        ? read.fault
        : named && made && tagAgreement(program, comment!, named, made, decl) === "differs"
          ? `it says ${comment}, but the function returns ${onOneLine(getNodeText(decl.type!))}`
          : undefined;
    if (!fault) return;
    ctx
      .diagnostic(TS9012)
      .at(implTagOf(decl) ?? decl)
      .withArgs({ reason: fault })
      .help("Correct the function, or leave out the tag: it can still be called by hand")
      .emit();
  } catch (error) {
    ctx.reportWarning(
      decl,
      `couldn't check the @impl tag of this function ` +
        `(${error instanceof Error ? error.message : String(error)}); the tag is not checked.`
    );
  }
}

/**
 * Attribute macro to register a typeclass instance.
 *
 * On a const:
 * ```typescript
 * /** @impl Eq<Point> *\/
 * export const pointEq: Eq<Point> = { ... };
 * ```
 */
export const implAttribute = defineAttributeMacro({
  name: "impl",
  module: "@typesugar/typeclass",
  optOutFeature: "typeclasses",
  description: "Register a typeclass instance for a specific type",
  validTargets: ["property", "function"],
  form: "tag",

  expand(
    ctx: MacroContext,
    _decorator: ts.Decorator,
    target: ts.Declaration,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[] {
    const factory = ctx.factory;

    if (ts.isClassDeclaration(target)) {
      ctx.reportError(
        target,
        "@impl goes on a const that holds the instance, not on a class. Write " +
          `/** @impl Typeclass<Type> */ on a const whose value is \`new ${target.name?.text ?? "Instance"}()\``
      );
      return target;
    }

    if (ts.isFunctionDeclaration(target)) {
      reportUnusableFunction(ctx, target);
      return target;
    }

    // Parse the arguments to extract typeclass name and type name
    let tcName: string | undefined;
    let typeName: string | undefined;
    let isHKTInstance = false;
    /** The typeclass, when the annotation says it by another name. */
    let read: TypeclassRef | undefined;

    const firstArg = args[0];
    const text = firstArg && ts.isStringLiteral(firstArg) ? firstArg.text : undefined;
    // "Typeclass<Type>"
    const parsed = text === undefined ? null : parseTypeclassInstantiation(text);

    if (parsed) {
      tcName = parsed.typeclassName;
      typeName = parsed.forType;
      isHKTInstance = isHktImpl(ctx, tcName, target);
    } else if (text !== undefined && isTypeText(text)) {
      ctx
        .diagnostic(TS9012)
        .at(implTagOf(target) ?? target)
        .withArgs({ reason: `it says ${text}, and not a typeclass applied to a type` })
        .help(
          "Write /** @impl */, which reads the type beside it, or name both, as in " +
            "/** @impl Eq<Money> */"
        )
        .emit();
      return target;
    } else if (args.length === 0 || text !== undefined) {
      // Bare `/** @impl */`, perhaps with a note after it: the typeclass and
      // type come from the const's `: TC<T>` annotation, as the instance
      // scanner already reads it (audit/FABLE-AUDIT-2026-11.md F19).
      const fromAnnotation = implArgsFromAnnotation(ctx, target);
      if (!fromAnnotation) {
        ctx
          .diagnostic(TS9012)
          .at(implTagOf(target) ?? target)
          .withArgs({ reason: "it names no instance, and has no type beside it to read" })
          .help(
            "Write the type beside it, as in `const eqMoney: Eq<Money> = ...`, or name the instance " +
              "in the tag: /** @impl Eq<Money> */"
          )
          .emit();
        return target;
      }
      tcName = fromAnnotation.tcName;
      typeName = fromAnnotation.typeName;
      read = fromAnnotation.typeclass;
      isHKTInstance = isHktImpl(ctx, tcName, target, read);
    } else if (ts.isIdentifier(firstArg)) {
      // @impl(Typeclass, Type) format
      if (args.length < 2) {
        ctx.reportError(
          firstArg,
          "@impl needs the typeclass and the type: write /** @impl Typeclass<Type> */"
        );
        return target;
      }

      tcName = firstArg.text;

      const secondArg = args[1];
      if (ts.isIdentifier(secondArg)) {
        typeName = secondArg.text;
      } else if (ts.isStringLiteral(secondArg)) {
        typeName = secondArg.text;
      } else {
        ctx.reportError(secondArg, "Second argument must be an identifier or string");
        return target;
      }

      isHKTInstance = isHktImpl(ctx, tcName, target);
    } else {
      ctx.reportError(firstArg, "@impl argument must be a string or identifier");
      return target;
    }

    // Get variable name from the declaration
    let varName: string | undefined;
    let decl: ts.VariableDeclaration | undefined;

    if (ts.isVariableStatement(target)) {
      decl = target.declarationList.declarations[0];
      if (decl && ts.isIdentifier(decl.name)) {
        varName = decl.name.text;
      }
    } else if (ts.isVariableDeclaration(target)) {
      decl = target;
      if (ts.isIdentifier(target.name)) {
        varName = target.name.text;
      }
    }

    // If typeclass wasn't in args, try to get from type annotation
    if (!tcName && decl?.type && ts.isTypeReferenceNode(decl.type)) {
      tcName = decl.type.typeName.getText();
    }

    if (!tcName || !typeName || !varName) {
      ctx.reportError(
        target,
        "@impl: could not determine typeclass and type. Write /** @impl Typeclass<Type> */"
      );
      return target;
    }

    // The typeclass the tag names, by declaration (PEP-060 item 13). A name
    // that is no type here makes no instance (warned by implTypeclassAt), so
    // no companion either. The companion takes the tag's last name segment, as
    // `@derive` does: `@impl import("./tc.js").Range<Span>` gives
    // `Span.Range`, and `AddB` imported as `Add as AddB` gives `V.AddB`, beside
    // another module's `V.Add`. A synthetic target (macro output) can't be
    // asked of the checker.
    const companionName = tcName.slice(tcName.lastIndexOf(".") + 1);
    let tcRef: TypeclassRef | undefined;
    if (isSyntheticNode(target)) {
      tcName = companionName;
    } else {
      tcRef = read ?? implTypeclassAt(ctx, tcName, target);
      if (!tcRef) return target;
      if (parsed && decl && tagDisagrees(ctx, `${tcName}<${typeName}>`, tcRef, decl)) {
        return target;
      }
      tcName = tcRef.name;
    }

    // For HKT typeclasses, try implicit resolution then generate expanded type
    let updatedTarget: ts.Node = target;
    let annotation = decl?.type;
    if (isHKTInstance && decl) {
      // Tier 1 implicit resolution: if typeName isn't a known type function,
      // try to resolve it via TypeChecker and auto-register
      const { base: resolvedBase, fixedArgs } = parseTypeConstructor(typeName);
      const expansions = hktExpansionsFor(ctx.program);
      const registered = expansions.has(typeName) || expansions.has(resolvedBase);
      // False when the instance's type argument is valid but has no
      // single-hole expansion: then no expanded type is emitted at all.
      // Decided on every instance (resolution is memoized per program), not
      // only the first that registers the name: `EitherF` after
      // `EitherF<string>` registered `EitherF` → `Either` must not expand to
      // `Either<A>`.
      let expandable = true;
      let resolution = resolveTypeConstructorViaTypeChecker(ctx, typeName);
      // A generic type-level function (`EitherF<E>`) is not the data type to
      // expand into: `EitherF<A>` is not `Either<?, A>` (turf case study,
      // round 2). It is a valid HKT argument; handle it as a `*F` name below.
      const isTypeFunction = resolution?.isTypeFunction === true;
      if (isTypeFunction) resolution = undefined;
      if (resolution) {
        // Auto-register the base type as an HKT expansion
        if (!registered) {
          registerHKTExpansion(ctx.program, resolution.baseType, resolution.baseType);
        }
        // `Either` with nothing fixed has two holes: `Either<A>` would be wrong.
        if (resolution.arity - resolution.fixedArgs.length !== 1) expandable = false;
      } else if (resolvedBase.length > 1 && resolvedBase.endsWith("F")) {
        // `*F` convention (replaces the old hardcoded seed table): `OptionF`
        // names the TypeFunction encoding of `Option`. The encoding interface
        // itself is not generic, so resolve the stripped base name instead and
        // register the `*F` spelling as an expansion to it.
        const strippedBase = resolvedBase.slice(0, -1);
        resolution = resolveTypeConstructorViaTypeChecker(ctx, strippedBase);
        if (resolution && resolution.arity - fixedArgs.length === 1) {
          if (!registered) registerHKTExpansion(ctx.program, resolvedBase, resolution.baseType);
        } else if (resolution) {
          // `EitherF` (no `E` fixed) for `Either<E, A>`: no single hole to
          // substitute, so `Either<A>` would be wrong. Leave the type alone.
          expandable = false;
        }
      }
      if (!resolution && isTypeFunction) expandable = false;
      else if (!resolution && !registered) {
        ctx.diagnostic(TS9305).at(target).withArgs({ type: typeName }).emit();
      }

      const expandedType =
        expandable && tcRef ? generateHKTExpandedType(ctx, tcRef, typeName) : undefined;
      if (expandedType) {
        // An unannotated instance keeps the type of its own initializer and
        // `satisfies` the expanded type instead of being annotated with it
        // (turf case study, round 2): as an annotation it dropped every member
        // the typeclass doesn't declare (`_tag`, `orElse` on fp's
        // `flatMapOption`) from the instance's type and .d.ts, and the
        // expansion's check reported them as excess properties. `satisfies`
        // still contextually types unannotated method parameters (and `this`
        // in an object-literal method) and checks the instance's members; the
        // target is the expanded type intersected with an index signature, so
        // an extra member is allowed but a missing or misspelled one is an
        // error at the instance, as it was with the annotation (review 8: an
        // all-optional target reported `mapp` for `map` nowhere, and made
        // `this.map(...)` "possibly undefined"). Erased, like the annotation:
        // zero-cost. A user's own annotation is replaced as before.
        const newDecl =
          !decl.type && decl.initializer
            ? factory.updateVariableDeclaration(
                decl,
                decl.name,
                decl.exclamationToken,
                undefined,
                factory.createSatisfiesExpression(
                  parenthesizeForSatisfies(factory, decl.initializer),
                  asOpenSatisfiesTarget(factory, expandedType)
                )
              )
            : factory.updateVariableDeclaration(
                decl,
                decl.name,
                decl.exclamationToken,
                expandedType,
                decl.initializer
              );

        annotation = newDecl.type;

        if (ts.isVariableStatement(target)) {
          const newDeclList = factory.updateVariableDeclarationList(target.declarationList, [
            newDecl,
          ]);
          updatedTarget = factory.updateVariableStatement(target, target.modifiers, newDeclList);
        } else {
          updatedTarget = newDecl;
        }
      }
    }

    // Bridge to specialization registry: extract methods from the object literal
    // and register them for zero-cost specialization
    // Read from the declaration as written: the expansion may have wrapped
    // the initializer in `satisfies` (above).
    const objLiteral =
      decl?.initializer && ts.isObjectLiteralExpression(decl.initializer)
        ? decl.initializer
        : undefined;

    // Not of an instance that may change later (a `let`, a method replaced).
    if (objLiteral && decl && (isSyntheticNode(decl) || !objectCanChange(ctx, decl))) {
      const methods = inlineableMethods(
        ctx,
        extractMethodsFromObjectLiteral(objLiteral, ctx.hygiene),
        objLiteral
      );
      // Also when there are none: they take the place of what a call before the
      // declaration read, which includes methods the literal only names
      // (`{ show: format }`).
      registerInstanceMethodsFromAST(ctx.program, decl, typeName, methods);
    }

    const statements: ts.Node[] = [updatedTarget];

    // Emit companion property assignment for non-primitive types.
    // Primitives are on the typeclass companion (generateCompanionConst).
    const primitives = [
      "number",
      "string",
      "boolean",
      "bigint",
      "Date",
      "symbol",
      "undefined",
      "null",
      "void",
      "never",
      "unknown",
      "any",
      "object",
    ];
    // A multi-parameter typeclass (`@impl Destructure<typeof Some, Option<A>, A>`)
    // has no single type to hang a companion on; the instance is found by its
    // own resolver (std match-extractors.ts), so there is nothing to warn about.
    // Nor is there one for an instance in a function: a namespace isn't allowed
    // there (TS1235), and it would hide the type's own value (`new Point()`).
    const isLocal =
      ts.isVariableDeclaration(target) &&
      ts.isVariableStatement(target.parent?.parent ?? target) &&
      isInFunctionOrBlock(target.parent.parent);
    if (!primitives.includes(typeName) && !hasTopLevelComma(typeName) && !isLocal) {
      const host = findCompanionHost(ctx.sourceFile, typeName);
      const emitted = getOrCreateCompanionSet(ctx);
      const key = `${typeName}.${companionName}`;
      const earlier = emitted.get(key);
      const hostAfterImpl =
        host !== undefined &&
        ts.isClassDeclaration(host) &&
        !isSyntheticNode(target) &&
        host.pos > target.pos;
      if (host === undefined) {
        // `Set<string>`, a type not declared in this file, or an enum: no
        // companion, and nothing to warn about (see findCompanionHost).
      } else if (hostAfterImpl) {
        ctx.reportWarning(
          target,
          `@impl ${tcName}<${typeName}>: no '${key}' companion generated — class '${typeName}' is ` +
            `declared after this instance (a namespace cannot precede the class it merges with). ` +
            `The instance '${varName}' is still resolvable by summon/implicits/operators; ` +
            `reference it directly instead of '${key}'.`
        );
      } else if (earlier) {
        ctx.reportWarning(
          target,
          `@impl ${tcName}<${typeName}>: '${key}' is already provided by '${earlier.varName}' ` +
            `in this file; no second companion generated for '${varName}'. ` +
            (earlier.tc && tcRef && !sameTypeclassRef(earlier.tc, tcRef)
              ? `They are instances of different typeclasses both written '${companionName}': ` +
                `import one under another name to give it its own companion.`
              : `Two instances of ${tcName}<${typeName}> in one scope are ambiguous.`)
        );
      } else {
        emitted.set(key, { varName, tc: tcRef });
        // namespace Type { export const TC: TC<Type> = varName; }
        // The companion's type is the instance's own: its annotation where it
        // has one (`isolatedDeclarations` needs it), else inferred. Never
        // `TC<Type>` built from the tag: `TC` is often not a type in scope
        // here (the typeclass is only named in the JSDoc tag) and an HKT
        // instance's `Type` is a bare type constructor (`FlatMap<Box>`: "Box
        // requires 1 type argument"). Docs review r3 #1.
        const hostExported =
          (host as ts.InterfaceDeclaration).modifiers?.some(
            (m) => m.kind === ts.SyntaxKind.ExportKeyword
          ) ?? false;
        const member = factory.createVariableStatement(
          [factory.createModifier(ts.SyntaxKind.ExportKeyword)],
          factory.createVariableDeclarationList(
            [
              factory.createVariableDeclaration(
                companionName,
                undefined,
                annotation && companionAnnotation(ctx, annotation, host as ts.DeclarationStatement),
                factory.createIdentifier(varName)
              ),
            ],
            ts.NodeFlags.Const
          )
        );
        statements.push(
          factory.createModuleDeclaration(
            hostExported ? [factory.createModifier(ts.SyntaxKind.ExportKeyword)] : undefined,
            factory.createIdentifier(typeName),
            factory.createModuleBlock([member]),
            ts.NodeFlags.Namespace
          )
        );
      }
    }

    return statements;
  },
});

// ============================================================================
// HKT Support for Typeclass Instances
// ============================================================================
// Higher-Kinded Types (HKT) allow typeclasses to be parameterized by type
// constructors (like Option, Array, Promise) rather than concrete types.
//
// This is essential for typeclasses like Functor, Monad, Traverse that
// abstract over container types.
//
// The challenge: TypeScript's type system can't directly express HKT, so we
// use an encoding (Kind<F, A>) that triggers "Type instantiation is excessively
// deep" errors. The solution is to expand HKT types to concrete forms at
// compile time.
// ============================================================================

/**
 * HKT type-constructor expansions ("OptionF" → "Option"), keyed PER PROGRAM
 * (WeakMap — watch/LSP rebuilds invalidate naturally, and one program's
 * resolutions can never leak into another; same pattern as the op-index).
 *
 * Populated by the `@impl` macro's tier-1 TypeChecker auto-registration (and
 * `registerHKTExpansion` for explicit registrations) — there are no hardcoded
 * seed entries (PEP-052 Wave 4): the `*F` → base-name convention is resolved
 * against the program's declarations instead.
 */
const hktExpansionByProgram = new WeakMap<ts.Program, Map<string, string>>();

function hktExpansionsFor(program: ts.Program): Map<string, string> {
  let m = hktExpansionByProgram.get(program);
  if (!m) {
    m = new Map();
    hktExpansionByProgram.set(program, m);
  }
  return m;
}

/**
 * Check if a typeclass uses HKT.
 *
 * Declaration-derived (PEP-052 Wave 4): a typeclass is higher-kinded iff its
 * `@typeclass` interface declaration (or an inherited one) applies its type
 * parameter as a type constructor — i.e. some member signature references
 * `Kind<F, ...>` where `F` is the interface's type parameter. Read from the
 * per-program op-index; no hardcoded name table.
 */
function isHKTTypeclass(program: ts.Program, tc: TypeclassRef): boolean {
  return isHktTypeclassDeclared(program, tc);
}

/** Whether an `@impl`'s typeclass (resolved at the instance) is higher-kinded. */
function isHktImpl(
  ctx: MacroContext,
  tcName: string,
  at: ts.Node,
  tc: TypeclassRef | undefined = implTypeclassAt(ctx, tcName, at)
): boolean {
  return !!tc && isHKTTypeclass(ctx.program, tc);
}

/**
 * The typeclass an `@impl` names, by what the name means at the instance
 * (PEP-060 item 13). Undefined, with a warning, when no type of that name is
 * in scope there or the checker fails: the declaration is then no instance
 * (the instance scanner skips it too), and nothing is matched by the name.
 */
function implTypeclassAt(ctx: MacroContext, tcName: string, at: ts.Node): TypeclassRef | undefined {
  try {
    const ref = resolveTypeclassNameAt(ctx.typeChecker, tcName, at, ctx.program);
    if (!ref && !isSyntheticNode(at) && firstUnresolvedTagReport(ctx.program, at)) {
      const name =
        ts.isVariableStatement(at) &&
        ts.isIdentifier(at.declarationList.declarations[0]?.name ?? at)
          ? (at.declarationList.declarations[0].name as ts.Identifier).text
          : "";
      ctx.reportWarning(
        at,
        `typesugar skipped the instance '${name}': ${unresolvedTagMessage("impl", tcName)}.`
      );
    }
    return ref;
  } catch (e) {
    ctx.reportWarning(
      at,
      `@impl: couldn't resolve the typeclass ${tcName} with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); it is not treated as an instance.`
    );
    return undefined;
  }
}

/**
 * Register an HKT type constructor expansion.
 * @param hktName - The type constructor name (e.g., "OptionF" or "Option")
 * @param concreteName - The concrete type name (e.g., "Option")
 */
export function registerHKTExpansion(
  program: ts.Program,
  hktName: string,
  concreteName: string
): void {
  const expansions = hktExpansionsFor(program);
  const before = expansions.get(hktName);
  expansions.set(hktName, concreteName);
  recordUndo(() => {
    if (before === undefined) expansions.delete(hktName);
    else expansions.set(hktName, before);
  });
}

/**
 * Get the concrete type for an HKT type constructor.
 */
function getHKTExpansion(program: ts.Program, hktName: string): string {
  return hktExpansionsFor(program).get(hktName) ?? hktName;
}

/** Test-only accessor for the per-program HKT expansion lookup. */
export function getHKTExpansionForTest(program: ts.Program, hktName: string): string {
  return getHKTExpansion(program, hktName);
}

/** `e` as the left operand of `satisfies`, parenthesized unless it is a primary expression. */
function parenthesizeForSatisfies(factory: ts.NodeFactory, e: ts.Expression): ts.Expression {
  return ts.isObjectLiteralExpression(e) ||
    ts.isArrayLiteralExpression(e) ||
    ts.isIdentifier(e) ||
    ts.isCallExpression(e) ||
    ts.isPropertyAccessExpression(e) ||
    ts.isParenthesizedExpression(e)
    ? e
    : factory.createParenthesizedExpression(e);
}

/**
 * The `satisfies` target for an unannotated `@impl` instance: the expanded
 * typeclass type `t`, as declared (required members stay required, so a
 * missing or misspelled member is reported at the instance, and `this` in an
 * object-literal method has them), intersected with `{ readonly [member:
 * string]: unknown }`, so a member the typeclass doesn't declare (`_tag`,
 * `orElse`) is not an excess property (see the `@impl` handler).
 */
function asOpenSatisfiesTarget(factory: ts.NodeFactory, t: ts.TypeNode): ts.TypeNode {
  const index = factory.createIndexSignature(
    [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)],
    [
      factory.createParameterDeclaration(
        undefined,
        undefined,
        "member",
        undefined,
        factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword)
      ),
    ],
    factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );
  return factory.createIntersectionTypeNode([t, factory.createTypeLiteralNode([index])]);
}

/**
 * Generate an expanded concrete type for an HKT typeclass instance.
 *
 * For example, Monad<Option> expands to:
 * {
 *   readonly map: <A, B>(fa: Option<A>, f: (a: A) => B) => Option<B>;
 *   readonly flatMap: <A, B>(fa: Option<A>, f: (a: A) => Option<B>) => Option<B>;
 *   readonly pure: <A>(a: A) => Option<A>;
 *   readonly ap: <A, B>(fab: Option<(a: A) => B>, fa: Option<A>) => Option<B>;
 * }
 *
 * Uses dynamic textual substitution of the typeclass declaration's own signature
 * text (`fullSignatureText` from the op-index, with inherited members flattened
 * across `extends` clauses). Returns undefined — no annotation is emitted — when
 * the typeclass declaration is not visible in the program.
 */
function generateHKTExpandedType(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  hktParam: string
): ts.TypeNode | undefined {
  const typeclassName = typeclass.name;
  // Handle partial application: "Either<string>" → base="Either", fixedArgs=["string"]
  const { base, fixedArgs } = parseTypeConstructor(hktParam);

  // Resolve the expansion: try the full param first, then the base type
  let expansion = hktExpansionsFor(ctx.program).has(hktParam)
    ? getHKTExpansion(ctx.program, hktParam)
    : getHKTExpansion(ctx.program, base);

  // For partial application, the expansion substitution needs to include fixed args.
  // e.g., Kind<F, A> → Either<string, A> instead of Either<A>
  const expansionWithFixedArgs =
    fixedArgs.length > 0 ? `${expansion}<${fixedArgs.join(", ")}, $1>` : `${expansion}<$1>`;

  const tcInfo = getTypeclassDef(ctx.program, typeclass);
  let signature: string | undefined;

  if (tcInfo?.fullSignatureText) {
    if (fixedArgs.length > 0) {
      signature = expandHKTInSignatureWithPartialApp(
        tcInfo.fullSignatureText,
        tcInfo.typeParam,
        expansion,
        fixedArgs
      );
    } else {
      signature = expandHKTInSignature(tcInfo.fullSignatureText, tcInfo.typeParam, expansion);
    }
  }

  if (!signature) return undefined;

  try {
    // SAFE: __T is only used for parsing, never emitted into generated code.
    const tempSource = `type __T = ${signature};`;
    const tempFile = ts.createSourceFile("__temp.ts", tempSource, ts.ScriptTarget.Latest, true);

    for (const stmt of tempFile.statements) {
      if (ts.isTypeAliasDeclaration(stmt)) {
        // A synthesized copy, not the temp file's own node (see
        // MacroContextImpl.parseStatements in @typesugar/core).
        return cloneNodeDeep(stmt.type);
      }
    }
  } catch {
    // Fall back to no type annotation
  }

  return undefined;
}

/**
 * Expand HKT patterns in a type signature string.
 * Replaces Kind<F, X> with ConcreteType<X> throughout.
 */
function expandHKTInSignature(signatureText: string, typeParam: string, expansion: string): string {
  // Match Kind<TypeParam, ...> and replace with Expansion<...>
  // Handle nested type parameters gracefully
  const pattern = new RegExp(`\\Kind<${typeParam},\\s*([^<>]+(?:<[^>]+>)?)>`, "g");

  let result = signatureText;
  let prevResult = "";

  // Keep replacing until no more changes (handles nested cases)
  while (result !== prevResult) {
    prevResult = result;
    result = result.replace(pattern, `${expansion}<$1>`);
  }

  return result;
}

/**
 * Expand HKT patterns with partial application.
 * For "Either<string>": Kind<F, A> → Either<string, A>
 */
function expandHKTInSignatureWithPartialApp(
  signatureText: string,
  typeParam: string,
  expansion: string,
  fixedArgs: string[]
): string {
  const fixedPrefix = fixedArgs.join(", ");
  const pattern = new RegExp(`\\Kind<${typeParam},\\s*([^<>]+(?:<[^>]+>)?)>`, "g");

  let result = signatureText;
  let prevResult = "";

  while (result !== prevResult) {
    prevResult = result;
    result = result.replace(pattern, `${expansion}<${fixedPrefix}, $1>`);
  }

  return result;
}

// ============================================================================
// @derive - Derive Macro for Auto-Derivation
// ============================================================================
// Auto-derives typeclass instances for product types (structs) and sum types
// (discriminated unions) following Scala 3 derivation rules.
//
// Product type derivation:
//   If all fields of a product type have instances of TC, then TC can be
//   derived for the product type by combining field instances.
//
// Sum type derivation:
//   If all variants of a sum type have instances of TC, then TC can be
//   derived for the sum type by dispatching on the discriminant.
//
// Input:
//   /** @derive(Show, Eq) */
//   interface Point {
//     x: number;
//     y: number;
//   }
//
// Output:
//   interface Point { x: number; y: number; }
//   namespace Point {
//     export const Show: Show<Point> = {
//       show: (a) => `Point(x = ${showNumber.show(a.x)}, y = ${showNumber.show(a.y)})`,
//     };
//     export const Eq: Eq<Point> = {
//       eq: (a, b) => eqNumber.eq(a.x, b.x) && eqNumber.eq(a.y, b.y),
//     };
//   }
// ============================================================================

// ============================================================================
// Generic Type Derivation Helpers
// ============================================================================

/** A discriminated union: the field that tells its members apart, and its members. */
export interface SumType {
  discriminant: string;
  variants: Array<{
    /** The member's value of the discriminant. */
    tag: string;
    /** The member's name as written; `Alias_tag` for one written as `{ … }`. */
    typeName: string;
    type: ts.Type;
  }>;
}

/**
 * The discriminated union that a type alias declares (`type Shape = Circle |
 * Rectangle`), by the rule every derivation uses ({@link unionDiscriminant}).
 * Undefined for any other type; {@link describeSumTypeProblem} says why a
 * union isn't one.
 */
export function tryExtractSumType(
  ctx: MacroContext,
  target: ts.TypeAliasDeclaration
): SumType | undefined {
  const members = aliasedUnionMembers(ctx, target);
  if (!members || hiddenNull(ctx, target)) return undefined;
  const types = members.map((m) => m.type);
  const found = unionDiscriminant(ctx.typeChecker, types);
  if ("problem" in found) return undefined;
  return {
    discriminant: found.name,
    variants: members.map(({ type, name }, i) => ({
      tag: found.tags[i],
      typeName: name ?? `${target.name.text}_${found.tags[i]}`,
      type,
    })),
  };
}

/**
 * Why the union that `target` declares isn't a discriminated one, or undefined
 * when it is. For a derive that `readsOnlyTag`, only a member that it can't see.
 */
export function describeSumTypeProblem(
  ctx: MacroContext,
  target: ts.TypeAliasDeclaration,
  readsOnlyTag = false
): string | undefined {
  const hidden = hiddenNull(ctx, target);
  if (hidden || readsOnlyTag) return hidden;
  const members = aliasedUnionMembers(ctx, target);
  const found =
    members &&
    unionDiscriminant(
      ctx.typeChecker,
      members.map((m) => m.type)
    );
  return found && "problem" in found ? found.problem : undefined;
}

function aliasedUnionMembers(
  ctx: MacroContext,
  target: ts.TypeAliasDeclaration
): UnionMember[] | undefined {
  // The checker knows a declaration that another macro rebuilt as it was written.
  const written = ts.getParseTreeNode(target, ts.isTypeAliasDeclaration);
  if (!written || !ctx.typeChecker.getTypeAtLocation(written).isUnion()) return undefined;
  return writtenUnionMembers(ctx.typeChecker, written.type);
}

// ============================================================================
// summon<TC<A>>() - Expression Macro
// ============================================================================
// Scala 3-style implicit resolution at compile time.
//
// Resolution order:
// 1. Explicit instance (@impl or @derive) → inline reference
// 2. Auto-derivation via TypeChecker → inspect A's fields, derive if possible
//    (deprecated: warns TS9009; declare the instance with derived<TC<A>>())
// 3. Compile error — no silent runtime fallback
// ============================================================================

export const summonMacro = defineExpressionMacro({
  name: "summon",
  module: "@typesugar/typeclass",
  optOutFeature: "typeclasses",
  description:
    "Resolve a typeclass instance at compile time with Scala 3-style auto-derivation via Mirror",
  // The expansion depends on the instances in scope in THIS file (and on the
  // types it names), not just on the call's text — two files with the same
  // `summon<Show<Point>>()` text resolve to different instances.

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    _args: readonly ts.Expression[]
  ): ts.Expression {
    // Get the type argument: summon<Show<Point>>()
    const typeArgs = callExpr.typeArguments;
    if (!typeArgs || typeArgs.length === 0) {
      ctx
        .diagnostic(TS9005)
        .at(callExpr)
        .help("Provide a type argument: summon<Show<Point>>()")
        .emit();
      return callExpr;
    }
    return summonInstanceExpression(ctx, typeArgs[0], callExpr) ?? callExpr;
  },
});

/**
 * The `ts.Type` a summon type argument denotes, for scope-based instance
 * lookup. A bare generic type constructor (`Functor<Option>`,
 * `Functor<Array>`) has no type arguments, so `getTypeFromTypeNode` gives the
 * checker's error type — `any`, which is assignable both ways to EVERY
 * instance's type and so matched whichever instance came first (docs review
 * C#6: `summon<Functor<Array>>()` silently became `optionFunctor`). Use the
 * symbol's declared type instead, which is exactly what the instance scanner
 * records for `@impl Functor<Option>` (`resolveTypeNameInScope`), so the
 * constructor matches its own instances and nothing else.
 */
function summonTargetType(ctx: MacroContext, innerType: ts.TypeNode): ts.Type {
  const checker = ctx.typeChecker;
  if (ts.isTypeReferenceNode(innerType) && !innerType.typeArguments?.length) {
    let sym = checker.getSymbolAtLocation(innerType.typeName);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const isGenericDecl = (d: ts.Declaration) =>
      (ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
      // With a default for each, the bare name is a type.
      !!d.typeParameters?.some((p) => !p.default);
    if (sym && sym.flags & ts.SymbolFlags.Type && (sym.declarations ?? []).some(isGenericDecl)) {
      return checker.getDeclaredTypeOfSymbol(sym);
    }
  }
  return checker.getTypeFromTypeNode(innerType);
}

/**
 * What `applied`, a use of `typeclass` or of an alias of one, is applied to:
 * `Set<string>` for `EqOfSet<string>`, with `type EqOfSet<A> = Eq<Set<A>>`. A
 * default counts too. `isAliased`: `type` isn't the first argument written.
 */
function appliedTo(
  ctx: MacroContext,
  applied: ts.TypeReferenceNode,
  typeclass: TypeclassRef
): { type: ts.Type; rest: readonly ts.Type[]; isAliased: boolean } {
  const checker = ctx.typeChecker;
  const [first, ...others] = applied.typeArguments!;
  const written = summonTargetType(ctx, first);
  // `Option` in `Functor<Option>` is no type to the checker.
  const isBare = written !== checker.getTypeFromTypeNode(first);
  const whole = checker.getTypeFromTypeNode(applied);
  const [type, ...rest] = isBare ? [] : typeclassArguments(checker, whole, typeclass);
  return type
    ? { type, rest, isAliased: type !== written }
    : { type: written, rest: others.map((n) => checker.getTypeFromTypeNode(n)), isAliased: false };
}

/**
 * `methods` as the specialization registry may inline them at call sites:
 *
 * - Without those whose body the transformer rewrites where it is written
 *   (`summon<Clone<Tree>>()` in a recursive instance): see
 *   {@link rewrittenSyntax}.
 * - Each with the symbols its free value and type names resolve to here
 *   (`methodInlineSymbols`, the instance's own file's module scope allowed),
 *   and without those that can't be inlined anywhere (a `this`-dependent
 *   body). A call site in another file then has to resolve every name to the
 *   same symbol: `ordNumber.eqv` in a test file must not become
 *   `compareNumber(x, y) === EQ` where neither name is in scope (turf case
 *   study, round 2).
 *
 * A method that isn't inlined is called through its dictionary, which is
 * always correct. The checks read the ORIGINAL object literal's members
 * (real nodes, for the checker); `methods` are copies.
 */
function inlineableMethods(
  ctx: MacroContext,
  methods: Map<string, DictMethod>,
  objLiteral: ts.ObjectLiteralExpression
): Map<string, DictMethod> {
  for (const prop of objLiteral.properties) {
    const name =
      prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
        ? prop.name.text
        : undefined;
    const method = name ? methods.get(name) : undefined;
    if (!name || !method) continue;
    if (rewrittenSyntax(ctx, prop, inliningFailureReporter(ctx))) {
      methods.delete(name);
      continue;
    }
    const real = ts.getOriginalNode(prop);
    const fnNode = ts.isPropertyAssignment(real) ? real.initializer : real;
    // A synthetic member is outside the checker's contract (CLAUDE.md); it is
    // registered without symbols, and the call site then accepts only names
    // bound inside the body, by lib/ambient declarations, or by its own module.
    if (isSyntheticNode(fnNode) || !fnNode.parent) continue;
    const symbols = methodInlineSymbols(
      ctx,
      fnNode,
      fnNode.getSourceFile(),
      inliningFailureReporter(ctx)
    );
    if (!symbols) methods.delete(name);
    else methods.set(name, { ...method, declaration: fnNode, ...symbols });
  }
  return methods;
}

/**
 * The top-level `const` whose initializer evaluates `node` while it is being
 * initialized (no function in between): `export const cloneFeature =
 * summon<Clone<Feature>>()`. Such a const is never the instance `node`
 * resolves to (`const cloneFeature = cloneFeature` throws at run time); a
 * summon inside a function in the initializer (a recursive instance
 * referring to itself) is evaluated later and may resolve to it.
 */
function initializedDeclarationName(node: ts.Node): string | undefined {
  let n: ts.Node | undefined = node;
  while (n && n.parent) {
    const parent: ts.Node = n.parent;
    if (ts.isFunctionLike(parent) || ts.isClassLike(parent)) return undefined;
    if (ts.isVariableDeclaration(parent)) {
      return parent.initializer === n &&
        ts.isIdentifier(parent.name) &&
        ts.isVariableStatement(parent.parent.parent) &&
        ts.isSourceFile(parent.parent.parent.parent)
        ? parent.name.text
        : undefined;
    }
    if (ts.isStatement(parent)) return undefined;
    n = parent;
  }
  return undefined;
}

/**
 * The declaration whose WHOLE initializer is `node` (parentheses aside), when
 * it is a `const` at the top level of its module: `export const cloneFeature
 * = derived<Clone<Feature>>()`. The instance scanner discovers exactly these
 * declarations (top-level variable statements), so this is where a
 * `derived<...>()` instance can be declared.
 */
function topLevelConstInitialized(node: ts.Node): ts.VariableDeclaration | undefined {
  let n: ts.Node = node;
  while (n.parent && ts.isParenthesizedExpression(n.parent)) n = n.parent;
  const decl = n.parent;
  if (!decl || !ts.isVariableDeclaration(decl) || decl.initializer !== n) return undefined;
  if (!ts.isIdentifier(decl.name)) return undefined;
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return undefined;
  const stmt = list.parent;
  return ts.isVariableStatement(stmt) && ts.isSourceFile(stmt.parent) ? decl : undefined;
}

/**
 * `Feature` written with no type arguments, for `interface Feature<G =
 * Geometry, P = Props>`, means `Feature<Geometry, Props>` to TypeScript. The
 * derivation would otherwise mirror the declared type `Feature<G, P>`, whose
 * fields are the type parameters. Returns that defaulted type for a bare
 * reference to a generic type whose type parameters ALL have defaults (a
 * generic without defaults, `Box<A>`, can't be written bare, so it keeps the
 * declared-type behaviour), else undefined.
 */
function defaultedGenericType(ctx: MacroContext, typeNode: ts.TypeNode): ts.Type | undefined {
  if (!ts.isTypeReferenceNode(typeNode) || typeNode.typeArguments?.length) return undefined;
  if (isSyntheticNode(typeNode)) return undefined; // outside the checker's contract
  try {
    let sym = ctx.typeChecker.getSymbolAtLocation(typeNode.typeName);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = ctx.typeChecker.getAliasedSymbol(sym);
    const generic = sym?.declarations?.find(
      (d): d is ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.ClassDeclaration =>
        (ts.isInterfaceDeclaration(d) ||
          ts.isTypeAliasDeclaration(d) ||
          ts.isClassDeclaration(d)) &&
        (d.typeParameters?.length ?? 0) > 0
    );
    if (!generic || !generic.typeParameters!.every((tp) => tp.default)) return undefined;
    return ctx.typeChecker.getTypeFromTypeNode(typeNode);
  } catch (e) {
    ctx.reportWarning(
      typeNode,
      `could not resolve the default type arguments of '${typeNode.getText()}' ` +
        `(${e instanceof Error ? e.message : String(e)}); deriving for its declared type.`
    );
    return undefined;
  }
}

/** If `typeNode` names a type parameter in scope (`A` in `Show<A>`), its name. */
function typeParameterName(ctx: MacroContext, typeNode: ts.TypeNode): string | undefined {
  if (!ts.isTypeReferenceNode(typeNode) || !ts.isIdentifier(typeNode.typeName)) return undefined;
  if (isSyntheticNode(typeNode)) return undefined;
  try {
    const sym = ctx.typeChecker.getSymbolAtLocation(typeNode.typeName);
    return sym && sym.flags & ts.SymbolFlags.TypeParameter ? typeNode.typeName.text : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve `TC<A>` (a type node such as `Show<Point>`) to an instance
 * expression, as `summon<TC<A>>()` does: an explicit instance in scope
 * (local, explicitly imported, or found in an imported module — imported on
 * demand), else Generic auto-derivation, else a TS9001 diagnostic with the
 * resolution trace. Reports ambiguity instead of picking one. Returns
 * undefined after reporting a diagnostic. Shared by `summon` and `summonAll`.
 */
/**
 * The typeclass the `TC` of `summon<TC<T>>()` / `derived<TC<T>>()` denotes,
 * by identity ({@link TypeclassRef}): the checker follows imports, renames
 * (`Clone as Copyable`) and type aliases that forward to another type
 * (`typesugar`'s `type Clone<A> = import("@typesugar/std").Clone<A>`) to the
 * typeclass's own declaration, never comparing spellings, and instance
 * lookups match by that declaration (PEP-060 item 13). A name that isn't a
 * type here (a value-only marker, an unresolved name, a macro-generated node
 * the checker can't see) has no declaration and keeps its written spelling;
 * an import from a module the host can't resolve is `(module, name)`.
 */
export function typeclassOf(ctx: MacroContext, typeName: ts.EntityName): TypeclassRef {
  const written = getNodeText(typeName);
  if (isSyntheticNode(typeName)) return { name: written };
  try {
    const start = ctx.typeChecker.getSymbolAtLocation(typeName);
    const sym = followTypeclassSymbol(ctx.typeChecker, start);
    if (sym) return { name: typeclassKeyName(ctx.typeChecker, start, sym), symbol: sym };
    // An import from a module the host can't resolve (the playground):
    // `(module, name)`, as the instance scanner keys it.
    return unresolvedImportRef(ctx.typeChecker, start) ?? { name: written };
  } catch (e) {
    ctx.reportWarning(
      typeName,
      `couldn't resolve the typeclass ${written} with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); using the name as written.`
    );
    return { name: written };
  }
}

export function summonInstanceExpression(
  ctx: MacroContext,
  typeArg: ts.TypeNode,
  errorNode: ts.Node
): ts.Expression | undefined {
  if (!ts.isTypeReferenceNode(typeArg)) {
    ctx
      .diagnostic(TS9008)
      .at(errorNode)
      .help("Use a typeclass applied to a type: summon<Show<Point>>()")
      .emit();
    return undefined;
  }

  const typeclass = typeclassOf(ctx, typeArg.typeName);
  const tcName = typeclass.name;
  const innerTypeArgs = typeArg.typeArguments;

  if (!innerTypeArgs || innerTypeArgs.length === 0) {
    ctx
      .diagnostic(TS9008)
      .at(errorNode)
      .note(`summon<${tcName}<...>>() requires the typeclass to have a type argument`)
      .help(`Provide a type argument: summon<${tcName}<YourType>>()`)
      .emit();
    return undefined;
  }

  const innerType = innerTypeArgs[0];
  let typeName: string;

  if (ts.isTypeReferenceNode(innerType)) {
    // Use full type text including type arguments for partial application
    // e.g., Either<string> → "Either<string>", not just "Either"
    if (innerType.typeArguments && innerType.typeArguments.length > 0) {
      typeName = getNodeText(innerType);
    } else {
      typeName = getNodeText(innerType.typeName);
    }
  } else if (innerType.kind === ts.SyntaxKind.NumberKeyword) {
    typeName = "number";
  } else if (innerType.kind === ts.SyntaxKind.StringKeyword) {
    typeName = "string";
  } else if (innerType.kind === ts.SyntaxKind.BooleanKeyword) {
    typeName = "boolean";
  } else {
    typeName = getNodeText(innerType);
  }

  /** `Conv<number, string>`: all that the typeclass is applied to, for messages. */
  let allTypes = [typeName, ...innerTypeArgs.slice(1).map(getNodeText)].join(", ");

  // Build resolution trace for detailed error messages
  const attempts: ResolutionAttempt[] = [];
  /** What to say of the values that lack only a tag. */
  let untagged = (): FailureText => ({ notes: [] });
  /** The same, and of where else the instance could come from. */
  let elsewhere = untagged;
  const typeParam = typeParameterName(ctx, innerType);
  /** What to say of the instances that nearly are for `type`. */
  const nearby = (type: ts.Type): string[] =>
    typeParam ? [] : [...findNearInstances(ctx, typeclass, type, errorNode, true)];

  // 1. Resolve an explicit instance from scope (PEP-052): a local, imported,
  //    or imported-module `@impl` value for this typeclass +
  //    concrete type. Registry-free — the file brings the instance into scope
  //    by importing (or defining) it. Registry shape (CLAUDE.md): resolveInstance
  //    reads the live same-pass `getSynthesized` table alongside the pass-start
  //    scan, so same-pass `@derive` companions are visible.
  if (isSyntheticNode(innerType)) {
    // The checker cannot resolve a node outside the Program (CLAUDE.md rule 3).
    ctx.reportWarning(
      errorNode,
      `summon<${tcName}<${typeName}>>(): type argument is macro-generated, so scope-based ` +
        `instance lookup was skipped; falling back to auto-derivation.`
    );
  } else {
    try {
      const { type: forType, rest, isAliased } = appliedTo(ctx, typeArg, typeclass);
      if (!isAliased)
        allTypes = [typeName, ...rest.map((t) => ctx.typeChecker.typeToString(t))].join(", ");
      const wanted = [forType, ...rest].map(
        (type): WantedArgument => ({ type, by: "written", unchecked: true })
      );
      const exclude = initializedDeclarationName(errorNode);
      const target = ctx.typeChecker.getTypeFromTypeNode(typeArg);
      const options = { exclude, target };
      const again = () => findForArguments(ctx, typeclass, wanted, [forType], errorNode, options);
      const result = again();
      const { found, failure } = result;
      if (result.ambiguous) return undefined;
      const known = found ? reportBroughtInParts(ctx, errorNode, found, result.without) : [];
      // remove-in 0.7.0: this call, with TS9054, and what `reportBroughtInParts` gives for it
      reportOtherInstance(ctx, errorNode, {
        typeclass,
        wanted,
        result,
        known,
        again,
        ...options,
      });
      if (result.reference) return result.reference();
      if (found) {
        return buildFound(ctx, found, { at: errorNode, within: errorNode });
      }
      const asked = { typeclass, type: forType, rest };
      // What follows derives for the type that is written, which an alias can change.
      const askedIn: AskedIn = (there) => {
        const same = typeclassOf(there, typeArg.typeName);
        const { type, rest } = appliedTo(there, typeArg, same);
        const all = [type, ...rest].map((type): WantedArgument => ({ type, by: "written" }));
        return { typeclass: same, type, others: othersOf(there, same, all, undefined) };
      };
      const { tryDeriveForFix, canBeDerived } =
        require("./auto-derive.js") as typeof import("./auto-derive.js");
      const isMissing = !failure || isOnlyMissing(failure);
      if (isAliased || !isMissing || !(failure && canBeDerived(typeclass))) {
        const why = failure ?? { why: "missing", sought: asked, steps: [] };
        const notes = isMissing ? nearby(forType) : [];
        const derive = (tc: TypeclassRef) => tryDeriveForFix(ctx, tc);
        reportFailure(ctx, errorNode, asked, why, derive, { notes, askedIn });
        return undefined;
      }
      untagged = () => untaggedText(ctx, failure?.sought ?? asked);
      elsewhere = () => elsewhereText(ctx, failure?.sought ?? asked, errorNode, askedIn);
    } catch (e) {
      ctx.reportWarning(
        errorNode,
        `summon<${tcName}<${typeName}>>(): scope-based instance lookup failed ` +
          `(${e instanceof Error ? e.message : String(e)}); falling back to auto-derivation.`
      );
    }
  }
  attempts.push({
    step: "explicit-instance",
    target: `${tcName}<${allTypes}>`,
    result: "not-found",
    reason: "no @impl value for this type in scope",
  });

  // 2. Try Scala 3-style derivation via Generic (GenericMeta)
  let derivationResult: DerivationResult;
  try {
    const { tryDeriveViaGeneric } =
      require("./auto-derive.js") as typeof import("./auto-derive.js");
    // The type by identity (CLAUDE.md): the symbol `innerType` names here,
    // so a local type shadowing an outer one of the same name is the local
    // one. Not for an instantiation (`Box<number>`), which summon doesn't
    // derive (its concrete type isn't passed; the declared type's fields are
    // type parameters).
    const isInstantiation =
      ts.isTypeReferenceNode(innerType) && (innerType.typeArguments?.length ?? 0) > 0;
    derivationResult = tryDeriveViaGeneric(
      ctx,
      typeclass,
      typeName,
      undefined,
      defaultedGenericType(ctx, innerType),
      isInstantiation ? undefined : typeSymbolOfReference(ctx, innerType),
      errorNode
    );
  } catch {
    derivationResult = {
      expression: null,
      trace: [
        {
          step: "auto-derive",
          target: `${tcName}<${typeName}>`,
          result: "rejected",
          reason: "Auto-derive module not available",
        },
      ],
    };
  }

  // Merge derivation trace into our attempts
  if (derivationResult.trace.length > 0) {
    attempts.push({
      step: "auto-derive via Generic",
      target: `${tcName}<${typeName}>`,
      result: derivationResult.expression ? "found" : "rejected",
      reason: derivationResult.expression ? "derivation succeeded" : "see child attempts",
      children: derivationResult.trace,
    });
  }

  if (derivationResult.ambiguous) {
    reportAmbiguousField(ctx, errorNode, typeclass, derivationResult.ambiguous);
    return undefined;
  }
  if (derivationResult.expression) {
    if (!isSyntheticNode(innerType)) {
      const type = ctx.typeChecker.getTypeFromTypeNode(innerType);
      reportFieldUses(ctx, errorNode, typeclass, type, derivationResult);
    }
    // Deprecated (TS9009): summon will find instances only. The instance
    // belongs in a declaration, `derived<TC<T>>()`, which other files find.
    const derived = derivationResult.expression;
    const isCall = ts.isCallExpression(errorNode);
    const isInitializer = isCall && topLevelConstInitialized(errorNode) !== undefined;
    const instanceType = (): ts.Type | undefined =>
      isSyntheticNode(innerType) ? undefined : ctx.typeChecker.getTypeFromTypeNode(innerType);
    const fix = (): DiagnosticFix | undefined =>
      isInitializer && isCall
        ? summonToDerivedFix(ctx, errorNode, typeclass, instanceType())
        : isSyntheticNode(typeArg)
          ? undefined
          : declareInstanceFix(
              ctx,
              errorNode,
              typeArg,
              typeclass,
              instanceType(),
              typeName,
              derived
            );
    warnDerivedInPlace(ctx, errorNode, tcName, typeName, isInitializer, fix, untagged);
    return derived;
  }

  // 3. No instance found — compile error with resolution trace
  const trace: ResolutionTrace = {
    sought: `${tcName}<${allTypes}>`,
    attempts,
    finalResult: "failed",
  };

  const traceNotes = derivationNotes(ctx, derivationResult, trace.sought, attempts);
  const remedy = missingInstancesRemedy(ctx, typeclass, derivationResult);
  const helpMessage = remedy.help ?? generateHelpFromTrace(trace, tcName, typeName);

  const builder = ctx
    .diagnostic(TS9001)
    .at(errorNode)
    .withArgs({ typeclass: tcName, type: allTypes });

  const other = elsewhere();
  const forWhole = isSyntheticNode(innerType)
    ? []
    : forWholeNotes(ctx, { typeclass, type: summonTargetType(ctx, innerType) });
  for (const note of [...traceNotes, ...forWhole, ...other.notes, ...remedy.notes]) {
    builder.note(note);
  }

  const tcSuggestions = getSuggestionsForTypeclass(tcName);
  if (!isSyntheticNode(innerType)) {
    const forType = summonTargetType(ctx, innerType);
    for (const why of nearby(forType)) {
      builder.note(`${why}. ${nearInstanceAdvice(ctx, tcName, forType)}`);
    }
  }
  const notOwned = (() => {
    if (typeParam || isSyntheticNode(innerType)) return undefined;
    try {
      const target = summonTargetType(ctx, innerType);
      const primitive = primitiveInstanceHelp(target, tcName, typeName, ctx.program);
      return primitive ? { replace: primitive } : notOwnedTypeHelp(ctx, target, tcName, typeName);
    } catch (e) {
      ctx.reportWarning(
        errorNode,
        `summon<${tcName}<${typeName}>>(): could not tell where '${typeName}' is declared ` +
          `(${e instanceof Error ? e.message : String(e)}); the help below omits derived<...>().`
      );
      return undefined;
    }
  })();
  const helpText =
    typeof notOwned === "object"
      ? notOwned.replace
      : notOwned
        ? `${helpMessage}\n    ${notOwned}`
        : helpMessage;
  if (other.help) {
    builder.help(other.help);
  } else if (tcSuggestions.length > 0 && !typeclass.symbol) {
    // Only when the typeclass itself isn't in scope: suggesting an import of
    // the `Eq` the file already imported (the instance is what's missing)
    // was wrong.
    builder.help(`${helpText}\n    Add: ${tcSuggestions[0].importStatement}`);
  } else {
    builder.help(helpText);
  }

  builder.fix(other.fix ?? remedy.fix).emit();
  return undefined;
}

/** How to supply the field instances a failed derivation lacked. */
function missingInstancesRemedy(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  result: DerivationResult
): ReturnType<typeof fieldsRemedy> {
  const { failedFieldTypes = [], failures } = result;
  if (failedFieldTypes.length === 0) return { notes: [] };
  const { tryDeriveForFix } = require("./auto-derive.js") as typeof import("./auto-derive.js");
  const derive = (tc: TypeclassRef) => tryDeriveForFix(ctx, tc);
  return fieldsRemedy(ctx, typeclass, failedFieldTypes, derive, failures);
}

// ============================================================================
// derived<TC<T>>() - Expression Macro: declare a derived instance, once
// ============================================================================
// `export const cloneFeature = derived<Clone<Feature>>();` derives the
// instance from Feature's structure, in place of the call, with the same
// derivation `@derive(Clone)` and summon's fallback use (tryDeriveViaGeneric).
// The const is the instance: the instance scanner registers a top-level const
// initialized by `derived<TC<T>>()` (no @impl tag needed). The checker types
// it `TC<T>` from the stub's signature, so a `.d.ts` emitted from the source
// declares it with that type, which the scanner finds by its annotation; the
// transformer annotates the expanded declaration with `TC<T>` too
// (`tryAnnotateDerivedInstance`), so the expanded program agrees.
// ============================================================================

export const derivedMacro = defineExpressionMacro({
  name: "derived",
  module: "@typesugar/typeclass",
  description:
    "Derive a typeclass instance once, from a type's structure, as the initializer of a top-level const",
  // Field instances are resolved from THIS file's scope.

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    const decl = topLevelConstInitialized(callExpr);
    const outcomes = derivedOutcomesFor(ctx.program);
    // A reference to the const from inside its own derivation (a type that
    // contains itself) is to the instance being declared.
    if (decl) outcomes.set(decl, "expanding");
    const expr = derivedInstanceExpression(ctx, callExpr, args);
    if (decl) outcomes.set(decl, expr ? "ok" : "failed");
    return expr ?? callExpr;
  },
});

/**
 * The outcome of each `derived<TC<T>>()` const's derivation, per program.
 * Registry shape (CLAUDE.md "Resolving things a macro just generated"): live,
 * same-pass state, written when the macro expands and read by the instance
 * resolver, which must not resolve to a const whose derivation failed (it is
 * the un-expanded stub). Keyed by the declaration node.
 */
type DerivedOutcome = "expanding" | "ok" | "failed";
// Live same-pass state (CLAUDE.md "Resolving things a macro just generated"),
// shared by the CJS and ESM builds: the ESM `derived` macro records outcomes
// that a CJS `./macros` entry's resolveInstance reads (review of #124).
const derivedOutcomes = sharedAcrossBuilds(
  "derivedOutcomes@1",
  () => new WeakMap<ts.Program, Map<ts.VariableDeclaration, DerivedOutcome>>()
);
function derivedOutcomesFor(program: ts.Program): Map<ts.VariableDeclaration, DerivedOutcome> {
  let m = derivedOutcomes.get(program);
  if (!m) derivedOutcomes.set(program, (m = new Map()));
  return m;
}

/**
 * Whether the `derived<...>()` const `decl` is an instance: its derivation
 * didn't fail. Read from the expansion's recorded outcome; for a const of the
 * file being transformed that is used ABOVE its declaration (not expanded
 * yet), the derivation is tried here, with the same arguments the expansion
 * uses (tryDeriveViaGeneric caches the result, so the expansion reuses it). A
 * const in another file that hasn't been transformed yet counts: that file
 * reports its own failure.
 */
function derivedCallSucceeds(ctx: MacroContext, decl: ts.VariableDeclaration): boolean {
  const outcomes = derivedOutcomesFor(ctx.program);
  const known = outcomes.get(decl);
  if (known) return known !== "failed";
  if (decl.getSourceFile().fileName !== ctx.sourceFile.fileName) return true;
  const call = derivedCallOf(decl);
  const typeArg = call?.typeArguments?.length === 1 ? call.typeArguments[0] : decl.type;
  if (
    !call ||
    !typeArg ||
    !ts.isTypeReferenceNode(typeArg) ||
    !ts.isIdentifier(typeArg.typeName) ||
    typeArg.typeArguments?.length !== 1 ||
    isSyntheticNode(typeArg)
  ) {
    return true; // the expansion reports the shape error
  }
  outcomes.set(decl, "expanding");
  let ok = true;
  try {
    const { tryDeriveViaGeneric } =
      require("./auto-derive.js") as typeof import("./auto-derive.js");
    const typeclass = typeclassOf(ctx, typeArg.typeName);
    const subject =
      aliasedSubject(ctx, typeArg, typeclass) ?? derivedSubject(ctx, typeArg.typeArguments[0]);
    ok =
      !subject ||
      tryDeriveViaGeneric(
        ctx,
        typeclass,
        subject.typeName,
        undefined,
        subject.concrete,
        subject.symbol,
        decl
      ).expression !== null;
  } catch (e) {
    // Visible degrade (CLAUDE.md): keep the instance; its expansion reports.
    ctx.reportWarning(
      decl,
      `couldn't check whether this derived<...>() instance derives ` +
        `(${e instanceof Error ? e.message : String(e)}); using it.`
    );
  } finally {
    outcomes.delete(decl);
  }
  if (!ok) outcomes.set(decl, "failed");
  return ok;
}
setDerivedCallCheck(derivedCallSucceeds);

/**
 * The symbol a type reference names, by identity (CLAUDE.md "Deciding what a
 * type is"): imports and renames followed to the declaration, as the checker
 * resolves the name at the reference, so a local type shadowing an outer or
 * global one of the same name is the local one. Undefined for a synthetic
 * node (outside the checker's contract), a non-reference, or a name that
 * isn't a type; a checker failure is warned about and is undefined too.
 */
function typeSymbolOfReference(ctx: MacroContext, typeNode: ts.TypeNode): ts.Symbol | undefined {
  if (!ts.isTypeReferenceNode(typeNode) || isSyntheticNode(typeNode)) return undefined;
  try {
    const checker = ctx.typeChecker;
    let sym = checker.getSymbolAtLocation(typeNode.typeName);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    if (!sym) return undefined;
    if (sym.flags & ts.SymbolFlags.Type) return sym;
    const exported = checker.getExportSymbolOfSymbol(sym);
    return exported.flags & ts.SymbolFlags.Type ? exported : undefined;
  } catch (e) {
    ctx.reportWarning(
      typeNode,
      `could not resolve '${getNodeText(typeNode)}' with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); looking it up by name.`
    );
    return undefined;
  }
}

/**
 * What `derived<TC<T>>()` derives for: `T`'s name (as the derivation writes
 * it in generated code), its concrete type when that differs from the
 * declared one, and its symbol by identity. Undefined (after reporting) when
 * the checker can't resolve `T`.
 */
function derivedSubject(
  ctx: MacroContext,
  innerType: ts.TypeNode,
  report?: { at: ts.Node; tcName: string }
): { typeName: string; concrete?: ts.Type; symbol?: ts.Symbol } | undefined {
  const typeText = getNodeText(innerType).replace(/\s+/g, " ").trim();
  const bare = !ts.isTypeReferenceNode(innerType) || !innerType.typeArguments?.length;
  const symbol = typeSymbolOfReference(ctx, innerType);
  if (ts.isTypeReferenceNode(innerType) && bare) {
    // As summon: the bare name of a generic with defaults means its defaults.
    return {
      typeName: getNodeText(innerType.typeName),
      concrete: defaultedGenericType(ctx, innerType),
      symbol,
    };
  }
  try {
    return { typeName: typeText, concrete: ctx.typeChecker.getTypeFromTypeNode(innerType), symbol };
  } catch (e) {
    if (report) {
      ctx.reportError(
        report.at,
        `derived<${report.tcName}<${typeText}>>(): the type checker could not resolve '${typeText}' ` +
          `(${e instanceof Error ? e.message : String(e)}).`
      );
    }
    return undefined;
  }
}

/** {@link derivedSubject} for `EqOfBox<Point>`, an alias of `Eq<Box<Point>>`: `Box<Point>`. */
function aliasedSubject(
  ctx: MacroContext,
  applied: ts.TypeReferenceNode,
  typeclass: TypeclassRef
): { typeName: string; concrete: ts.Type; symbol?: ts.Symbol } | undefined {
  const { type, isAliased } = appliedTo(ctx, applied, typeclass);
  if (!isAliased) return undefined;
  const node = writtenType(ctx, type, ctx.sourceFile);
  const typeName = node
    ? printer.printNode(ts.EmitHint.Unspecified, node, dummySourceFile)
    : ctx.typeChecker.typeToString(type);
  return { typeName, concrete: type, symbol: type.aliasSymbol ?? type.symbol };
}

/** The names of type parameters `typeNode` refers to (`G` in `Feature<G>`). */
function freeTypeParameters(ctx: MacroContext, typeNode: ts.TypeNode): string[] {
  const names: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName) && !isSyntheticNode(n)) {
      const sym = ctx.typeChecker.getSymbolAtLocation(n.typeName);
      if (sym && sym.flags & ts.SymbolFlags.TypeParameter && !names.includes(n.typeName.text)) {
        names.push(n.typeName.text);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(typeNode);
  return names;
}

function derivedInstanceExpression(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  args: readonly ts.Expression[]
): ts.Expression | undefined {
  // `derived<Clone<Feature>>()`, or `const cloneFeature: Clone<Feature> =
  // derived()`, which takes the instance type from the annotation (and whose
  // `.d.ts` is then that annotation, as written).
  const typeArg = callExpr.typeArguments?.length
    ? callExpr.typeArguments.length === 1
      ? callExpr.typeArguments[0]
      : undefined
    : topLevelConstInitialized(callExpr)?.type;
  if (
    !typeArg ||
    !ts.isTypeReferenceNode(typeArg) ||
    !ts.isIdentifier(typeArg.typeName) ||
    typeArg.typeArguments?.length !== 1
  ) {
    ctx.reportError(
      callExpr,
      "derived() needs the instance type, a typeclass (by its name) applied to one type: " +
        "derived<Clone<Feature>>(), or an annotated const: " +
        "`export const cloneFeature: Clone<Feature> = derived();`"
    );
    return undefined;
  }
  if (args.length > 0) {
    ctx.reportError(callExpr, "derived<...>() takes no arguments: the type argument says it all");
    return undefined;
  }

  const typeclass = typeclassOf(ctx, typeArg.typeName);
  const tcName = typeclass.name;
  const innerType = typeArg.typeArguments[0];
  const aliased = isSyntheticNode(typeArg) ? undefined : aliasedSubject(ctx, typeArg, typeclass);
  const typeText = aliased?.typeName ?? onOneLine(getNodeText(innerType));
  const withArgs = { typeclass: tcName, type: typeText };

  // A synthetic type argument is outside the checker's contract (CLAUDE.md).
  if (isSyntheticNode(innerType)) {
    ctx.reportError(
      callExpr,
      `derived<${tcName}<${typeText}>>(): the type argument is macro-generated, so its type ` +
        `can't be read; write derived<...>() with a type of your own source.`
    );
    return undefined;
  }

  const typeParams = freeTypeParameters(ctx, innerType);
  if (typeParams.length > 0) {
    ctx
      .diagnostic(TS9011)
      .at(callExpr)
      .withArgs(withArgs)
      .note(
        `${typeParams.map((n) => `\`${n}\``).join(", ")} ${typeParams.length === 1 ? "is a type parameter" : "are type parameters"}, ` +
          `so there is no concrete type to derive ${tcName} for.`
      )
      .help(`Declare one instance per concrete type, e.g. derived<${tcName}<Feature<Point>>>()`)
      .emit();
    return undefined;
  }

  const decl = topLevelConstInitialized(callExpr);
  if (!decl) {
    ctx
      .diagnostic(TS9010)
      .at(callExpr)
      .withArgs(withArgs)
      .help(
        `Declare it as \`export const ${suggestedInstanceName(tcName, typeText)} = derived<${tcName}<${typeText}>>();\` ` +
          `at the top level of a module, or summon<${tcName}<${typeText}>>() an instance that is in scope.`
      )
      .emit();
    return undefined;
  }

  const { tryDeriveViaGeneric, hasGenericDerivation } =
    require("./auto-derive.js") as typeof import("./auto-derive.js");
  const subject = aliased ?? derivedSubject(ctx, innerType, { at: callExpr, tcName });
  if (!subject) return undefined;

  // The type by identity, not by name (CLAUDE.md): `subject.symbol` is what
  // `T` resolves to at this reference.
  const result = tryDeriveViaGeneric(
    ctx,
    typeclass,
    subject.typeName,
    undefined,
    subject.concrete,
    subject.symbol,
    callExpr
  );
  if (result.ambiguous) {
    reportAmbiguousField(ctx, callExpr, typeclass, result.ambiguous);
    return undefined;
  }
  if (result.expression) {
    const type = aliased?.concrete ?? ctx.typeChecker.getTypeFromTypeNode(innerType);
    reportFieldUses(ctx, callExpr, typeclass, type, result);
    // As @derive's companion const: the initializer needs no parentheses.
    let expr = result.expression;
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    return expr;
  }

  if (result.functionFields) {
    reportFunctionFields(ctx, callExpr, tcName, typeText, result.functionFields);
    return undefined;
  }

  const [failure] = result.failures ?? [];
  const failedField =
    result.failedField ??
    (failure && {
      name: failure.field,
      type: ctx.typeChecker.typeToString(
        (failure.failure.steps[0]?.sought ?? failure.failure.sought).type
      ),
      variant: undefined,
    });
  if (failedField) {
    const f = failedField;
    const builder = ctx
      .diagnostic(TS9107)
      .at(callExpr)
      .withArgs({
        ...withArgs,
        field: f.variant ? `${f.variant}.${f.name}` : f.name,
        fieldType: f.type,
      });
    for (const n of derivationNotes(ctx, result, `${tcName}<${typeText}>`)) builder.note(n);
    const remedy = missingInstancesRemedy(ctx, typeclass, result);
    for (const note of remedy.notes) builder.note(note);
    builder
      .fix(remedy.fix)
      .help(
        remedy.help ??
          `Declare an instance of ${tcName}<${f.type}> here, or export const … = derived<${tcName}<${f.type}>>() if it can be derived`,
        `Or write the instance of ${tcName}<${typeText}> by hand, with /** @impl */ above it`
      )
      .emit();
    return undefined;
  }

  const builder = ctx.diagnostic(TS9106).at(callExpr).withArgs(withArgs);
  if (!hasGenericDerivation(typeclass)) {
    builder.note(
      deriveMacroAt(ctx.typeChecker, tcName, callExpr)
        ? `${tcName} is derived by a @derive macro, which needs the type's own declaration; ` +
            `derived<...>() works for the typeclasses with a structural derivation ` +
            `(@typesugar/std's Eq, Ord, Clone, Debug, Hash, Default, Json, TypeGuard, Show, ` +
            `Semigroup, Monoid).`
        : `No derivation is registered for this ${tcName} (derivations apply to a typeclass ` +
            `by the module that declares it), so there is nothing to derive it with.`
    );
  }
  builder
    .note(
      formatResolutionTrace({
        sought: `${tcName}<${typeText}>`,
        attempts: result.trace,
        finalResult: "failed",
      }).join("\n")
    )
    .help(
      `Write the ${tcName}<${typeText}> instance by hand with /** @impl ${tcName}<${typeText}> */`
    )
    .emit();
  return undefined;
}

// ============================================================================
// extend() - Expression Macro for Extension Methods
// ============================================================================
// Provides Scala 3-like extension method syntax.
//
// extend(point).show()
// // Resolves to: showPoint.show(point)   (the in-scope Show<Point> instance)
//
// extend(point).equals(otherPoint)
// // Resolves to: eqPoint.equals(point, otherPoint)
// ============================================================================

/**
 * The error for `extend(x)` not called as `extend(x).method(...)` -- typically
 * `const e = extend(x); e.show()`. By design that is not supported:
 * `extend(x).m(args)` compiles to `instance.m(x, args)`, so there is no
 * wrapper object to store (a runtime wrapper would cost what extend() exists
 * to avoid, and would need to know every method it will be used with). The
 * message names the user's own value and, when `extend(x)` initialises a
 * variable, the first method called on that variable, with the three things
 * to write instead.
 */
function extendWithoutMethodMessage(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  value: ts.Expression
): string {
  const real = !isSyntheticNode(value);
  const valueText = real ? sourceTextOf(value) : "value";

  // `const e = extend(x)`: find the first `e.m(...)` call in the file, by the
  // variable's SYMBOL (checker identity), not by its name.
  let methodName: string | undefined;
  const decl = callExpr.parent;
  if (
    real &&
    !isSyntheticNode(callExpr) &&
    ts.isVariableDeclaration(decl) &&
    decl.initializer === callExpr &&
    ts.isIdentifier(decl.name)
  ) {
    try {
      const varSym = ctx.typeChecker.getSymbolAtLocation(decl.name);
      const find = (n: ts.Node): void => {
        if (methodName) return;
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          ts.isIdentifier(n.expression.expression) &&
          !isSyntheticNode(n.expression.expression) &&
          varSym !== undefined &&
          ctx.typeChecker.getSymbolAtLocation(n.expression.expression) === varSym
        ) {
          methodName = n.expression.name.text;
          return;
        }
        ts.forEachChild(n, find);
      };
      find(ctx.sourceFile);
    } catch (e) {
      ctx.reportWarning(
        callExpr,
        `extend(): could not look up how '${decl.name.text}' is used ` +
          `(${e instanceof Error ? e.message : String(e)}); the help below uses a placeholder method.`
      );
    }
  }
  const m = methodName ?? "method";

  let typeText = "T";
  if (real) {
    try {
      typeText = ctx.typeChecker.typeToString(
        ctx.typeChecker.getBaseTypeOfLiteralType(ctx.typeChecker.getTypeAtLocation(value))
      );
    } catch {
      // Display only: the placeholder `T` is shown instead.
    }
  }
  const tc = methodName
    ? (getTypeclassesDeclaringMethod(ctx.program, methodName)[0]?.typeclass.name ?? "TC")
    : "TC";

  return (
    `extend(${valueText}) must be called as a method in the same expression: ` +
    `extend(${valueText}).${m}(). It compiles to a direct call on the ` +
    `${tc === "TC" ? "typeclass" : tc} instance, so there is no wrapper value to store in a ` +
    `variable. Write extend(${valueText}).${m}(), or method syntax ` +
    `${valueText}.${m}(), or keep the instance itself: ` +
    `const S = summon<${tc}<${typeText}>>(); S.${m}(${valueText}).`
  );
}

/**
 * What `extend(value).method()` gets: the instance that `summon` gives, of all the typeclasses
 * that declare the method. Several if that is ambiguous ({@link instancesForMethod}), and none if
 * the call is what `value.method()` is. `call` is where it is asked for: a `@derive`
 * further down in the file counts if its instance is there when the call runs. Reports nothing.
 */
export function instanceExtended(
  ctx: MacroContext,
  value: Receiver,
  method: string,
  call: ts.CallExpression
): readonly MethodInstance[] {
  const candidates = getTypeclassesDeclaringMethod(ctx.program, method);
  const typeclasses = candidates.map((c) => c.typeclass);
  return instancesForMethod(ctx, { typeclasses }, value, method, call);
}

export const extendMacro = defineExpressionMacro({
  name: "extend",
  module: "@typesugar/typeclass",
  description: "Call extension methods on a value via typeclass instances",
  // Expansion depends on the instances in scope in this file and on the
  // value's type, not only on the call text.
  // extend(value).method(args) is a two-call chain; without this, the
  // transformer would only hand expand() the inner extend(value) call while
  // the outer .method(args) call/property-access stays in the tree untouched
  // around whatever expand() returns — and since expand() already produces
  // the FULL `instance.method(value, ...)` call, the surviving outer
  // `.method(args)` would apply it a second time. `chainable` makes the
  // transformer pass `extend(value).method(args)` as `callExpr`, so there is
  // exactly one substitution point. What follows is called on the result.
  chainable: "first",

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression {
    if (args.length === 0) {
      ctx.reportError(callExpr, "extend() requires a value argument");
      return callExpr;
    }

    // callExpr is extend(value).method(args).
    // Its `.expression` is the `.method` property access on `extend(value)`.
    const methodAccess = callExpr.expression;
    if (!ts.isPropertyAccessExpression(methodAccess)) {
      ctx.reportError(callExpr, extendWithoutMethodMessage(ctx, callExpr, args[0]));
      return callExpr;
    }

    const methodName = methodAccess.name.text;
    const value = args[0];
    const extraArgs = Array.from(callExpr.arguments);
    const f = ctx.factory;

    // Type of the value. A macro-generated value node is outside the Program,
    // so the checker can't be asked about it (CLAUDE.md rule 3).
    let valueType: ts.Type | undefined;
    let typeName = "unknown";
    if (isSyntheticNode(value)) {
      ctx.reportWarning(
        callExpr,
        `extend(...).${methodName}(): the value is macro-generated, so its type could not be ` +
          `checked; emitting a plain '.${methodName}()' call instead.`
      );
    } else {
      try {
        valueType = ctx.typeChecker.getTypeAtLocation(value);
        typeName = ctx.typeChecker.typeToString(
          ctx.typeChecker.getBaseTypeOfLiteralType(valueType)
        );
      } catch (e) {
        ctx.reportWarning(
          callExpr,
          `extend(...).${methodName}(): could not determine the value's type ` +
            `(${e instanceof Error ? e.message : String(e)}); emitting a plain call instead.`
        );
      }
    }

    // Find which typeclass provides this method (op-index, scope-based; PEP-052).
    // Multiple typeclasses can declare a method with the same name: the best match of
    // their instances is taken, and then the nearest. The emitted call references that instance
    // directly (`inst.method(value, ...args)`, built with ts.factory): there is
    // no runtime `TC.summon` to dispatch through.
    if (valueType) {
      const candidates = getTypeclassesDeclaringMethod(ctx.program, methodName);
      const type = ctx.typeChecker.getBaseTypeOfLiteralType(valueType);
      const text = `${methodName}()`;
      const receiver = { type: valueType, expression: value };
      const [found, ...tied] = instanceExtended(ctx, receiver, methodName, callExpr);
      if (tied.length > 0) {
        const named = [found, ...tied].map((one) => ({
          typeclass: one.typeclass,
          name: writtenInstance(one),
        }));
        reportAmbiguousMethod(ctx, callExpr, methodName, found.type, named, true);
        return callExpr;
      }
      if (found) {
        const typeclasses = candidates.map((c) => c.typeclass);
        const previous = { text, typeclasses, type };
        const instance = methodInstanceReference(ctx, found, callExpr, previous);
        if (!instance) return callExpr;
        return f.createCallExpression(
          f.createPropertyAccessExpression(instance, methodName),
          undefined,
          [value, ...extraArgs]
        );
      }
      // remove-in 0.7.0: this call, with TS9054
      reportOtherUse(ctx, callExpr, callExpr, {
        text,
        candidates,
        types: type.flags & ts.TypeFlags.TypeParameter ? [] : [type],
        isLeft: true,
      });
    }

    // An unconstrained type parameter has no instance or extension to
    // dispatch to here, and `x.show()` would fail at run time: say how
    // generic code gets one. (A constrained one, `T extends number`, is left
    // to the method-call rewrite below, which can use the constraint.)
    const constraint =
      valueType && valueType.flags & ts.TypeFlags.TypeParameter
        ? ctx.typeChecker.getBaseConstraintOfType(valueType)
        : undefined;
    if (
      valueType &&
      valueType.flags & ts.TypeFlags.TypeParameter &&
      (!constraint || constraint.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any))
    ) {
      const valueText = sourceTextOf(value);
      const tc = getTypeclassesDeclaringMethod(ctx.program, methodName)[0]?.typeclass.name ?? "TC";
      ctx.reportError(
        callExpr,
        `extend(${valueText}).${methodName}(): '${typeName}' is a type parameter, so no ` +
          `${tc} instance can be chosen for it here. Take the instance as a parameter ` +
          `(S: ${tc}<${typeName}> = implicit()) and call S.${methodName}(${valueText}); ` +
          `typesugar fills it in at each call site with a concrete type.`
      );
      return callExpr;
    }

    // No instance: emit value.method(args) for the transformer's own
    // method-call rewriting (the file's imported and same-file `@extension`
    // extensions, typeclass method syntax). It must be an
    // UPDATE of the written call, keeping its source range: the visitor never
    // rewrites a synthetic call, so a fresh `value.method(args)` node was left
    // as is (`extend(150).clamp(0, 100)` -> `150..clamp(0, 100)`, a run-time
    // "is not a function"). The checker is only asked about `value`, which is
    // the user's own node.
    const fallback = f.updateCallExpression(
      callExpr,
      f.updatePropertyAccessExpression(methodAccess, value, methodAccess.name),
      callExpr.typeArguments,
      callExpr.arguments
    );
    extendFallbackCalls.add(fallback);
    return fallback;
  },
});

/**
 * The `value.method(args)` calls `extend(value).method(args)` fell back to
 * (no typeclass instance), by node identity. The method-call rewrite must
 * resolve these to an extension even where a local shadows the extension's
 * name: the user asked for the extension explicitly, and the plain method
 * call left otherwise fails at run time with no diagnostic (PR #119 review).
 */
// One set per process, not per module instance: the transformer and the
// registered macro can load different builds of this package (ESM and CJS),
// as the instance scanner and the macro registry also allow for.
const EXTEND_FALLBACKS_KEY = "__typesugar_extendFallbackCalls__";
const extendFallbackCalls: WeakSet<ts.Node> =
  ((globalThis as Record<string, unknown>)[EXTEND_FALLBACKS_KEY] as WeakSet<ts.Node> | undefined) ??
  ((globalThis as Record<string, unknown>)[EXTEND_FALLBACKS_KEY] = new WeakSet<ts.Node>());

/** Is `node` a call `extend(value).method(args)` fell back to ({@link extendFallbackCalls})? */
export function isExtendFallbackCall(node: ts.Node): boolean {
  return extendFallbackCalls.has(node);
}

// FlatMap/ParCombine are not registered as typeclass definitions: the do-notation
// macros resolve their INSTANCES via scope-based lookup (resolveDoNotationInstance
// in instance-resolver), and neither needs op-index operator/method metadata
// (PEP-052 Phase C).

// ============================================================================
// Register all macros with the global registry
// ============================================================================

/**
 * Re-register all built-in typeclass macros with the global registry.
 * Useful in tests that call `globalRegistry.clear()` — module-level
 * registrations only happen once at import time, so this function
 * lets you restore them.
 */
export function registerTypeclassMacros(): void {
  globalRegistry.register(typeclassAttribute);
  globalRegistry.register(implAttribute);
  globalRegistry.register(
    defineAttributeMacro({
      name: "instance",
      renamedTo: "impl",
      module: "@typesugar/typeclass",
      optOutFeature: "typeclasses",
      description: "Removed: write @impl",
      validTargets: implAttribute.validTargets,
      form: "retired",
      expand: (_ctx, _decorator, target) => target,
    })
  );
  globalRegistry.register(summonMacro);
  globalRegistry.register(derivedMacro);
  globalRegistry.register(extendMacro);
}

registerTypeclassMacros();

// ============================================================================
// GenericDerivation expansion for @derive (shared by both transformers)
// ============================================================================

/** TS9101 for each field that holds a function, which `typeclass` can't work with. */
function reportFunctionFields(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: string,
  type: string,
  fields: NonNullable<DerivationResult["functionFields"]>
): void {
  for (const f of fields) {
    const field = f.variant ? `${f.variant}.${f.name}` : f.name;
    const builder = ctx.diagnostic(TS9101).at(at);
    builder.withArgs({ typeclass, type, field, fieldType: f.type });
    for (const reason of new Set(f.passedOver)) builder.note(reason);
    builder.emit();
  }
}

/** TS9103 for a union whose members nothing tells apart. */
export function reportUnionProblem(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: string,
  type: string,
  problem: string
): void {
  ctx
    .diagnostic(TS9103)
    .at(at)
    .withArgs({ typeclass, type })
    .note(problem)
    .help(DISCRIMINANT_HELP)
    .emit();
}

/**
 * Thrown by {@link tryExpandGenericDerive} when a GenericDerivation strategy
 * exists for the typeclass but could not build an instance. The message keeps
 * the historical text; {@link reportGenericDeriveFailure} turns it into the
 * catalogued TS9106 diagnostic (trace as a note) instead of a generic TS9999.
 */
export class GenericDeriveError extends Error {
  constructor(
    readonly typeclass: string,
    readonly typeName: string,
    readonly traceNotes: string[],
    /** How to supply the instances its fields lack, when that is known. */
    readonly remedy: ReturnType<typeof fieldsRemedy> = { notes: [] },
    /** The fields that hold a function, when they are why (TS9101). */
    readonly functionFields?: DerivationResult["functionFields"],
    /** Why nothing tells the union's members apart, when that is why (TS9103). */
    readonly unionProblem?: string,
    /** The field that two instances fit equally well, when that is why (TS9052). */
    readonly ambiguous?: AmbiguousField
  ) {
    super(
      `cannot derive ${typeclass} for '${typeName}'.\n` + traceNotes.map((n) => `  ${n}`).join("\n")
    );
    this.name = "GenericDeriveError";
  }
}

/**
 * Report a failure thrown by {@link tryExpandGenericDerive} at `node` (the
 * derive argument). A {@link GenericDeriveError} becomes TS9106 with the
 * resolution trace as a note; anything else (a bug in a strategy) keeps the
 * legacy "GenericDerivation failed" error so it is never swallowed.
 */
export function reportGenericDeriveFailure(
  ctx: MacroContext,
  node: ts.Node,
  deriveName: string,
  error: unknown
): void {
  if (error instanceof GenericDeriveError) {
    if (error.functionFields) {
      reportFunctionFields(ctx, node, error.typeclass, error.typeName, error.functionFields);
      return;
    }
    if (error.unionProblem) {
      reportUnionProblem(ctx, node, error.typeclass, error.typeName, error.unionProblem);
      return;
    }
    if (error.ambiguous) {
      reportAmbiguousField(ctx, node, { name: error.typeclass }, error.ambiguous);
      return;
    }
    const builder = ctx
      .diagnostic(TS9106)
      .at(node)
      .withArgs({ typeclass: error.typeclass, type: error.typeName });
    for (const note of [...error.traceNotes, ...error.remedy.notes]) builder.note(note);
    if (error.remedy.help) builder.help(error.remedy.help);
    builder.fix(error.remedy.fix).emit();
    return;
  }
  ctx.reportError(node, `GenericDerivation failed for ${deriveName}: ${error}`);
}

/**
 * Result of expanding a GenericDerivation for @derive.
 * Contains parsed AST statements (including companion namespace) and registry entry,
 * or null if derivation wasn't possible.
 */
export interface GenericDeriveExpansion {
  /** Statements to insert (may include companion const + namespace). */
  statements: ts.Statement[];
  /**
   * For a type declared in a function or a block, in place of `statements`: a
   * `namespace` isn't allowed there (TS1235). {@link withDeriveMembers} writes
   * the members of all the type's derives together.
   */
  member?: DeriveMember;
  registryEntry: InstanceInfo;
  /** The instances that the fields use, for {@link reportFieldUses}. */
  fields: FieldReport;
}

/** An instance derived for a type in a function: `Local.Eq` is `name` "Eq" and its value. */
export interface DeriveMember {
  name: string;
  value: ts.Expression;
}

/** Whether `node` is declared where TypeScript allows no `namespace`: in a function or a block. */
function isInFunctionOrBlock(node: ts.Node): boolean {
  const { parent } = ts.getOriginalNode(node);
  return !!parent && !ts.isSourceFile(parent) && !ts.isModuleBlock(parent);
}

/**
 * Write the instances derived for `target`, the type `name` in a function or a
 * block, so that `Local.Eq` reads them, as it reads the `namespace` of a type
 * at the top level. A class gets static members (`static readonly Eq = { ... }`).
 * An interface or an alias gets a constant (`const Local = { Eq: { ... } }`),
 * or, where a derive wrote a function of that name (`Destructure`),
 * properties of it (`Local.Eq = { ... }`). `extras` has what the derives
 * wrote; the result is the target and the extras to use.
 */
export function withDeriveMembers(
  target: ts.Node,
  name: string,
  members: readonly DeriveMember[],
  extras: readonly ts.Statement[]
): { target: ts.Node; extras: ts.Statement[] } {
  const f = ts.factory;
  if (ts.isClassDeclaration(target)) {
    const keywords = [ts.SyntaxKind.StaticKeyword, ts.SyntaxKind.ReadonlyKeyword] as const;
    const statics = members.map((m) =>
      f.createPropertyDeclaration(
        keywords.map((kind) => f.createModifier(kind)),
        m.name,
        undefined,
        undefined,
        m.value
      )
    );
    const { modifiers, typeParameters, heritageClauses } = target;
    const all = [...target.members, ...statics];
    return {
      target: f.updateClassDeclaration(
        target,
        modifiers,
        target.name,
        typeParameters,
        heritageClauses,
        all
      ),
      extras: [...extras],
    };
  }
  const isFunction = (s: ts.Statement) => ts.isFunctionDeclaration(s) && s.name?.text === name;
  if (extras.some(isFunction)) {
    const assignments = members.map((m) =>
      f.createExpressionStatement(
        f.createAssignment(
          f.createPropertyAccessExpression(f.createIdentifier(name), m.name),
          m.value
        )
      )
    );
    return { target, extras: [...extras, ...assignments] };
  }
  const value = f.createObjectLiteralExpression(
    members.map((m) => f.createPropertyAssignment(m.name, m.value)),
    true
  );
  const declaration = f.createVariableDeclaration(name, undefined, undefined, value);
  const constant = f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList([declaration], ts.NodeFlags.Const)
  );
  return { target, extras: [constant, ...extras] };
}

/**
 * Try to expand a GenericDerivation strategy for use in @derive.
 *
 * This is the shared logic that both transformers call when @derive(Foo) isn't
 * handled by a registered derive macro.  It calls the
 * GenericDerivation strategy to get a code string, wraps it in a const
 * declaration, converts to a companion namespace (same as builtins), and
 * returns parsed statements.
 *
 * `typeclass` is the typeclass the derive's name resolves to at the
 * annotated declaration (PEP-060 item 13), which picks the strategy;
 * `deriveName` is the name as written, which names the companion member
 * (`Point.Eq`, or `Point.Equal` for `import { Eq as Equal }`).
 *
 * Returns null if no GenericDerivation is registered for the typeclass's
 * declaration. Throws {@link GenericDeriveError} if the strategy can't build
 * an instance (e.g., unsupported field types).
 */
export function tryExpandGenericDerive(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  deriveName: string,
  typeName: string,
  node?: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration
): GenericDeriveExpansion | null {
  // Lazy import to avoid circular dependency at module load time
  const { hasGenericDerivation: hasGD, tryDeriveViaGeneric: tryGD } =
    require("./auto-derive.js") as typeof import("./auto-derive.js");

  if (!hasGD(typeclass)) return null;

  const result = tryGD(ctx, typeclass, typeName, node);
  if (!result.expression) {
    // A strategy exists but derivation failed: surface WHY (field-by-field
    // trace) instead of returning null, which the caller would report as the
    // misleading "Unknown derive: 'Eq'". The caller reports a thrown error as
    // "GenericDerivation failed for <TC>: ..." and stops trying other paths.
    const notes = derivationNotes(ctx, result, `${deriveName}<${typeName}>`);
    const remedy = missingInstancesRemedy(ctx, typeclass, result);
    throw new GenericDeriveError(
      deriveName,
      typeName,
      notes,
      remedy,
      result.functionFields,
      result.unionProblem,
      result.ambiguous
    );
  }

  const uncap = deriveName.charAt(0).toLowerCase() + deriveName.slice(1);
  const varName = instanceVarName(uncap, typeName);

  // Build companion namespace directly as AST:
  //   namespace TypeName { export const TCName = <expression>; }
  let expr = result.expression;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;

  // Does the expression read a member of the typeclass's value (a strategy's
  // `Eq.number`)? Putting it inside `namespace Point { export const Eq = ... }`
  // would shadow that value with the member being declared, so the impl is
  // hoisted to module scope and re-exported. Syntax: the generated code spells
  // the typeclass by its declared name, which a renamed import
  // (`import { Pretty as P }`) binds under another, so both count. (The
  // built-in strategies never do this: they inline primitive operations and
  // resolve field instances by identity.)
  const isTypeclassValue = (n: ts.Node): n is ts.Identifier =>
    ts.isIdentifier(n) && (n.text === deriveName || n.text === typeclass.name);
  const hasSelfRef = (function checkSelfRef(n: ts.Node): boolean {
    if (ts.isPropertyAccessExpression(n) && isTypeclassValue(n.expression)) return true;
    return ts.forEachChild(n, checkSelfRef) || false;
  })(expr);

  // Don't emit a type annotation (e.g. `Eq<Point>`) — the typeclass name may
  // be a value (frozen object) rather than a generic type. TypeScript infers
  // the structural type from the initializer, which is sufficient.
  const typeAnnotation = undefined;

  const statements: ts.Statement[] = [];
  // A member of an object or a class shadows nothing, so nothing is hoisted.
  const isMember = !!node && isInFunctionOrBlock(node);
  const isExported =
    node?.modifiers?.some((m: ts.ModifierLike) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
  const nsModifiers = isExported
    ? [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)]
    : undefined;

  // NOTE: We deliberately do NOT emit a companion `const TypeName = {}` here.
  // A `namespace TypeName { export const Eq = ... }` already produces a runtime
  // value for `TypeName` and declaration-merges legally with an interface (type
  // space), a type alias, or a class. A companion `const` instead *conflicts*
  // with the namespace ("Cannot redeclare block-scoped variable" / TS2451) at the
  // type level, and was only ever made to work in the emitted JS by a `const`→`var`
  // rewrite in the transpile path (see fixCompanionConsts in pipeline.ts) — which
  // never ran for type-checking or `typesugar expand`. Dropping it makes the
  // companion form (`TypeName.Eq.equals`) type-check for all three node kinds.

  if (hasSelfRef) {
    // The value must be bound in the file, as a VALUE: `import type { Ord }`
    // (enough for the derive to resolve) is erased, so `Ord.number` read
    // through it would throw. Nothing is imported on the strategy's behalf:
    // which module provides that value is the file's to say (its imports).
    const boundAsValue = (name: string): boolean =>
      ctx.sourceFile.statements.some(
        (s) =>
          (ts.isImportDeclaration(s) &&
            !s.importClause?.isTypeOnly &&
            s.importClause?.namedBindings &&
            ts.isNamedImports(s.importClause.namedBindings) &&
            s.importClause.namedBindings.elements.some(
              (e) => e.name.text === name && !e.isTypeOnly
            )) ||
          (ts.isVariableStatement(s) &&
            s.declarationList.declarations.some(
              (d) => ts.isIdentifier(d.name) && d.name.text === name
            ))
      );
    // The derive's own name first: it is the binding that resolved to the
    // typeclass. The declared name serves a file that renames the type only.
    const valueName = [deriveName, typeclass.name].find(boundAsValue);
    if (valueName === undefined) {
      throw new Error(
        `the derived ${deriveName}<${typeName}> reads members of the value '${deriveName}', but ` +
          `this file binds '${deriveName}' only as a type, or not at all. Import it as a value ` +
          `(not \`import type\`) from the module that provides it.`
      );
    }

    // `Pretty.number` in a file that imports `Pretty as P` is `P.number`.
    const bindValue = (n: ts.Node): ts.Node => {
      const visited = ts.visitEachChild(n, bindValue, undefined);
      return ts.isPropertyAccessExpression(visited) &&
        isTypeclassValue(visited.expression) &&
        visited.expression.text !== valueName
        ? ts.factory.updatePropertyAccessExpression(
            visited,
            ts.factory.createIdentifier(valueName),
            visited.name
          )
        : visited;
    };
    expr = bindValue(expr) as ts.Expression;
  }

  if (isMember) {
    // The caller writes it, with the type's other derives.
  } else if (hasSelfRef) {
    // Hoist: const _PointEq = { ... Eq.number ... };
    //        namespace Point { export const Eq = _PointEq; }
    const hoistedName = `_${typeName}${deriveName}`;

    const hoistedDecl = ts.factory.createVariableStatement(
      undefined,
      ts.factory.createVariableDeclarationList(
        [ts.factory.createVariableDeclaration(hoistedName, undefined, typeAnnotation, expr)],
        ts.NodeFlags.Const
      )
    );

    const reExport = withImplTag(
      ctx,
      ts.factory.createVariableStatement(
        [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
        ts.factory.createVariableDeclarationList(
          [
            ts.factory.createVariableDeclaration(
              deriveName,
              undefined,
              typeAnnotation,
              ts.factory.createIdentifier(hoistedName)
            ),
          ],
          ts.NodeFlags.Const
        )
      ),
      deriveName,
      typeclass,
      typeName,
      node
    );

    const namespaceDecl = ts.factory.createModuleDeclaration(
      nsModifiers,
      ts.factory.createIdentifier(typeName),
      ts.factory.createModuleBlock([reExport]),
      ts.NodeFlags.Namespace
    );

    statements.push(hoistedDecl);
    statements.push(namespaceDecl);
  } else {
    // Standard path: wrap in namespace directly (no shadowing risk).
    const companionProperty = withImplTag(
      ctx,
      ts.factory.createVariableStatement(
        [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
        ts.factory.createVariableDeclarationList(
          [ts.factory.createVariableDeclaration(deriveName, undefined, typeAnnotation, expr)],
          ts.NodeFlags.Const
        )
      ),
      deriveName,
      typeclass,
      typeName,
      node
    );

    const namespaceDecl = ts.factory.createModuleDeclaration(
      nsModifiers,
      ts.factory.createIdentifier(typeName),
      ts.factory.createModuleBlock([companionProperty]),
      ts.NodeFlags.Namespace
    );

    statements.push(namespaceDecl);
  }

  return {
    statements,
    member: isMember ? { name: deriveName, value: expr } : undefined,
    registryEntry: {
      typeclassName: deriveName,
      forType: typeName,
      instanceName: varName,
      companionPath: `${typeName}.${deriveName}`,
      derived: true,
    },
    fields: result,
  };
}

/**
 * `/** @impl TC<Type> *\/` on a derive companion member. The tag says what
 * the member is wherever only its declaration is visible: a library's
 * `.d.ts` keeps it (declaration emit copies JSDoc), and a consumer's instance
 * scanner finds `Type.TC` by it. A decorator `@derive(TC)` leaves no trace in
 * a `.d.ts` otherwise. Nothing transforms the expanded output again, so the
 * tag never dispatches the `@impl` macro.
 *
 * A tag names its typeclass by declaration (PEP-060 item 13): the name must
 * mean the typeclass where the tag is read. Declaration emit drops an import
 * that only a JSDoc tag uses, so when `TC` is imported where the derive is
 * written, the tag names it as `import("<module>").TC`: the package that
 * declares it (`@typesugar/std` for an `Eq` imported from `typesugar`, so a
 * consumer's program knows it even when it can't resolve the package the
 * library imported it through), or a relative specifier (the `.d.ts` mirrors
 * the source file's place). A typeclass declared in the file keeps its bare
 * name, as the `.d.ts` declares it beside the companion.
 */
function withImplTag(
  ctx: MacroContext,
  stmt: ts.VariableStatement,
  tcName: string,
  typeclass: TypeclassRef,
  typeName: string,
  site: ts.Node | undefined
) {
  const f = ts.factory;
  const forType = f.createTypeReferenceNode(typeName);
  const imported = site && importOfTypeName(ctx, tcName, typeclass, site);
  const tagType = imported
    ? f.createImportTypeNode(
        f.createLiteralTypeNode(f.createStringLiteral(imported.module)),
        undefined,
        f.createIdentifier(imported.name),
        [forType]
      )
    : f.createTypeReferenceNode(tcName, [forType]);
  const printed = ts
    .createPrinter({ removeComments: true })
    .printNode(ts.EmitHint.Unspecified, tagType, ctx.sourceFile);
  return ts.addSyntheticLeadingComment(
    stmt,
    ts.SyntaxKind.MultiLineCommentTrivia,
    `* @impl ${printed} `,
    true
  );
}

/**
 * The module and exported name of an import that binds `name`, which denotes
 * `typeclass`, as a type at `site` (`import type { Eq as E } from "typesugar"` gives `typesugar`,
 * `Eq` for `E`; a default import gives `default`), resolved through the
 * checker's scope at `site`, or undefined when `name` is declared in the
 * file, unbound, or `site` is synthetic. The module is written so that the
 * `.d.ts` beside the emitted file resolves it the same way: for a package
 * (resolved to an external library, or not resolved), the package that
 * declares the typeclass ({@link declaringPackageExport}), else the specifier
 * as written; a relative specifier as
 * written (the `.d.ts` mirrors the source file's place); anything else that
 * resolves into the project, such as a tsconfig `paths` alias (`@/tc`) that
 * a consumer can't resolve, as a relative path to the file it resolves to.
 * A bundled `.d.ts` can't resolve a relative tag either; the scanner then
 * reads the name in the bundle's own scope (resolveTypeclassNameAt).
 */
function importOfTypeName(
  ctx: MacroContext,
  name: string,
  typeclass: TypeclassRef,
  site: ts.Node
): { module: string; name: string } | undefined {
  if (isSyntheticNode(site)) return undefined;
  let decl: ts.ImportSpecifier | ts.ImportClause | undefined;
  try {
    const sym = ctx.typeChecker
      .getSymbolsInScope(site, ts.SymbolFlags.Type | ts.SymbolFlags.Alias)
      .find((s) => s.name === name);
    decl = sym?.declarations?.find(
      (d): d is ts.ImportSpecifier | ts.ImportClause =>
        ts.isImportSpecifier(d) || (ts.isImportClause(d) && d.name !== undefined)
    );
  } catch (e) {
    ctx.reportWarning(
      site,
      `@derive: couldn't resolve '${name}' with the type checker ` +
        `(${e instanceof Error ? e.message : String(e)}); its companion's @impl tag names it ` +
        `as written, which a library's .d.ts may not resolve.`
    );
    return undefined;
  }
  if (!decl) return undefined;
  const importDecl = ts.isImportSpecifier(decl) ? decl.parent.parent.parent : decl.parent;
  const spec = importDecl.moduleSpecifier;
  if (!ts.isStringLiteral(spec)) return undefined;
  const exported = ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : "default";
  let module = spec.text;
  if (!module.startsWith(".")) {
    const file = resolveModuleInProgram(ctx.program, module, ctx.sourceFile);
    if (file && !ctx.program.isSourceFileFromExternalLibrary(file)) {
      module = relativeModuleSpecifier(ctx.sourceFile.fileName, file.fileName);
    } else {
      const declared = declaringPackageExport(ctx, typeclass);
      if (declared) return declared;
    }
  }
  return { module, name: exported };
}

/**
 * `typeclass` as an export of the package that declares it, when its root
 * entry exports that declaration. A package this program can't resolve from
 * the file (a dependency of a dependency) can't be checked; it is named all
 * the same, as `(package, name)` is what a host that can't resolve it compares.
 * Undefined when no package declares the typeclass, or only a subpath exports
 * it: the specifier as written is then the one that works.
 */
function declaringPackageExport(
  ctx: MacroContext,
  typeclass: TypeclassRef
): { module: string; name: string } | undefined {
  const { name, symbol } = typeclass;
  if (!symbol) return typeclass.module ? { module: typeclass.module, name } : undefined;
  const declFile = symbol.declarations?.[0]?.getSourceFile();
  const module = declFile && packageNameOfSourceFile(declFile);
  if (!module) return undefined;
  const root = packageModule(ctx.program, module, ctx.sourceFile, declFile);
  if (root) {
    const rootSymbol = ctx.typeChecker.getSymbolAtLocation(root);
    const own =
      rootSymbol && ctx.typeChecker.getExportsOfModule(rootSymbol).find((s) => s.name === name);
    const target = followTypeclassSymbol(ctx.typeChecker, own);
    if (!target || !sameTypeclassRef({ name, symbol: target }, typeclass)) return undefined;
  }
  return { module, name };
}

/**
 * `to` as a relative module specifier from `from`'s directory, with the
 * extension the emitted JavaScript has (`./tc/index.js` for `tc/index.ts`).
 * TypeScript file names use `/` on every platform; no `path` module, as this
 * also runs in the browser playground.
 */
function relativeModuleSpecifier(from: string, to: string): string {
  const fromDir = from.split("/").slice(0, -1);
  const toParts = to.split("/");
  let i = 0;
  while (i < fromDir.length && i < toParts.length - 1 && fromDir[i] === toParts[i]) i++;
  const up = fromDir.length - i;
  const rel = [...(up === 0 ? ["."] : Array(up).fill("..")), ...toParts.slice(i)].join("/");
  return rel.replace(/\.d\.([mc]?)ts$/, ".$1js").replace(/\.([mc]?)tsx?$/, ".$1js");
}

// ============================================================================
// Exports
// ============================================================================

export type { TypeclassInfo, TypeclassMethod, InstanceInfo, SyntaxEntry };

export { instanceVarName, getTypeclassesForMethod };
